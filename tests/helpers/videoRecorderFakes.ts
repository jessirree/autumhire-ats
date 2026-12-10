// Hand-made browser fakes for the recorder unit tests (VI2.2). No jsdom, no
// real camera: each fake implements just the surface src/lib/videoRecorder
// touches, and records what was done to it so teardown can be asserted.
import { vi } from 'vitest';
import type { RecorderApi, RecorderEnv } from '../../src/lib/videoRecorder/recorder';
import type { NetworkMonitor, DriverDeps } from '../../src/lib/videoRecorder/uploadDriver';
import { abortableSleep } from '../../src/lib/videoRecorder/uploadDriver';
import type { ViSessionQuestion, ViSessionResponse, ViStartAnswerResponse } from '../../src/services/videoInterviewService';

export const MiB = 1024 * 1024;

export function bytes(n: number): Blob {
  return new Blob([new Uint8Array(n)]);
}

export class FakeTrack extends EventTarget {
  stopCalls = 0;
  readyState: 'live' | 'ended' = 'live';
  constructor(readonly kind: 'audio' | 'video') {
    super();
  }
  stop(): void {
    this.stopCalls += 1;
    this.readyState = 'ended';
  }
  /** The OS or the user pulled the device. */
  end(): void {
    this.readyState = 'ended';
    this.dispatchEvent(new Event('ended'));
  }
}

export class FakeStream {
  readonly tracks: FakeTrack[];
  constructor(video: boolean) {
    this.tracks = video ? [new FakeTrack('video'), new FakeTrack('audio')] : [new FakeTrack('audio')];
  }
  getTracks(): FakeTrack[] {
    return this.tracks;
  }
  getAudioTracks(): FakeTrack[] {
    return this.tracks.filter((t) => t.kind === 'audio');
  }
  getVideoTracks(): FakeTrack[] {
    return this.tracks.filter((t) => t.kind === 'video');
  }
  allStopped(): boolean {
    return this.tracks.every((t) => t.stopCalls > 0);
  }
}

export class FakeAudioContext {
  state: 'running' | 'suspended' | 'closed' = 'suspended';
  closeCalls = 0;
  async close(): Promise<void> {
    this.closeCalls += 1;
    this.state = 'closed';
  }
  async resume(): Promise<void> {
    this.state = 'running';
  }
  createMediaStreamSource() {
    return { connect: () => undefined, disconnect: () => undefined };
  }
  createAnalyser() {
    return { fftSize: 0, frequencyBinCount: 16, getByteFrequencyData: (a: Uint8Array) => a.fill(64) };
  }
}

function blobEvent(data: Blob): Event {
  const event = new Event('dataavailable');
  Object.defineProperty(event, 'data', { value: data });
  return event;
}

/**
 * `finalOrder` decides how stop() delivers the last chunk:
 * 'spec'  = dataavailable then stop (Chrome),
 * 'late'  = stop then dataavailable (the engines §4.2 warns about).
 */
export class FakeMediaRecorder extends EventTarget {
  state: 'inactive' | 'recording' | 'paused' = 'inactive';
  readonly startArgs: unknown[] = [];
  stopCalls = 0;
  finalChunkBytes = 3000;
  constructor(
    readonly stream: FakeStream,
    readonly options: MediaRecorderOptions,
    public finalOrder: 'spec' | 'late' = 'spec'
  ) {
    super();
  }
  get mimeType(): string {
    return this.options.mimeType ?? '';
  }
  start(...args: unknown[]): void {
    this.startArgs.push(...(args.length ? args : [undefined]));
    this.state = 'recording';
  }
  stop(): void {
    this.stopCalls += 1;
    if (this.state === 'inactive') return;
    this.state = 'inactive';
    const final = bytes(this.finalChunkBytes);
    setTimeout(() => {
      if (this.finalOrder === 'spec') {
        this.dispatchEvent(blobEvent(final));
        this.dispatchEvent(new Event('stop'));
      } else {
        this.dispatchEvent(new Event('stop'));
        setTimeout(() => this.dispatchEvent(blobEvent(final)), 5);
      }
    }, 0);
  }
  /** One timeslice of media. */
  emit(size: number): void {
    this.dispatchEvent(blobEvent(bytes(size)));
  }
}

export class FakeNetwork implements NetworkMonitor {
  online = true;
  private waiters: Array<() => void> = [];
  private listeners = new Set<(online: boolean) => void>();
  isOnline(): boolean {
    return this.online;
  }
  waitUntilOnline(): Promise<void> {
    if (this.online) return Promise.resolve();
    return new Promise<void>((resolve) => this.waiters.push(resolve));
  }
  subscribe(listener: (online: boolean) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  set(online: boolean): void {
    this.online = online;
    for (const l of this.listeners) l(online);
    if (online) for (const w of this.waiters.splice(0)) w();
  }
}

export function fakeDeps(fetchImpl: typeof fetch, network: NetworkMonitor = new FakeNetwork()): DriverDeps {
  return { fetch: fetchImpl, sleep: abortableSleep, random: () => 0, network };
}

export function okPut(etag: string | null = '"etag"'): Response {
  return new Response(null, { status: 200, headers: etag ? { etag } : {} });
}

/** A ViApiError as videoInterviewService.ts throws it, without loading that module (it initialises Firebase). */
export function viError(status: number, code: string): Error {
  const err = new Error(`Video interview request failed (${status} ${code})`);
  err.name = 'ViApiError';
  Object.assign(err, { status, code });
  return err;
}

export function question(overrides: Partial<ViSessionQuestion> = {}): ViSessionQuestion {
  return { id: 'q1', order: 1, text: 'Tell us about yourself', thinkSeconds: 3, maxSeconds: 60, attemptsAllowed: 2, ...overrides };
}

export function multipartStart(attempt: number, tag: string, parts = 5, uploadRetries = 0): ViStartAnswerResponse {
  return {
    attempt,
    objectKey: `vi/I/q1/a${attempt}.webm`,
    uploadId: `up-${tag}`,
    partUrls: Array.from({ length: parts }, (_, i) => `https://r2.test/${tag}/part${i + 1}`),
    partSizeBytes: 5 * MiB,
    completeToken: `ct-${tag}`,
    uploadRetries,
  };
}

export function sessionWith(progress: ViSessionResponse['progress'], status: ViSessionResponse['status'] = 'in-progress'): ViSessionResponse {
  return {
    interviewId: 'I',
    jobTitle: 'Analyst',
    companyName: 'Autumhire',
    candidateFirstName: 'Test',
    status,
    expiresAt: '2027-01-01T00:00:00.000Z',
    extendedTime: false,
    practiceEnabled: true,
    allowAudioOnly: true,
    questions: [],
    progress,
  };
}

export interface FakeBrowser {
  env: RecorderEnv;
  api: { startAnswer: ReturnType<typeof vi.fn>; finalizeAnswer: ReturnType<typeof vi.fn>; session: ReturnType<typeof vi.fn> };
  streams: FakeStream[];
  contexts: FakeAudioContext[];
  recorders: FakeMediaRecorder[];
  getUserMedia: ReturnType<typeof vi.fn>;
  fetch: ReturnType<typeof vi.fn>;
  network: FakeNetwork;
  window: EventTarget;
  document: EventTarget & { visibilityState: DocumentVisibilityState };
  revoked: string[];
  finalOrder: 'spec' | 'late';
}

/** A Chrome-like browser: WebM, getUserMedia, AudioContext, an R2 that answers every PUT with an ETag. */
export function fakeBrowser(opts: { supported?: (t: string) => boolean } = {}): FakeBrowser {
  const streams: FakeStream[] = [];
  const contexts: FakeAudioContext[] = [];
  const recorders: FakeMediaRecorder[] = [];
  const revoked: string[] = [];
  const network = new FakeNetwork();
  const win = new EventTarget();
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
  const getUserMedia = vi.fn(async (c: MediaStreamConstraints) => {
    const s = new FakeStream(c.video !== false);
    streams.push(s);
    return s as unknown as MediaStream;
  });
  const fetchImpl = vi.fn(async () => okPut());
  const api = {
    startAnswer: vi.fn(async () => multipartStart(1, 'a1')),
    finalizeAnswer: vi.fn(async () => ({ ok: true as const, answeredCount: 1, totalQuestions: 3, allAnswered: false })),
    session: vi.fn(async () => sessionWith([])),
  };
  const browser: FakeBrowser = {
    env: undefined as unknown as RecorderEnv,
    api,
    streams,
    contexts,
    recorders,
    getUserMedia,
    fetch: fetchImpl,
    network,
    window: win,
    document: doc,
    revoked,
    finalOrder: 'spec',
  };
  const supported = opts.supported ?? ((t: string) => t.startsWith('video/webm') || t.startsWith('audio/webm'));
  browser.env = {
    codecEnv: { MediaRecorder: { isTypeSupported: supported }, getUserMedia },
    getUserMedia: getUserMedia as unknown as RecorderEnv['getUserMedia'],
    createMediaRecorder: (stream, options) => {
      const r = new FakeMediaRecorder(stream as unknown as FakeStream, options, browser.finalOrder);
      recorders.push(r);
      return r as unknown as MediaRecorder;
    },
    createAudioContext: () => {
      const c = new FakeAudioContext();
      contexts.push(c);
      return c as unknown as AudioContext;
    },
    now: () => Date.now(),
    // No animation frames in node: the display loop is not under test, and a
    // perpetual 16 ms loop would make fake-timer runs never finish.
    requestFrame: () => 1,
    cancelFrame: () => undefined,
    windowTarget: win,
    documentTarget: doc,
    createObjectURL: () => `blob:fake/${Math.random().toString(36).slice(2)}`,
    revokeObjectURL: (u: string) => {
      revoked.push(u);
    },
    driverDeps: fakeDeps(fetchImpl as unknown as typeof fetch, network),
    effectiveType: () => '4g',
    userAgent: 'vitest',
  };
  return browser;
}

export function apiOf(b: FakeBrowser): RecorderApi {
  return b.api as unknown as RecorderApi;
}
