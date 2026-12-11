// Video interviews Wave 2 (VI2.2): the direct-to-R2 upload drivers,
// src/lib/videoRecorder/uploadDriver.ts. 04-recorder-spec.md §3.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BACKOFF_MS,
  MAX_PARTS_IN_FLIGHT,
  MultipartDriver,
  SinglePutDriver,
  chooseMultipart,
  createUploadDriver,
  withRetry,
} from '../src/lib/videoRecorder/uploadDriver';
import { UploadError } from '../src/lib/videoRecorder/errors';
import { FakeNetwork, MiB, bytes, fakeDeps, multipartStart, okPut } from './helpers/videoRecorderFakes';

const urls = (n: number) => Array.from({ length: n }, (_, i) => `https://r2.test/part${i + 1}`);

function partNumberOf(url: unknown): number {
  return Number(String(url).replace(/.*part/, ''));
}

/** Pushes `total` bytes as one-second chunks of `chunk` bytes, as MediaRecorder.start(1000) would. */
async function pushSeconds(driver: MultipartDriver, total: number, chunk: number): Promise<void> {
  for (let sent = 0; sent < total; sent += chunk) await driver.push(bytes(Math.min(chunk, total - sent)));
}

describe('VI-UPL: MultipartDriver', () => {
  it('VI-UPL-1: 12 MiB of 1-second chunks yields parts of exactly 5, 5 and 2 MiB, numbered 1-3', async () => {
    const sizes = new Map<number, number>();
    const fetchImpl = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      sizes.set(partNumberOf(url), (init?.body as Blob).size);
      return okPut(`"e${partNumberOf(url)}"`);
    });
    const driver = new MultipartDriver({ partUrls: urls(5), partSizeBytes: 5 * MiB, deps: fakeDeps(fetchImpl as unknown as typeof fetch) });
    await pushSeconds(driver, 12 * MiB, 1 * MiB);
    const result = await driver.finish();
    expect([...sizes.entries()].sort((a, b) => a[0] - b[0])).toEqual([
      [1, 5 * MiB],
      [2, 5 * MiB],
      [3, 2 * MiB],
    ]);
    expect(result).toEqual({
      sizeBytes: 12 * MiB,
      parts: [
        { partNumber: 1, etag: '"e1"' },
        { partNumber: 2, etag: '"e2"' },
        { partNumber: 3, etag: '"e3"' },
      ],
    });
    expect(driver.progress).toBe(1);
  });

  it('VI-UPL-2: chunks that do not divide 5 MiB still give equal-size non-trailing parts (R2 requires it)', async () => {
    const sizes: number[] = [];
    const fetchImpl = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      sizes[partNumberOf(url) - 1] = (init?.body as Blob).size;
      return okPut();
    });
    const driver = new MultipartDriver({ partUrls: urls(5), deps: fakeDeps(fetchImpl as unknown as typeof fetch) });
    await pushSeconds(driver, 11 * MiB + 12345, 700 * 1024);
    await driver.finish();
    expect(sizes).toEqual([5 * MiB, 5 * MiB, 1 * MiB + 12345]);
  });

  it('VI-UPL-3: nothing is PUT before 5 MiB has been buffered (no part per chunk)', async () => {
    const fetchImpl = vi.fn(async () => okPut());
    const driver = new MultipartDriver({ partUrls: urls(5), deps: fakeDeps(fetchImpl as unknown as typeof fetch) });
    await pushSeconds(driver, 5 * MiB - 1, 256 * 1024);
    expect(fetchImpl).not.toHaveBeenCalled();
    await driver.push(bytes(1));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await driver.finish();
  });

  it('VI-UPL-4: one huge chunk (a timeslice-ignoring engine) is still cut into 5 MiB parts', async () => {
    const sizes: number[] = [];
    const fetchImpl = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      sizes[partNumberOf(url) - 1] = (init?.body as Blob).size;
      return okPut();
    });
    const driver = new MultipartDriver({ partUrls: urls(5), deps: fakeDeps(fetchImpl as unknown as typeof fetch) });
    await driver.push(bytes(13 * MiB));
    await driver.finish();
    expect(sizes).toEqual([5 * MiB, 5 * MiB, 3 * MiB]);
  });

  it('VI-UPL-5: never more than 2 PUTs in flight, and part numbers start in strict sequence', async () => {
    let inFlight = 0;
    let peak = 0;
    const started: number[] = [];
    const release: Array<() => void> = [];
    const fetchImpl = vi.fn((url: RequestInfo | URL) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      started.push(partNumberOf(url));
      return new Promise<Response>((resolve) => {
        release.push(() => {
          inFlight -= 1;
          resolve(okPut());
        });
      });
    });
    const driver = new MultipartDriver({ partUrls: urls(8), deps: fakeDeps(fetchImpl as unknown as typeof fetch) });
    await pushSeconds(driver, 30 * MiB, 1 * MiB); // six full parts queued
    const finished = driver.finish();
    // Positive control: uploads did start.
    expect(started.length).toBeGreaterThan(0);
    while (release.length > 0 || inFlight > 0) {
      expect(inFlight).toBeLessThanOrEqual(MAX_PARTS_IN_FLIGHT);
      const next = release.shift();
      if (!next) break;
      next();
      await new Promise((r) => setTimeout(r, 0));
    }
    await finished;
    expect(peak).toBe(2);
    expect(started).toEqual([1, 2, 3, 4, 5, 6]);
  });

  describe('with fake timers', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('VI-UPL-6: a part that fails twice then succeeds is retried after 1 s then 3 s (jitter 0)', async () => {
      const calls: number[] = [];
      const t0 = Date.now();
      let failures = 0;
      const fetchImpl = vi.fn(async () => {
        calls.push(Date.now() - t0);
        if (failures < 2) {
          failures += 1;
          throw new TypeError('Failed to fetch');
        }
        return okPut('"good"');
      });
      const driver = new MultipartDriver({ partUrls: urls(3), deps: fakeDeps(fetchImpl as unknown as typeof fetch) });
      await driver.push(bytes(1000));
      const done = driver.finish();
      await vi.advanceTimersByTimeAsync(999);
      expect(calls).toEqual([0]); // not yet: the first backoff is 1 s
      await vi.advanceTimersByTimeAsync(1);
      expect(calls).toEqual([0, 1000]);
      await vi.advanceTimersByTimeAsync(2999);
      expect(calls).toEqual([0, 1000]);
      await vi.advanceTimersByTimeAsync(1);
      expect(calls).toEqual([0, 1000, 4000]);
      await expect(done).resolves.toEqual({ sizeBytes: 1000, parts: [{ partNumber: 1, etag: '"good"' }] });
    });

    it('VI-UPL-7: four failures (the try plus 1 s, 3 s, 9 s retries) fail the whole upload', async () => {
      const fetchImpl = vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      });
      const driver = new MultipartDriver({ partUrls: urls(3), deps: fakeDeps(fetchImpl as unknown as typeof fetch) });
      await driver.push(bytes(1000));
      const done = driver.finish().catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(BACKOFF_MS[0] + BACKOFF_MS[1] + BACKOFF_MS[2] + 10);
      const err = await done;
      expect(fetchImpl).toHaveBeenCalledTimes(4);
      expect(err).toBeInstanceOf(UploadError);
      expect((err as UploadError).code).toBe('network_lost');
    });

    it('VI-UPL-8: jitter adds up to 30% to each delay', async () => {
      const calls: number[] = [];
      const t0 = Date.now();
      const fetchImpl = vi.fn(async () => {
        calls.push(Date.now() - t0);
        if (calls.length < 2) throw new TypeError('Failed to fetch');
        return okPut();
      });
      const deps = { ...fakeDeps(fetchImpl as unknown as typeof fetch), random: () => 0.5 };
      const driver = new MultipartDriver({ partUrls: urls(3), deps });
      await driver.push(bytes(10));
      const done = driver.finish();
      await vi.advanceTimersByTimeAsync(2000);
      await done;
      expect(calls).toEqual([0, 1150]);
    });

    it('VI-UPL-9: offline pauses the upload without burning retries', async () => {
      const network = new FakeNetwork();
      network.online = false;
      const fetchImpl = vi.fn(async () => okPut());
      const driver = new MultipartDriver({ partUrls: urls(3), deps: fakeDeps(fetchImpl as unknown as typeof fetch, network) });
      await driver.push(bytes(10));
      const done = driver.finish();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(fetchImpl).not.toHaveBeenCalled();
      network.set(true);
      await vi.advanceTimersByTimeAsync(0);
      await expect(done).resolves.toMatchObject({ sizeBytes: 10 });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });
  });

  it('VI-UPL-10: a missing etag header throws cors_etag_missing, loudly and without retrying', async () => {
    const fetchImpl = vi.fn(async () => okPut(null));
    const driver = new MultipartDriver({ partUrls: urls(3), deps: fakeDeps(fetchImpl as unknown as typeof fetch) });
    await driver.push(bytes(1000));
    const err = await driver.finish().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UploadError);
    expect((err as UploadError).code).toBe('cors_etag_missing');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('VI-UPL-11: running out of part URLs throws parts_exhausted', async () => {
    const fetchImpl = vi.fn(async () => okPut());
    const driver = new MultipartDriver({ partUrls: urls(2), deps: fakeDeps(fetchImpl as unknown as typeof fetch) });
    // Positive control: two parts' worth goes through.
    await pushSeconds(driver, 10 * MiB, 1 * MiB);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const pushed = pushSeconds(driver, 2 * MiB, 1 * MiB).catch((e: unknown) => e);
    await pushed;
    const err = await driver.finish().catch((e: unknown) => e);
    expect((err as UploadError).code).toBe('parts_exhausted');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('VI-UPL-12: a 403 (expired or bad signature) is not retried; it needs fresh URLs (A3)', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 403 }));
    const driver = new MultipartDriver({ partUrls: urls(3), deps: fakeDeps(fetchImpl as unknown as typeof fetch) });
    await driver.push(bytes(10));
    const err = await driver.finish().catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'upload_failed', status: 403 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('VI-UPL-13: part PUTs carry no Content-Type (only the presigned signature and CORS-safe headers)', async () => {
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.headers).toEqual({});
      expect((init?.body as Blob).type).toBe('');
      return okPut();
    });
    const driver = new MultipartDriver({ partUrls: urls(3), deps: fakeDeps(fetchImpl as unknown as typeof fetch) });
    await driver.push(new Blob([new Uint8Array(10)], { type: 'video/webm' }));
    await driver.finish();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe('VI-UPL: SinglePutDriver and selection', () => {
  it('VI-UPL-14: one PUT on finish, with the negotiated mime as Content-Type (bound in the presign)', async () => {
    const fetchImpl = vi.fn(async () => okPut(null)); // a single PUT does not need the ETag
    const driver = new SinglePutDriver({ uploadUrl: 'https://r2.test/single', mimeType: 'video/mp4', deps: fakeDeps(fetchImpl as unknown as typeof fetch) });
    await driver.push(bytes(300));
    await driver.push(bytes(200));
    expect(fetchImpl).not.toHaveBeenCalled();
    await expect(driver.finish()).resolves.toEqual({ sizeBytes: 500 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const init = fetchImpl.mock.calls[0][1] as RequestInit;
    expect(init.method).toBe('PUT');
    expect(init.headers).toEqual({ 'Content-Type': 'video/mp4' });
    expect((init.body as Blob).size).toBe(500);
  });

  it('VI-UPL-15: multipart only for answers of 60 s or more on a link better than 2G', () => {
    expect(chooseMultipart(120, '4g')).toBe(true);
    expect(chooseMultipart(120, null)).toBe(true);
    expect(chooseMultipart(59, '4g')).toBe(false);
    expect(chooseMultipart(120, '2g')).toBe(false);
    expect(chooseMultipart(120, 'slow-2g')).toBe(false);
  });

  it('VI-UPL-16: the driver follows what the server issued', () => {
    const deps = fakeDeps(vi.fn() as unknown as typeof fetch);
    expect(createUploadDriver(multipartStart(1, 'x'), 'video/webm', deps)).toBeInstanceOf(MultipartDriver);
    expect(
      createUploadDriver({ attempt: 1, objectKey: 'k', uploadUrl: 'https://r2.test/s', uploadRetries: 0 }, 'video/webm', deps)
    ).toBeInstanceOf(SinglePutDriver);
    expect(() => createUploadDriver({ attempt: 1, objectKey: 'k', uploadRetries: 0 }, 'video/webm', deps)).toThrow(UploadError);
  });

  it('VI-UPL-17: withRetry does not retry a non-retryable error', async () => {
    const task = vi.fn(async () => {
      throw new Error('nope');
    });
    await expect(withRetry(task, () => false, fakeDeps(vi.fn() as unknown as typeof fetch))).rejects.toThrow('nope');
    expect(task).toHaveBeenCalledTimes(1);
  });
});
