// Video interviews (Wave 2): direct-to-R2 upload drivers, 04-recorder-spec.md §3.
//
// Video bytes go from the browser straight to R2 on presigned URLs; they never
// pass through Firestore or Cloud Functions (CLAUDE.md, video hard rule 1).
//
// Framework-free; no React import. Only `import type` from the service module.
import type { ViStartAnswerResponse } from '../../services/videoInterviewService';
import { UploadError, isUploadError } from './errors';
import { isVerySlow } from './constraints';

export interface UploadDriver {
  /** Called for every MediaRecorder chunk, in order. */
  push(chunk: Blob): Promise<void>;
  /** Called after the recorder stops. Resolves when every byte is in R2. */
  finish(): Promise<{ sizeBytes: number; parts?: { partNumber: number; etag: string }[] }>;
  abort(): Promise<void>;
  /** 0..1, for the progress bar. */
  readonly progress: number;
}

/** S3 minimum for every part but the last; the server sends the same figure as partSizeBytes. */
export const PART_SIZE_BYTES = 5 * 1024 * 1024;
export const MAX_PARTS_IN_FLIGHT = 2;
/** Three retries after the first try: 1 s, 3 s, 9 s, each plus jitter. */
export const BACKOFF_MS = [1000, 3000, 9000] as const;
/** Up to +30% on each delay, so many candidates on one flaky cell do not retry in lockstep. */
export const JITTER_RATIO = 0.3;

// ── Network state and retry ──────────────────────────────────────────

export interface NetworkMonitor {
  isOnline(): boolean;
  /** Resolves at once when online, else on the next 'online' event. Rejects with UploadError('aborted') on abort. */
  waitUntilOnline(signal?: AbortSignal): Promise<void>;
  subscribe(listener: (online: boolean) => void): () => void;
}

/**
 * BROWSER ASSUMPTION: navigator.onLine === false is reliable (the device has
 * no network at all); navigator.onLine === true is not proof of connectivity.
 * So "offline" pauses retries until the 'online' event instead of burning
 * them, while "online but failing" still counts against the three retries.
 */
export function browserNetworkMonitor(target: Window | undefined = typeof window === 'undefined' ? undefined : window): NetworkMonitor {
  const isOnline = () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false);
  return {
    isOnline,
    waitUntilOnline(signal) {
      if (isOnline() || !target) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const onOnline = () => {
          cleanup();
          resolve();
        };
        const onAbort = () => {
          cleanup();
          reject(new UploadError('aborted'));
        };
        const cleanup = () => {
          target.removeEventListener('online', onOnline);
          signal?.removeEventListener('abort', onAbort);
        };
        target.addEventListener('online', onOnline);
        signal?.addEventListener('abort', onAbort);
      });
    },
    subscribe(listener) {
      if (!target) return () => undefined;
      const onOnline = () => listener(true);
      const onOffline = () => listener(false);
      target.addEventListener('online', onOnline);
      target.addEventListener('offline', onOffline);
      return () => {
        target.removeEventListener('online', onOnline);
        target.removeEventListener('offline', onOffline);
      };
    },
  };
}

export interface RetryDeps {
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  /** 0..1 */
  random(): number;
  network: NetworkMonitor;
}

export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new UploadError('aborted'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new UploadError('aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function backoffDelay(retryIndex: number, random: () => number): number {
  const base = BACKOFF_MS[Math.min(retryIndex, BACKOFF_MS.length - 1)];
  return base + Math.floor(random() * base * JITTER_RATIO);
}

/**
 * Runs `task`, retrying a retryable failure up to three times (1 s, 3 s, 9 s,
 * plus jitter). While the device reports itself offline, it waits for the
 * 'online' event and the wait does not count as a retry. Every network call
 * in the recorder goes through this: part PUTs, the single PUT,
 * viStartAnswer, viFinalizeAnswer.
 */
export async function withRetry<T>(
  task: () => Promise<T>,
  isRetryable: (err: unknown) => boolean,
  deps: RetryDeps,
  signal?: AbortSignal
): Promise<T> {
  let retriesUsed = 0;
  for (;;) {
    if (signal?.aborted) throw new UploadError('aborted');
    if (!deps.network.isOnline()) await deps.network.waitUntilOnline(signal);
    try {
      return await task();
    } catch (err) {
      if (signal?.aborted) throw new UploadError('aborted');
      if (!isRetryable(err)) throw err;
      if (!deps.network.isOnline()) {
        // Dropped offline mid-request: pause instead of burning a retry.
        await deps.network.waitUntilOnline(signal);
        continue;
      }
      if (retriesUsed >= BACKOFF_MS.length) throw err;
      await deps.sleep(backoffDelay(retriesUsed, deps.random), signal);
      retriesUsed += 1;
    }
  }
}

// ── PUT to a presigned URL ───────────────────────────────────────────

export interface DriverDeps extends RetryDeps {
  fetch: typeof fetch;
}

export function defaultDriverDeps(network: NetworkMonitor = browserNetworkMonitor()): DriverDeps {
  return {
    // BROWSER ASSUMPTION: window.fetch called as a method of another object
    // throws "Illegal invocation" in Chromium, so it is always wrapped.
    fetch: (input, init) => fetch(input, init),
    sleep: abortableSleep,
    random: Math.random,
    network,
  };
}

/** Generous: never below 16 KB/s (about 128 kbps), plus 30 s of slack. A dead socket still ends. */
export function putTimeoutMs(bytes: number): number {
  return 30_000 + Math.ceil((bytes / (16 * 1024)) * 1000);
}

/** One PUT with a timeout. Network failures become UploadError('network_lost'); non-2xx becomes 'upload_failed' with the status. */
async function putOnce(
  deps: DriverDeps,
  url: string,
  body: Blob,
  headers: Record<string, string>,
  parent: AbortSignal
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, putTimeoutMs(body.size));
  const onParentAbort = () => controller.abort();
  parent.addEventListener('abort', onParentAbort, { once: true });
  try {
    let res: Response;
    try {
      res = await deps.fetch(url, { method: 'PUT', body, headers, signal: controller.signal });
    } catch {
      if (parent.aborted) throw new UploadError('aborted');
      throw new UploadError('network_lost', 0, timedOut ? 'timeout' : 'fetch_failed');
    }
    if (!res.ok) throw new UploadError('upload_failed', res.status);
    return res;
  } finally {
    clearTimeout(timer);
    parent.removeEventListener('abort', onParentAbort);
  }
}

/** Transient: no response, 408, 429, or 5xx. A 403 (expired or bad signature) needs fresh URLs, i.e. an A3 retry. */
export function isRetryableUploadError(err: unknown): boolean {
  if (!isUploadError(err)) return false;
  if (err.code === 'network_lost') return true;
  if (err.code !== 'upload_failed') return false;
  return err.status === 408 || err.status === 429 || err.status >= 500;
}

// ── MultipartDriver ──────────────────────────────────────────────────

export interface MultipartDriverOptions {
  partUrls: string[];
  partSizeBytes?: number;
  deps: DriverDeps;
}

interface PartJob {
  partNumber: number;
  blob: Blob;
}

/**
 * S3 multipart upload, which R2 implements. The default driver: if the
 * connection drops mid-answer, only the part in flight is lost, not the answer.
 */
export class MultipartDriver implements UploadDriver {
  private readonly partUrls: string[];
  private readonly partSize: number;
  private readonly deps: DriverDeps;
  private readonly controller = new AbortController();

  private buffer: Blob[] = [];
  private bufferBytes = 0;
  private pushedBytes = 0;
  private uploadedBytes = 0;
  private nextPartNumber = 1;
  private readonly queue: PartJob[] = [];
  private inFlight = 0;
  private readonly done = new Map<number, string>();
  private failure: UploadError | null = null;
  private idleWaiters: Array<() => void> = [];
  private finishPromise: Promise<{ sizeBytes: number; parts: { partNumber: number; etag: string }[] }> | null = null;
  private completed = false;

  constructor(options: MultipartDriverOptions) {
    this.partUrls = options.partUrls;
    // Never below the S3/R2 minimum, whatever the server sent.
    this.partSize = Math.max(options.partSizeBytes ?? PART_SIZE_BYTES, PART_SIZE_BYTES);
    this.deps = options.deps;
  }

  get progress(): number {
    if (this.completed) return 1;
    if (this.pushedBytes === 0) return 0;
    return Math.min(this.uploadedBytes / this.pushedBytes, 0.99);
  }

  /** Peak concurrency is observable for the unit test (never above MAX_PARTS_IN_FLIGHT). */
  get partsInFlight(): number {
    return this.inFlight;
  }

  async push(chunk: Blob): Promise<void> {
    // Everything before the first await runs synchronously, so chunks are
    // buffered in call order even when the caller does not await push().
    if (this.failure) throw this.failure;
    if (this.finishPromise) throw new UploadError('upload_failed', 0, 'push_after_finish');
    if (chunk.size === 0) return;
    this.buffer.push(chunk);
    this.bufferBytes += chunk.size;
    this.pushedBytes += chunk.size;
    // WHY BUFFER: S3 and R2 refuse a part under 5 MiB unless it is the last,
    // and a 1-second chunk is ~200 KB, so one part per chunk would fail at
    // CompleteMultipartUpload. A loop, not an if: one huge chunk (Safari
    // builds that ignore the timeslice deliver everything at stop) can hold
    // several parts.
    while (this.bufferBytes >= this.partSize && !this.failure) this.cutPart(this.partSize);
    this.pump();
    if (this.failure) throw this.failure;
  }

  finish(): Promise<{ sizeBytes: number; parts: { partNumber: number; etag: string }[] }> {
    if (!this.finishPromise) this.finishPromise = this.runFinish();
    return this.finishPromise;
  }

  async abort(): Promise<void> {
    this.fail(new UploadError('aborted'));
  }

  private async runFinish(): Promise<{ sizeBytes: number; parts: { partNumber: number; etag: string }[] }> {
    if (!this.failure && this.bufferBytes > 0) this.cutPart(this.bufferBytes); // the last part may be any size
    if (!this.failure && this.nextPartNumber === 1) this.fail(new UploadError('upload_failed', 0, 'empty_recording'));
    this.pump();
    await this.whenIdle();
    if (this.failure) throw this.failure;
    const parts = [...this.done.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([partNumber, etag]) => ({ partNumber, etag }));
    this.completed = true;
    return { sizeBytes: this.pushedBytes, parts };
  }

  /**
   * Cuts exactly `size` bytes off the front of the buffer as the next part.
   * WHY EXACT: R2 additionally requires every non-trailing part to be the
   * SAME size ("All non-trailing parts must have the same length"), which
   * plain S3 does not. Concatenating whole chunks would give 5.1 MiB, 5.3 MiB
   * and so on. Blob.slice is a view, not a copy, so this costs no memory.
   */
  private cutPart(size: number): void {
    const all = new Blob(this.buffer);
    const part = all.slice(0, size);
    const rest = all.slice(size);
    this.buffer = rest.size > 0 ? [rest] : [];
    this.bufferBytes = rest.size;
    const partNumber = this.nextPartNumber;
    this.nextPartNumber += 1;
    if (partNumber > this.partUrls.length) {
      // The server sized the URL list for maxSeconds at 1.7 Mbps (A4). Some
      // Safari builds ignore videoBitsPerSecond and overshoot; the recorder
      // then re-uploads the same recording as one PUT (A3, same attempt).
      this.fail(new UploadError('parts_exhausted', 0, `part_${partNumber}_of_${this.partUrls.length}`));
      return;
    }
    // Part numbers are assigned here, in byte order, so they are strictly
    // sequential no matter which PUT finishes first.
    this.queue.push({ partNumber, blob: part });
  }

  private pump(): void {
    while (!this.failure && this.inFlight < MAX_PARTS_IN_FLIGHT && this.queue.length > 0) {
      const job = this.queue.shift() as PartJob;
      this.inFlight += 1;
      void this.uploadPart(job).finally(() => {
        this.inFlight -= 1;
        this.pump();
        this.notifyIfIdle();
      });
    }
    this.notifyIfIdle();
  }

  private async uploadPart(job: PartJob): Promise<void> {
    const url = this.partUrls[job.partNumber - 1];
    try {
      const etag = await withRetry(
        async () => {
          // Untyped Blob body: fetch then sends no Content-Type, so the PUT
          // needs nothing beyond what the presigned UploadPart URL signed and
          // what the bucket CORS AllowedHeaders lists.
          const res = await putOnce(this.deps, url, job.blob, {}, this.controller.signal);
          const value = res.headers.get('etag');
          // WHY LOUD: the ETag header is readable cross-origin only when the
          // R2 bucket CORS lists it in ExposeHeaders. Without it every part
          // would be recorded as null and CompleteMultipartUpload would
          // produce a corrupt or failed object, silently. Never retried:
          // it is configuration, and it will not fix itself.
          if (!value) throw new UploadError('cors_etag_missing', res.status);
          return value;
        },
        isRetryableUploadError,
        this.deps,
        this.controller.signal
      );
      this.done.set(job.partNumber, etag);
      this.uploadedBytes += job.blob.size;
    } catch (err) {
      this.fail(isUploadError(err) ? err : new UploadError('upload_failed', 0, 'unexpected'));
    }
  }

  /** The first failure wins; the rest of the in-flight PUTs are cancelled. */
  private fail(err: UploadError): void {
    if (!this.failure) this.failure = err;
    this.queue.length = 0;
    if (!this.controller.signal.aborted) this.controller.abort();
    this.notifyIfIdle();
  }

  private whenIdle(): Promise<void> {
    if (this.inFlight === 0 && (this.queue.length === 0 || this.failure)) return Promise.resolve();
    return new Promise<void>((resolve) => this.idleWaiters.push(resolve));
  }

  private notifyIfIdle(): void {
    if (this.inFlight !== 0 || (this.queue.length > 0 && !this.failure)) return;
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const resolve of waiters) resolve();
  }
}

// ── SinglePutDriver ──────────────────────────────────────────────────

export interface SinglePutDriverOptions {
  uploadUrl: string;
  /** Must equal the ContentType the server bound into the presigned PUT, i.e. the negotiated mime type. */
  mimeType: string;
  deps: DriverDeps;
}

/**
 * Buffers everything and PUTs once on finish(). The fallback: a drop
 * mid-upload loses the whole PUT (the recording itself is still held by the
 * recorder for an A3 retry).
 */
export class SinglePutDriver implements UploadDriver {
  private readonly chunks: Blob[] = [];
  private bytes = 0;
  private readonly controller = new AbortController();
  private finishPromise: Promise<{ sizeBytes: number }> | null = null;
  private completed = false;

  constructor(private readonly options: SinglePutDriverOptions) {}

  get progress(): number {
    return this.completed ? 1 : 0;
  }

  async push(chunk: Blob): Promise<void> {
    if (this.controller.signal.aborted) throw new UploadError('aborted');
    if (this.finishPromise) throw new UploadError('upload_failed', 0, 'push_after_finish');
    if (chunk.size === 0) return;
    this.chunks.push(chunk);
    this.bytes += chunk.size;
  }

  finish(): Promise<{ sizeBytes: number }> {
    if (!this.finishPromise) this.finishPromise = this.runFinish();
    return this.finishPromise;
  }

  async abort(): Promise<void> {
    this.controller.abort();
  }

  private async runFinish(): Promise<{ sizeBytes: number }> {
    if (this.bytes === 0) throw new UploadError('upload_failed', 0, 'empty_recording');
    const body = new Blob(this.chunks);
    await withRetry(
      // Content-Type is a signed header on this URL (PutObjectCommand with
      // ContentType bound), so it is sent exactly as negotiated. This path
      // therefore needs `content-type` in the bucket CORS AllowedHeaders.
      () => putOnce(this.options.deps, this.options.uploadUrl, body, { 'Content-Type': this.options.mimeType }, this.controller.signal),
      isRetryableUploadError,
      this.options.deps,
      this.controller.signal
    );
    this.completed = true;
    return { sizeBytes: this.bytes };
  }
}

// ── Selection ────────────────────────────────────────────────────────

/** §3: multipart when the answer can run a minute or more and the link is not 2G. Otherwise one PUT. */
export function chooseMultipart(maxSeconds: number, effectiveType: string | null): boolean {
  return maxSeconds >= 60 && !isVerySlow(effectiveType);
}

/**
 * The driver the server's answer calls for. Multipart only when it actually
 * issued an upload id and part URLs; a server that fell back to a single PUT
 * (multipart init failed) is honoured.
 */
export function createUploadDriver(start: ViStartAnswerResponse, mimeType: string, deps: DriverDeps): UploadDriver {
  if (start.uploadId && start.partUrls && start.partUrls.length > 0) {
    return new MultipartDriver({ partUrls: start.partUrls, partSizeBytes: start.partSizeBytes, deps });
  }
  if (start.uploadUrl) return new SinglePutDriver({ uploadUrl: start.uploadUrl, mimeType, deps });
  throw new UploadError('upload_failed', 0, 'no_upload_target');
}
