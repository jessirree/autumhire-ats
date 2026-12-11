// Video interviews Wave 2 (VI2.2): the recorder state machine and controller,
// src/lib/videoRecorder/recorder.ts. 04-recorder-spec.md §4 and §6, and A3
// (08-resume-brief.md §3, 03-api-contract.md AC-6): a failed upload never
// uses an attempt. Every browser API is a hand-made fake.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RecorderController,
  TIMESLICE_MS,
  transition,
  type RecorderEvent,
  type RecorderOptions,
  type RecorderState,
} from '../src/lib/videoRecorder/recorder';
import { recorderError } from '../src/lib/videoRecorder/errors';
import { AUDIO_ONLY, LOW_BANDWIDTH, STANDARD } from '../src/lib/videoRecorder/constraints';
import {
  MiB,
  apiOf,
  fakeBrowser,
  multipartStart,
  okPut,
  question,
  sessionWith,
  viError,
  type FakeBrowser,
  type FakeMediaRecorder,
} from './helpers/videoRecorderFakes';

// ── The pure transition table ────────────────────────────────────────

const ERR = recorderError('upload_failed', 'test');
const STATES: RecorderState[] = [
  { status: 'idle' },
  { status: 'requesting-permission' },
  { status: 'ready' },
  { status: 'countdown', endsAt: 1 },
  { status: 'recording', attempt: 1, endsAt: 1 },
  { status: 'stopping' },
  { status: 'review', attempt: 1, durationSec: 5, playbackUrl: 'blob:x', mimeType: 'video/webm' },
  { status: 'uploading', attempt: 1, phase: 'upload' },
  { status: 'submitted', attempt: 1, durationSec: 5 },
  { status: 'error', error: ERR },
];
const EVENTS: RecorderEvent[] = [
  { type: 'ACQUIRE' },
  { type: 'ACQUIRED' },
  { type: 'START', endsAt: 1 },
  { type: 'RECORD', attempt: null, endsAt: 1 },
  { type: 'ATTEMPT_ISSUED', attempt: 1 },
  { type: 'STOP' },
  { type: 'REVIEW', attempt: 1, durationSec: 5, playbackUrl: 'blob:x', mimeType: 'video/webm' },
  { type: 'UPLOAD', attempt: 1, phase: 'upload' },
  { type: 'FINALIZED', attempt: 1, durationSec: 5 },
  { type: 'RETAKE', mediaLive: true },
  { type: 'RESET', mediaLive: true },
  { type: 'FAIL', error: ERR },
];

function next(from: RecorderState['status'], event: RecorderEvent): RecorderState['status'] | null {
  const state = STATES.find((s) => s.status === from) as RecorderState;
  return transition(state, event)?.status ?? null;
}

describe('VI-SM: the RecorderState transition table', () => {
  it('VI-SM-1: the full answer path with a retake available', () => {
    let s: RecorderState = { status: 'idle' };
    const path: RecorderEvent[] = [
      { type: 'ACQUIRE' },
      { type: 'ACQUIRED' },
      { type: 'START', endsAt: 10 },
      { type: 'RECORD', attempt: null, endsAt: 20 },
      { type: 'ATTEMPT_ISSUED', attempt: 1 },
      { type: 'STOP' },
      { type: 'REVIEW', attempt: 1, durationSec: 9, playbackUrl: 'blob:a', mimeType: 'video/webm' },
      { type: 'UPLOAD', attempt: 1, phase: 'upload' },
      { type: 'UPLOAD', attempt: 1, phase: 'finalize' },
      { type: 'FINALIZED', attempt: 1, durationSec: 9 },
    ];
    const seen: string[] = [s.status];
    for (const e of path) {
      const n = transition(s, e);
      expect(n, `${s.status} + ${e.type}`).not.toBeNull();
      s = n as RecorderState;
      seen.push(s.status);
    }
    expect(seen).toEqual([
      'idle',
      'requesting-permission',
      'ready',
      'countdown',
      'recording',
      'recording',
      'stopping',
      'review',
      'uploading',
      'uploading',
      'submitted',
    ]);
    expect(s).toEqual({ status: 'submitted', attempt: 1, durationSec: 9 });
  });

  it('VI-SM-2: the legal side edges', () => {
    expect(next('review', { type: 'RETAKE', mediaLive: true })).toBe('ready');
    expect(next('review', { type: 'RETAKE', mediaLive: false })).toBe('idle');
    expect(next('stopping', { type: 'UPLOAD', attempt: 1, phase: 'upload' })).toBe('uploading'); // last attempt: no review
    expect(next('ready', { type: 'RECORD', attempt: null, endsAt: 1 })).toBe('recording'); // thinkSeconds 0
    expect(next('error', { type: 'UPLOAD', attempt: 1, phase: 'upload' })).toBe('uploading'); // A3 retry
    expect(next('error', { type: 'ACQUIRE' })).toBe('requesting-permission'); // device retry
    expect(next('review', { type: 'FINALIZED', attempt: 0, durationSec: 3 })).toBe('submitted'); // practice keep
  });

  it('VI-SM-3: illegal events are refused (null), never a silent jump', () => {
    // Positive control: the same events are legal from their proper state.
    expect(next('recording', { type: 'STOP' })).toBe('stopping');
    expect(next('ready', { type: 'START', endsAt: 1 })).toBe('countdown');

    expect(next('ready', { type: 'STOP' })).toBeNull();
    expect(next('idle', { type: 'START', endsAt: 1 })).toBeNull();
    expect(next('countdown', { type: 'STOP' })).toBeNull();
    expect(next('recording', { type: 'FINALIZED', attempt: 1, durationSec: 1 })).toBeNull();
    expect(next('stopping', { type: 'START', endsAt: 1 })).toBeNull();
    expect(next('review', { type: 'ACQUIRE' })).toBeNull();
    expect(next('submitted', { type: 'START', endsAt: 1 })).toBeNull();
    expect(next('submitted', { type: 'ACQUIRE' })).toBeNull();
  });

  it('VI-SM-4 (A3): from error there is no edge to a new recording, only to an upload retry or a device retry', () => {
    expect(next('error', { type: 'START', endsAt: 1 })).toBeNull();
    expect(next('error', { type: 'RECORD', attempt: null, endsAt: 1 })).toBeNull();
    expect(next('error', { type: 'UPLOAD', attempt: 1, phase: 'upload' })).toBe('uploading');
  });

  it('VI-SM-5: every state x event pair is handled without throwing (the switch is exhaustive)', () => {
    for (const s of STATES) for (const e of EVENTS) expect(() => transition(s, e)).not.toThrow();
    // RESET leaves any state.
    for (const s of STATES) expect(transition(s, { type: 'RESET', mediaLive: true })?.status).toBe('ready');
  });
});

// ── The controller, driven through fakes ─────────────────────────────

function make(b: FakeBrowser, overrides: Partial<RecorderOptions> = {}) {
  const onSubmitted = vi.fn();
  const c = new RecorderController(
    { question: question(), audioOnly: false, lowBandwidth: false, practice: false, api: apiOf(b), onSubmitted, ...overrides },
    b.env
  );
  return { c, onSubmitted };
}

const status = (c: RecorderController) => c.getSnapshot().state.status;

/** Seconds of speech: one MediaRecorder chunk per timeslice. */
async function speak(rec: FakeMediaRecorder, seconds: number, chunkBytes: number): Promise<void> {
  for (let i = 0; i < seconds; i += 1) {
    await vi.advanceTimersByTimeAsync(TIMESLICE_MS);
    rec.emit(chunkBytes);
  }
}

async function recordTake(b: FakeBrowser, c: RecorderController, seconds: number, chunkBytes = 1 * MiB, thinkMs = 3000) {
  c.start();
  await vi.advanceTimersByTimeAsync(thinkMs);
  const rec = b.recorders[b.recorders.length - 1];
  await speak(rec, seconds, chunkBytes);
  return rec;
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('VI-REC: recording an answer', () => {
  it('VI-REC-1: full path: start(1000), streaming parts, review, keep, finalize; camera off and AudioContext closed on completion', async () => {
    const b = fakeBrowser();
    const { c, onSubmitted } = make(b);
    await c.acquire();
    expect(status(c)).toBe('ready');
    expect(b.getUserMedia).toHaveBeenCalledWith(STANDARD);

    c.start();
    expect(status(c)).toBe('countdown');
    await vi.advanceTimersByTimeAsync(0);
    expect(b.api.startAnswer).toHaveBeenCalledWith({
      questionId: 'q1',
      mimeType: 'video/webm;codecs=vp9,opus',
      audioOnly: false,
      lowBandwidth: false,
      multipart: true,
    });
    await vi.advanceTimersByTimeAsync(3000);
    expect(status(c)).toBe('recording');
    const rec = b.recorders[0];
    expect(rec.startArgs).toEqual([1000]); // never bare start()
    expect(rec.options).toMatchObject({ mimeType: 'video/webm;codecs=vp9,opus', videoBitsPerSecond: 1_500_000, audioBitsPerSecond: 96_000 });

    await speak(rec, 12, 1 * MiB);
    // Parts streamed while recording: two full 5 MiB parts already PUT.
    expect(b.fetch).toHaveBeenCalledTimes(2);

    c.stopEarly();
    expect(status(c)).toBe('stopping');
    await vi.advanceTimersByTimeAsync(10);
    const review = c.getSnapshot().state;
    expect(review).toMatchObject({ status: 'review', attempt: 1, durationSec: 12, mimeType: 'video/webm;codecs=vp9,opus' });

    c.keep();
    expect(status(c)).toBe('uploading');
    await vi.advanceTimersByTimeAsync(10);
    expect(status(c)).toBe('submitted');
    expect(b.api.finalizeAnswer).toHaveBeenCalledWith({
      questionId: 'q1',
      attempt: 1,
      durationSec: 12,
      sizeBytes: 12 * MiB + 3000,
      blurEvents: 0,
      userAgent: 'vitest',
      uploadId: 'up-a1',
      completeToken: 'ct-a1',
      parts: [
        { partNumber: 1, etag: '"etag"' },
        { partNumber: 2, etag: '"etag"' },
        { partNumber: 3, etag: '"etag"' },
      ],
    });
    expect(onSubmitted).toHaveBeenCalledWith({ durationSec: 12, attempt: 1, allAnswered: false });
    // Teardown on completion.
    expect(b.streams[0].allStopped()).toBe(true);
    expect(b.contexts[0].closeCalls).toBe(1);
    expect(b.revoked).toContain((review as { playbackUrl: string }).playbackUrl);
  });

  it('VI-REC-2: stop() waits for a final dataavailable that arrives AFTER the stop event', async () => {
    const b = fakeBrowser();
    b.finalOrder = 'late';
    const { c } = make(b, { question: question({ attemptsAllowed: 1 }) });
    await c.acquire();
    const rec = await recordTake(b, c, 3, 1000);
    rec.finalChunkBytes = 777;
    c.stopEarly();
    await vi.advanceTimersByTimeAsync(1); // 'stop' has fired, the final chunk has not
    expect(status(c)).toBe('stopping');
    await vi.advanceTimersByTimeAsync(20);
    expect(status(c)).toBe('submitted');
    expect(b.api.finalizeAnswer.mock.calls[0][0]).toMatchObject({ sizeBytes: 3 * 1000 + 777 });
  });

  it('VI-REC-3: the hard cap stops the recording at maxSeconds (setTimeout, no display loop needed)', async () => {
    const b = fakeBrowser();
    const { c } = make(b, { question: question({ maxSeconds: 30, thinkSeconds: 0 }) });
    await c.acquire();
    c.start();
    expect(status(c)).toBe('recording');
    const rec = b.recorders[0];
    await speak(rec, 29, 1000);
    expect(status(c)).toBe('recording');
    await vi.advanceTimersByTimeAsync(1000);
    expect(rec.stopCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(10);
    expect(c.getSnapshot().state).toMatchObject({ status: 'review' });
    expect((c.getSnapshot().state as { durationSec: number }).durationSec).toBeLessThanOrEqual(30);
  });

  it('VI-REC-4: duration runs from the first to the last chunk, not from start()', async () => {
    const b = fakeBrowser();
    const { c } = make(b, { question: question({ thinkSeconds: 0 }) });
    await c.acquire();
    c.start();
    const rec = b.recorders[0];
    await vi.advanceTimersByTimeAsync(4000); // encoder warm-up: four silent seconds, no chunks
    await speak(rec, 5, 1000);
    c.stopEarly();
    await vi.advanceTimersByTimeAsync(10);
    // Chunks at 5 s..9 s plus the final one at 9 s: 9 - 5 + 1 timeslice = 5 s, not 9.
    expect((c.getSnapshot().state as { durationSec: number }).durationSec).toBe(5);
  });

  it('VI-REC-5: practice records and reviews locally, never calls the API or R2', async () => {
    const b = fakeBrowser();
    const { c, onSubmitted } = make(b, { practice: true, api: null });
    await c.acquire();
    await recordTake(b, c, 2, 1000);
    c.stopEarly();
    await vi.advanceTimersByTimeAsync(10);
    expect(status(c)).toBe('review');
    c.retake();
    expect(status(c)).toBe('ready');
    await recordTake(b, c, 2, 1000);
    c.stopEarly();
    await vi.advanceTimersByTimeAsync(10);
    c.keep();
    expect(c.getSnapshot().state).toEqual({ status: 'submitted', attempt: 0, durationSec: 2 });
    expect(onSubmitted).toHaveBeenCalledWith({ durationSec: 2, attempt: 0, allAnswered: null });
    expect(b.api.startAnswer).not.toHaveBeenCalled();
    expect(b.api.finalizeAnswer).not.toHaveBeenCalled();
    expect(b.fetch).not.toHaveBeenCalled();
  });

  it('VI-REC-6: audio-only asks for no video, records audio, and says so to the server', async () => {
    const b = fakeBrowser();
    const { c } = make(b, { audioOnly: true });
    await c.acquire();
    expect(b.getUserMedia).toHaveBeenCalledWith(AUDIO_ONLY);
    c.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(b.api.startAnswer.mock.calls[0][0]).toMatchObject({ mimeType: 'audio/webm;codecs=opus', audioOnly: true });
  });

  it('VI-REC-7: blur counts only while recording, and a tab switch (blur + hidden) counts once', async () => {
    const b = fakeBrowser();
    const { c } = make(b, { question: question({ attemptsAllowed: 1 }) });
    await c.acquire();
    b.window.dispatchEvent(new Event('blur')); // not recording: ignored
    b.window.dispatchEvent(new Event('focus'));
    const rec = await recordTake(b, c, 1, 1000);
    b.window.dispatchEvent(new Event('blur'));
    b.document.visibilityState = 'hidden';
    b.document.dispatchEvent(new Event('visibilitychange'));
    expect(c.getSnapshot().blurEvents).toBe(1);
    b.document.visibilityState = 'visible';
    b.document.dispatchEvent(new Event('visibilitychange'));
    b.window.dispatchEvent(new Event('focus'));
    b.window.dispatchEvent(new Event('blur'));
    expect(c.getSnapshot().blurEvents).toBe(2);
    await speak(rec, 1, 1000);
    c.stopEarly();
    await vi.advanceTimersByTimeAsync(20);
    expect(b.api.finalizeAnswer.mock.calls[0][0]).toMatchObject({ blurEvents: 2 });
  });

  it('VI-REC-8: beforeunload is armed while recording and uploading, not while ready', async () => {
    const b = fakeBrowser();
    const { c } = make(b);
    await c.acquire();
    const fire = () => {
      const e = new Event('beforeunload', { cancelable: true });
      b.window.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(fire()).toBe(false);
    await recordTake(b, c, 1, 1000);
    expect(status(c)).toBe('recording');
    expect(fire()).toBe(true);
    c.stopEarly();
    expect(fire()).toBe(true); // stopping
    await vi.advanceTimersByTimeAsync(10);
    c.keep();
    expect(fire()).toBe(true); // uploading
    await vi.advanceTimersByTimeAsync(10);
    expect(status(c)).toBe('submitted');
    expect(fire()).toBe(false);
  });
});

describe('VI-A3: a failed upload never uses an attempt', () => {
  function failingFirstUpload(b: FakeBrowser) {
    b.api.startAnswer.mockReset();
    b.api.startAnswer
      .mockResolvedValueOnce(multipartStart(1, 'a1'))
      .mockResolvedValueOnce(multipartStart(1, 'a1r', 5, 1));
    // The first set of presigned URLs is refused (expired / wrong signature).
    b.fetch.mockImplementation(async (url: unknown) => (String(url).includes('/a1/') ? new Response(null, { status: 403 }) : okPut('"ok"')));
  }

  it('VI-A3-1: the last attempt (2 of 2) fails to upload: error offers retry-upload only; retake/start are refused; the retry reissues attempt 2 (retryOfAttempt), never a third', async () => {
    const b = fakeBrowser();
    failingFirstUpload(b);
    const { c, onSubmitted } = make(b, { question: question({ attemptsAllowed: 2 }) });
    await c.acquire();
    // Use the first attempt and retake, so attempt 2 is the last.
    b.api.startAnswer.mockReset();
    b.api.startAnswer
      .mockResolvedValueOnce(multipartStart(1, 'x1'))
      .mockResolvedValueOnce(multipartStart(2, 'a1'))
      .mockResolvedValueOnce(multipartStart(2, 'a1r', 5, 1));
    await recordTake(b, c, 1, 1000);
    c.stopEarly();
    await vi.advanceTimersByTimeAsync(10);
    expect(status(c)).toBe('review');
    c.retake();
    expect(c.getSnapshot().attemptsLeft).toBe(1);
    await recordTake(b, c, 2, 1000);
    c.stopEarly();
    await vi.advanceTimersByTimeAsync(20);

    const s = c.getSnapshot();
    expect(s.state.status).toBe('error');
    expect(s.state.status === 'error' && s.state.error.code).toBe('upload_failed');
    expect(s.state.status === 'error' && s.state.error.recovery).toBe('retry-upload');
    expect(s.attemptsLeft).toBe(0);
    // Camera off on error.
    expect(b.streams[0].allStopped()).toBe(true);
    expect(b.contexts[0].closeCalls).toBe(1);

    // A caller cannot turn the failure into a new recording.
    c.retake();
    c.start();
    expect(status(c)).toBe('error');
    expect(b.api.startAnswer).toHaveBeenCalledTimes(2);

    c.retryUpload();
    await vi.advanceTimersByTimeAsync(20);
    expect(status(c)).toBe('submitted');
    expect(b.api.startAnswer).toHaveBeenCalledTimes(3);
    expect(b.api.startAnswer.mock.calls[2][0]).toMatchObject({ questionId: 'q1', retryOfAttempt: 2 });
    expect(b.api.finalizeAnswer).toHaveBeenCalledTimes(1);
    expect(b.api.finalizeAnswer.mock.calls[0][0]).toMatchObject({ attempt: 2, uploadId: 'up-a1r', completeToken: 'ct-a1r', sizeBytes: 2000 + 3000 });
    expect(onSubmitted).toHaveBeenCalledWith(expect.objectContaining({ attempt: 2 }));
  });

  it('VI-A3-2: an upload that fails in the background during review surfaces on keep, and the retry is the same attempt', async () => {
    const b = fakeBrowser();
    failingFirstUpload(b);
    const { c } = make(b, { question: question({ attemptsAllowed: 3 }) });
    await c.acquire();
    await recordTake(b, c, 2, 1000);
    c.stopEarly();
    await vi.advanceTimersByTimeAsync(20);
    expect(status(c)).toBe('review'); // the failure does not yank the candidate out of review
    expect(c.getSnapshot().attemptsLeft).toBe(2);
    c.keep();
    await vi.advanceTimersByTimeAsync(20);
    expect(status(c)).toBe('error');
    expect(c.getSnapshot().attemptsLeft).toBe(2);
    c.retryUpload();
    await vi.advanceTimersByTimeAsync(20);
    expect(status(c)).toBe('submitted');
    const calls = b.api.startAnswer.mock.calls.map((call) => call[0]);
    expect(calls).toHaveLength(2);
    expect(calls[0].retryOfAttempt).toBeUndefined();
    expect(calls[1].retryOfAttempt).toBe(1);
    expect(b.api.finalizeAnswer.mock.calls[0][0]).toMatchObject({ attempt: 1 });
  });

  it('VI-A3-3: after a reload, progress[].pendingAttempt is reused (retryOfAttempt), not spent', async () => {
    const b = fakeBrowser();
    b.api.startAnswer.mockResolvedValue(multipartStart(1, 'p', 5, 1));
    const { c } = make(b, { question: question({ attemptsAllowed: 1 }), progress: { attemptsUsed: 1, pendingAttempt: 1 } });
    await c.acquire();
    expect(c.getSnapshot().attemptsLeft).toBe(1);
    c.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(b.api.startAnswer.mock.calls[0][0]).toMatchObject({ retryOfAttempt: 1 });
  });

  it('VI-A3-4: a lost viStartAnswer response is reconciled through viSession, so the retry reissues that attempt', async () => {
    const b = fakeBrowser();
    b.api.startAnswer.mockReset();
    b.api.startAnswer.mockRejectedValueOnce(viError(0, 'server_error')).mockResolvedValueOnce(multipartStart(1, 'a1', 5, 1));
    b.api.session.mockResolvedValueOnce(sessionWith([{ questionId: 'q1', answered: false, attemptsUsed: 1, pendingAttempt: 1 }]));
    const { c } = make(b, { question: question({ attemptsAllowed: 1 }) });
    await c.acquire();
    c.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(b.api.startAnswer).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000); // first backoff
    expect(b.api.session).toHaveBeenCalledTimes(1);
    expect(b.api.startAnswer).toHaveBeenCalledTimes(2);
    expect(b.api.startAnswer.mock.calls[0][0].retryOfAttempt).toBeUndefined();
    expect(b.api.startAnswer.mock.calls[1][0]).toMatchObject({ retryOfAttempt: 1 });
  });

  it('VI-A3-5: cors_etag_missing is surfaced as its own error, and the retry is one PUT under the same attempt', async () => {
    const b = fakeBrowser();
    b.api.startAnswer.mockReset();
    b.api.startAnswer
      .mockResolvedValueOnce(multipartStart(1, 'a1'))
      .mockResolvedValueOnce({ attempt: 1, objectKey: 'k', uploadUrl: 'https://r2.test/single', uploadRetries: 1 });
    // A bucket whose CORS does not expose ETag: every PUT succeeds, no header is readable.
    b.fetch.mockImplementation(async () => okPut(null));
    const { c } = make(b, { question: question({ attemptsAllowed: 1 }) });
    await c.acquire();
    await recordTake(b, c, 2, 1000);
    c.stopEarly();
    await vi.advanceTimersByTimeAsync(20);
    const s = c.getSnapshot().state;
    expect(s.status === 'error' && s.error.code).toBe('cors_etag_missing');
    c.retryUpload();
    await vi.advanceTimersByTimeAsync(20);
    expect(status(c)).toBe('submitted');
    expect(b.api.startAnswer.mock.calls[1][0]).toMatchObject({ retryOfAttempt: 1, multipart: false });
    const single = b.fetch.mock.calls.find((call) => String(call[0]).endsWith('/single'));
    expect(single).toBeDefined();
  });

  it('VI-A3-6: a refusal while recording (attempts exhausted) stops the recording at once; camera off', async () => {
    const b = fakeBrowser();
    b.api.startAnswer.mockReset();
    b.api.startAnswer.mockRejectedValue(viError(429, 'attempts_exhausted'));
    const { c } = make(b, { question: question({ thinkSeconds: 0 }) });
    await c.acquire();
    c.start();
    expect(status(c)).toBe('recording');
    await vi.advanceTimersByTimeAsync(0);
    const s = c.getSnapshot();
    expect(s.state.status === 'error' && s.state.error.code).toBe('attempts_exhausted');
    expect(s.attemptsLeft).toBe(0);
    expect(b.recorders[0].stopCalls).toBe(1);
    expect(b.streams[0].allStopped()).toBe(true);
    expect(b.contexts[0].closeCalls).toBe(1);
  });
});

describe('VI-TD: teardown', () => {
  it('VI-TD-1: dispose mid-recording stops the recorder, every track, the AudioContext and the beforeunload guard', async () => {
    const b = fakeBrowser();
    const { c } = make(b);
    await c.acquire();
    const rec = await recordTake(b, c, 2, 1000);
    c.dispose();
    expect(rec.stopCalls).toBe(1);
    expect(b.streams[0].allStopped()).toBe(true);
    expect(b.contexts[0].closeCalls).toBe(1);
    const e = new Event('beforeunload', { cancelable: true });
    b.window.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
  });

  it('VI-TD-2: a stream that arrives after dispose (permission prompt still open) is stopped on arrival', async () => {
    const b = fakeBrowser();
    let resolveGum: (s: MediaStream) => void = () => undefined;
    b.getUserMedia.mockImplementationOnce(
      () =>
        new Promise<MediaStream>((resolve) => {
          resolveGum = resolve;
        })
    );
    const { c } = make(b);
    const acquiring = c.acquire();
    expect(status(c)).toBe('requesting-permission');
    c.dispose();
    const { FakeStream } = await import('./helpers/videoRecorderFakes');
    const late = new FakeStream(true);
    resolveGum(late as unknown as MediaStream);
    await acquiring;
    expect(late.allStopped()).toBe(true);
    expect(b.contexts).toHaveLength(0);
  });

  it('VI-TD-3: a getUserMedia error leaves nothing open and maps to the taxonomy', async () => {
    const b = fakeBrowser();
    b.getUserMedia.mockRejectedValueOnce(new DOMException('in use', 'NotReadableError'));
    const { c } = make(b);
    await c.acquire();
    const s = c.getSnapshot().state;
    expect(s.status === 'error' && s.error.code).toBe('device_busy');
    expect(b.streams).toHaveLength(0);
  });

  it('VI-TD-4: pagehide (navigation) turns the camera off at once', async () => {
    const b = fakeBrowser();
    const { c } = make(b);
    await c.acquire();
    expect(b.streams[0].allStopped()).toBe(false); // positive control
    b.window.dispatchEvent(new Event('pagehide'));
    expect(b.streams[0].allStopped()).toBe(true);
    expect(b.contexts[0].closeCalls).toBe(1);
    expect(status(c)).toBe('idle');
  });

  it('VI-TD-5: a track that ends mid-recording keeps what was recorded', async () => {
    const b = fakeBrowser();
    const { c } = make(b);
    await c.acquire();
    await recordTake(b, c, 3, 1000);
    b.streams[0].tracks[0].end();
    await vi.advanceTimersByTimeAsync(10);
    expect(c.getSnapshot().state).toMatchObject({ status: 'review' });
  });
});

describe('VI-AUD1: wave 2 audit #1, a finalize that landed is success, never "expired"', () => {
  it('VI-AUD1-1: after a finalize whose reply was lost, "try again" checks viSession first and lands on submitted without finalizing again', async () => {
    const b = fakeBrowser();
    b.api.finalizeAnswer.mockReset();
    b.api.finalizeAnswer.mockRejectedValue(viError(0, 'server_error'));
    b.api.session.mockResolvedValue(sessionWith([{ questionId: 'q1', answered: false, attemptsUsed: 1, pendingAttempt: 1 }]));
    const { c, onSubmitted } = make(b, { question: question({ attemptsAllowed: 1 }) });
    await c.acquire();
    await recordTake(b, c, 2, 1000);
    c.stopEarly();
    await vi.advanceTimersByTimeAsync(20_000); // the try plus 1 s, 3 s, 9 s retries
    const s = c.getSnapshot().state;
    // Positive control: the automatic retries ran out and the candidate is offered a retry.
    expect(s.status === 'error' && s.error.recovery).toBe('retry-upload');
    expect(b.api.finalizeAnswer).toHaveBeenCalledTimes(4);
    // The last of those finalizes did land: the interview is submitted. A
    // blind repeat would now get 409 already_submitted.
    b.api.session.mockResolvedValue(sessionWith([{ questionId: 'q1', answered: true, attemptsUsed: 1, pendingAttempt: null }], 'submitted'));
    b.api.finalizeAnswer.mockRejectedValue(viError(409, 'already_submitted'));
    c.retryUpload();
    await vi.advanceTimersByTimeAsync(20);
    expect(c.getSnapshot().state).toEqual({ status: 'submitted', attempt: 1, durationSec: 2 });
    expect(onSubmitted).toHaveBeenCalledWith({ durationSec: 2, attempt: 1, allAnswered: true });
    expect(b.api.finalizeAnswer).toHaveBeenCalledTimes(4); // checked, not re-sent
    expect(b.api.startAnswer).toHaveBeenCalledTimes(1); // and no new attempt
  });

  it('VI-AUD1-2: 409 already_submitted in reply to the recorder\'s own finalize is success; on a start it is still an error', async () => {
    const b = fakeBrowser();
    b.api.finalizeAnswer.mockReset();
    b.api.finalizeAnswer.mockRejectedValueOnce(viError(409, 'already_submitted'));
    const { c, onSubmitted } = make(b, { question: question({ attemptsAllowed: 1 }) });
    await c.acquire();
    await recordTake(b, c, 2, 1000);
    c.stopEarly();
    await vi.advanceTimersByTimeAsync(20);
    expect(c.getSnapshot().state).toEqual({ status: 'submitted', attempt: 1, durationSec: 2 });
    expect(onSubmitted).toHaveBeenCalledWith({ durationSec: 2, attempt: 1, allAnswered: true });

    // The same code from viStartAnswer is not this recorder's own answer landing.
    const b2 = fakeBrowser();
    b2.api.startAnswer.mockReset();
    b2.api.startAnswer.mockRejectedValue(viError(409, 'already_submitted'));
    const { c: c2, onSubmitted: onSubmitted2 } = make(b2);
    await c2.acquire();
    c2.start();
    await vi.advanceTimersByTimeAsync(0);
    const s2 = c2.getSnapshot().state;
    expect(s2.status === 'error' && s2.error.code).toBe('expired');
    expect(onSubmitted2).not.toHaveBeenCalled();
  });
});

describe('VI-AUD3: wave 2 audit #3, an attempt issued late never fails an honest answer as tampered', () => {
  /** The server's AC-7 rule: refuse when less than durationSec * 0.5 has passed since startedAt. */
  function timingServer(b: FakeBrowser) {
    let startedAt = Number.POSITIVE_INFINITY;
    let release: () => void = () => undefined;
    b.api.startAnswer.mockReset();
    b.api.startAnswer.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => {
            startedAt = Date.now(); // stamped when issued, i.e. just before the reply
            resolve(multipartStart(1, 'a1'));
          };
        })
    );
    b.api.finalizeAnswer.mockReset();
    b.api.finalizeAnswer.mockImplementation(async (req: { durationSec: number }) => {
      if (Date.now() - startedAt < req.durationSec * 500) throw viError(400, 'tampered');
      return { ok: true as const, answeredCount: 1, totalQuestions: 1, allAnswered: true };
    });
    return { release: () => release() };
  }

  it('VI-AUD3-1: viStartAnswer held up past the end of a 20 s answer: the finalize waits for the server window, is sent once, and no error is shown', async () => {
    const b = fakeBrowser();
    const server = timingServer(b);
    const { c, onSubmitted } = make(b, { question: question({ thinkSeconds: 0, attemptsAllowed: 1 }) });
    const seen: string[] = [];
    c.subscribe(() => seen.push(c.getSnapshot().state.status));
    await c.acquire();
    c.start();
    await speak(b.recorders[0], 20, 1000);
    c.stopEarly();
    await vi.advanceTimersByTimeAsync(20);
    expect(status(c)).toBe('uploading'); // waiting on the attempt
    server.release(); // issued only now, after the recording ended
    await vi.advanceTimersByTimeAsync(5_000);
    // Positive control: the upload finished and the recorder is in the finalize phase, holding.
    expect(c.getSnapshot().state).toEqual({ status: 'uploading', attempt: 1, phase: 'finalize' });
    expect(b.fetch).toHaveBeenCalled();
    expect(b.api.finalizeAnswer).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(6_100); // 20 * 0.5 s + 1 s margin since the issue
    expect(status(c)).toBe('submitted');
    expect(b.api.finalizeAnswer).toHaveBeenCalledTimes(1);
    expect(onSubmitted).toHaveBeenCalledWith({ durationSec: 20, attempt: 1, allAnswered: true });
    expect(seen).not.toContain('error');
  });

  it('VI-AUD3-2: an attempt issued in the think phase finalizes at once; one unexpected tampered is retried silently, a second is shown', async () => {
    const b = fakeBrowser();
    const { c, onSubmitted } = make(b, { question: question({ attemptsAllowed: 1 }) });
    b.api.finalizeAnswer.mockReset();
    b.api.finalizeAnswer
      .mockRejectedValueOnce(viError(400, 'tampered'))
      .mockResolvedValueOnce({ ok: true as const, answeredCount: 1, totalQuestions: 1, allAnswered: true });
    await c.acquire();
    await recordTake(b, c, 4, 1000);
    c.stopEarly();
    await vi.advanceTimersByTimeAsync(20);
    expect(b.api.finalizeAnswer).toHaveBeenCalledTimes(1); // no wait: the recording covered the window
    expect(status(c)).toBe('uploading');
    await vi.advanceTimersByTimeAsync(3_100); // 4 * 0.5 s + 1 s
    expect(status(c)).toBe('submitted');
    expect(b.api.finalizeAnswer).toHaveBeenCalledTimes(2);
    expect(onSubmitted).toHaveBeenCalledTimes(1);

    const b2 = fakeBrowser();
    const { c: c2 } = make(b2, { question: question({ attemptsAllowed: 1 }) });
    b2.api.finalizeAnswer.mockReset();
    b2.api.finalizeAnswer.mockRejectedValue(viError(400, 'tampered'));
    await c2.acquire();
    await recordTake(b2, c2, 4, 1000);
    c2.stopEarly();
    await vi.advanceTimersByTimeAsync(5_000);
    const s2 = c2.getSnapshot().state;
    expect(s2.status === 'error' && s2.error.code).toBe('upload_failed');
    expect(b2.api.finalizeAnswer).toHaveBeenCalledTimes(2);
  });
});

describe('VI-AUD5: wave 2 audit #5, a permanent finalize refusal re-uploads under the same attempt', () => {
  it('VI-AUD5-1: finalize refused with invalid_request: "try again" re-uploads with retryOfAttempt and finalizes the new upload id, never a fresh attempt', async () => {
    const b = fakeBrowser();
    b.api.startAnswer.mockReset();
    b.api.startAnswer.mockResolvedValueOnce(multipartStart(1, 'a1')).mockResolvedValueOnce(multipartStart(1, 'a1r', 5, 1));
    b.api.finalizeAnswer.mockReset();
    b.api.finalizeAnswer
      .mockRejectedValueOnce(viError(400, 'invalid_request'))
      .mockResolvedValue({ ok: true as const, answeredCount: 1, totalQuestions: 1, allAnswered: true });
    const { c, onSubmitted } = make(b, { question: question({ attemptsAllowed: 1 }) });
    await c.acquire();
    await recordTake(b, c, 2, 1000);
    c.stopEarly();
    await vi.advanceTimersByTimeAsync(20);
    const s = c.getSnapshot().state;
    // Positive control: the refusal surfaced as a retryable upload error.
    expect(s.status === 'error' && s.error.recovery).toBe('retry-upload');
    expect(b.api.startAnswer).toHaveBeenCalledTimes(1);
    c.retryUpload();
    await vi.advanceTimersByTimeAsync(20);
    expect(status(c)).toBe('submitted');
    expect(b.api.startAnswer).toHaveBeenCalledTimes(2);
    expect(b.api.startAnswer.mock.calls[1][0]).toMatchObject({ retryOfAttempt: 1 });
    expect(b.api.finalizeAnswer).toHaveBeenCalledTimes(2);
    expect(b.api.finalizeAnswer.mock.calls[1][0]).toMatchObject({ attempt: 1, uploadId: 'up-a1r', completeToken: 'ct-a1r' });
    expect(onSubmitted).toHaveBeenCalledWith(expect.objectContaining({ attempt: 1 }));
  });

  it('VI-AUD5-2: complete_failed after its automatic retries also re-uploads; a lost reply only repeats the finalize', async () => {
    const b = fakeBrowser();
    b.api.startAnswer.mockReset();
    b.api.startAnswer.mockResolvedValueOnce(multipartStart(1, 'a1')).mockResolvedValueOnce(multipartStart(1, 'a1r', 5, 1));
    b.api.finalizeAnswer.mockReset();
    b.api.finalizeAnswer.mockRejectedValue(viError(502, 'complete_failed'));
    const { c } = make(b, { question: question({ attemptsAllowed: 1 }) });
    await c.acquire();
    await recordTake(b, c, 2, 1000);
    c.stopEarly();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(status(c)).toBe('error');
    expect(b.api.finalizeAnswer).toHaveBeenCalledTimes(4);
    b.api.finalizeAnswer.mockResolvedValue({ ok: true as const, answeredCount: 1, totalQuestions: 1, allAnswered: true });
    c.retryUpload();
    await vi.advanceTimersByTimeAsync(20);
    expect(status(c)).toBe('submitted');
    expect(b.api.startAnswer.mock.calls[1][0]).toMatchObject({ retryOfAttempt: 1 });

    // Control: a finalize that never got an answer is repeated as a finalize only.
    const b2 = fakeBrowser();
    b2.api.finalizeAnswer.mockReset();
    b2.api.finalizeAnswer.mockRejectedValue(viError(0, 'server_error'));
    const { c: c2 } = make(b2, { question: question({ attemptsAllowed: 1 }) });
    await c2.acquire();
    await recordTake(b2, c2, 2, 1000);
    c2.stopEarly();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(status(c2)).toBe('error');
    b2.api.finalizeAnswer.mockResolvedValue({ ok: true as const, answeredCount: 1, totalQuestions: 1, allAnswered: true });
    c2.retryUpload();
    await vi.advanceTimersByTimeAsync(20);
    expect(status(c2)).toBe('submitted');
    expect(b2.api.startAnswer).toHaveBeenCalledTimes(1);
  });
});

describe('VI-AUD6: wave 2 audit #6, never a dead-end recovery; audio-only only when the kit allows it', () => {
  it('VI-AUD6-1: a start refused with invalid_request drops the recording, offers "record again" (not retry-upload) and gives the attempt back', async () => {
    const b = fakeBrowser();
    b.api.startAnswer.mockReset();
    b.api.startAnswer.mockRejectedValueOnce(viError(400, 'invalid_request')).mockResolvedValue(multipartStart(1, 'a1'));
    const { c } = make(b, { question: question({ thinkSeconds: 0, attemptsAllowed: 2 }) });
    await c.acquire();
    expect(c.getSnapshot().attemptsLeft).toBe(2);
    c.start();
    expect(status(c)).toBe('recording');
    expect(c.getSnapshot().attemptsLeft).toBe(1);
    await vi.advanceTimersByTimeAsync(0);
    const s = c.getSnapshot();
    // Positive control: the refusal surfaced.
    expect(s.state.status).toBe('error');
    expect(s.state.status === 'error' && s.state.error.recovery).toBe('retake');
    expect(s.state.status === 'error' && s.state.error.recovery).not.toBe('retry-upload');
    expect(s.attemptsLeft).toBe(2); // nothing was issued
    expect(b.recorders[0].stopCalls).toBe(1);
    c.retryUpload(); // the old dead end: must stay a no-op, the recording is gone
    expect(status(c)).toBe('error');
    c.retake();
    await vi.advanceTimersByTimeAsync(0);
    expect(status(c)).toBe('ready');
    c.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(status(c)).toBe('recording');
    expect(b.api.startAnswer).toHaveBeenCalledTimes(2);
    expect(b.api.startAnswer.mock.calls[1][0].retryOfAttempt).toBeUndefined();
    expect(c.getSnapshot().state).toMatchObject({ attempt: 1 });
  });

  it('VI-AUD6-2: a refused reuse of pendingAttempt gives the pending attempt back', async () => {
    const b = fakeBrowser();
    b.api.startAnswer.mockReset();
    b.api.startAnswer.mockRejectedValueOnce(viError(400, 'invalid_request'));
    const { c } = make(b, { question: question({ thinkSeconds: 0, attemptsAllowed: 1 }), progress: { attemptsUsed: 1, pendingAttempt: 1 } });
    await c.acquire();
    c.start();
    expect(b.api.startAnswer.mock.calls[0][0]).toMatchObject({ retryOfAttempt: 1 }); // positive control
    await vi.advanceTimersByTimeAsync(0);
    const s = c.getSnapshot();
    expect(s.state.status === 'error' && s.state.error.recovery).toBe('retake');
    expect(s.attemptsLeft).toBe(1);
  });

  it('VI-AUD6-3: no camera offers audio-only only when the kit allows it', async () => {
    const allowed = fakeBrowser();
    allowed.getUserMedia.mockRejectedValueOnce(new DOMException('none', 'NotFoundError'));
    const { c: ca } = make(allowed, { allowAudioOnly: true });
    await ca.acquire();
    const sa = ca.getSnapshot().state;
    // Positive control: allowed by the kit, offered.
    expect(sa.status === 'error' && sa.error.code).toBe('no_camera');
    expect(sa.status === 'error' && sa.error.recovery).toBe('audio-only');
    expect(sa.status === 'error' && sa.error.canUseAudioOnly).toBe(true);

    const notAllowed = fakeBrowser();
    notAllowed.getUserMedia.mockRejectedValueOnce(new DOMException('none', 'NotFoundError'));
    const { c: cn } = make(notAllowed); // allowAudioOnly defaults to false
    await cn.acquire();
    const sn = cn.getSnapshot().state;
    expect(sn.status === 'error' && sn.error.code).toBe('no_camera');
    expect(sn.status === 'error' && sn.error.recovery).toBe('retry-devices');
    expect(sn.status === 'error' && sn.error.canUseAudioOnly).toBe(false);
  });

  it('VI-AUD6-4: a browser that can only record audio offers audio-only only when the kit allows it', async () => {
    const audioOnlyBrowser = (t: string) => t.startsWith('audio/');
    const allowed = fakeBrowser({ supported: audioOnlyBrowser });
    const { c: ca } = make(allowed, { allowAudioOnly: true });
    await ca.acquire();
    const sa = ca.getSnapshot().state;
    expect(sa.status === 'error' && sa.error.code).toBe('unsupported_browser');
    expect(sa.status === 'error' && sa.error.canUseAudioOnly).toBe(true);

    const notAllowed = fakeBrowser({ supported: audioOnlyBrowser });
    const { c: cn } = make(notAllowed, { allowAudioOnly: false });
    await cn.acquire();
    const sn = cn.getSnapshot().state;
    expect(sn.status === 'error' && sn.error.code).toBe('unsupported_browser');
    expect(sn.status === 'error' && sn.error.canUseAudioOnly).toBe(false);
  });
});

describe('VI-N1: decision D-N1, a 401 after a working session means the link was replaced', () => {
  it('VI-N1-1: positive control: a 401 before any session was established maps as before (link not valid, contact)', async () => {
    const b = fakeBrowser();
    b.api.startAnswer.mockReset();
    b.api.startAnswer.mockRejectedValue(viError(401, 'unauthorized'));
    const { c } = make(b, { question: question({ thinkSeconds: 0 }) }); // sessionEstablished defaults to false
    await c.acquire();
    c.start();
    await vi.advanceTimersByTimeAsync(0);
    const s = c.getSnapshot().state;
    expect(s.status === 'error' && s.error.code).toBe('expired');
    expect(s.status === 'error' && s.error.reason).toBe('unauthorized_401');
  });

  it('VI-N1-2: a 401 from viStartAnswer after a session maps to link_replaced, with the exact copy and no in-tab recovery', async () => {
    const b = fakeBrowser();
    b.api.startAnswer.mockReset();
    b.api.startAnswer.mockRejectedValue(viError(401, 'unauthorized'));
    const { c } = make(b, { question: question({ thinkSeconds: 0 }), sessionEstablished: true });
    await c.acquire();
    c.start();
    await vi.advanceTimersByTimeAsync(0);
    const s = c.getSnapshot().state;
    expect(s.status).toBe('error');
    if (s.status !== 'error') return;
    expect(s.error.code).toBe('link_replaced');
    expect(s.error.message).toBe('This link was replaced. Check your email for the new one');
    expect(s.error.recovery).toBe('use-new-link');
    expect(['retry-upload', 'retake', 'retry-devices']).not.toContain(s.error.recovery);
    // None of the in-tab recoveries does anything.
    const gumCalls = b.getUserMedia.mock.calls.length;
    c.retryUpload();
    c.retake();
    c.retryDevices();
    await vi.advanceTimersByTimeAsync(0);
    expect(status(c)).toBe('error');
    expect(b.getUserMedia.mock.calls.length).toBe(gumCalls);
    expect(b.api.startAnswer).toHaveBeenCalledTimes(1);
  });

  it('VI-N1-3: a successful call establishes the session: a later 401 from viFinalizeAnswer is link_replaced', async () => {
    const b = fakeBrowser();
    b.api.finalizeAnswer.mockReset();
    b.api.finalizeAnswer.mockRejectedValue(viError(401, 'unauthorized'));
    const { c, onSubmitted } = make(b, { question: question({ attemptsAllowed: 1 }) }); // not established up front
    await c.acquire();
    await recordTake(b, c, 2, 1000); // viStartAnswer succeeded here
    c.stopEarly();
    await vi.advanceTimersByTimeAsync(20);
    const s = c.getSnapshot().state;
    expect(s.status === 'error' && s.error.code).toBe('link_replaced');
    expect(onSubmitted).not.toHaveBeenCalled();
  });

  it('VI-N1-4: a 401 from the viSession check before a repeated finalize is link_replaced too', async () => {
    const b = fakeBrowser();
    b.api.finalizeAnswer.mockReset();
    b.api.finalizeAnswer.mockRejectedValue(viError(0, 'server_error'));
    b.api.session.mockRejectedValue(viError(401, 'unauthorized'));
    const { c } = make(b, { question: question({ attemptsAllowed: 1 }), sessionEstablished: true });
    await c.acquire();
    await recordTake(b, c, 2, 1000);
    c.stopEarly();
    await vi.advanceTimersByTimeAsync(2_000); // first finalize lost; the retry checks viSession first
    const s = c.getSnapshot().state;
    expect(s.status === 'error' && s.error.code).toBe('link_replaced');
    expect(b.api.session).toHaveBeenCalled();
  });
});

describe('VI-DEC: decisions D-mime and D-retry-count (2026-12-11): the server decides reissues, not the client', () => {
  it('VI-DEC-1: a pendingAttempt from a video session is reused after switching to audio-only (a different mime)', async () => {
    const b = fakeBrowser();
    b.api.startAnswer.mockResolvedValue(multipartStart(1, 'p'));
    const { c } = make(b, {
      audioOnly: true,
      allowAudioOnly: true,
      question: question({ attemptsAllowed: 1 }),
      progress: { attemptsUsed: 1, pendingAttempt: 1 },
    });
    await c.acquire();
    expect(c.getSnapshot().attemptsLeft).toBe(1);
    c.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(b.api.startAnswer).toHaveBeenCalledTimes(1);
    expect(b.api.startAnswer.mock.calls[0][0]).toMatchObject({ retryOfAttempt: 1, mimeType: 'audio/webm;codecs=opus', audioOnly: true });
  });

  it('VI-DEC-2: a take abandoned with nothing recorded offers its attempt again with retryOfAttempt', async () => {
    const b = fakeBrowser();
    b.api.startAnswer.mockReset();
    b.api.startAnswer.mockResolvedValueOnce(multipartStart(1, 'a1')).mockResolvedValueOnce(multipartStart(1, 'a1b'));
    const { c } = make(b, { question: question({ thinkSeconds: 0, attemptsAllowed: 1 }) });
    await c.acquire();
    c.start();
    await vi.advanceTimersByTimeAsync(0);
    b.recorders[0].finalChunkBytes = 0; // a dead encoder: no bytes at all
    c.stopEarly();
    await vi.advanceTimersByTimeAsync(10);
    const s = c.getSnapshot();
    expect(s.state.status === 'error' && s.state.error.reason).toBe('empty_recording'); // positive control
    expect(s.attemptsLeft).toBe(1); // not spent
    c.retryDevices();
    await vi.advanceTimersByTimeAsync(0);
    c.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(b.api.startAnswer).toHaveBeenCalledTimes(2);
    expect(b.api.startAnswer.mock.calls[1][0]).toMatchObject({ retryOfAttempt: 1 });
  });

  it('VI-DEC-3: no local retry budget: a third upload retry still asks for the same attempt; only the server\'s 409 stops it', async () => {
    const b = fakeBrowser();
    b.api.startAnswer.mockReset();
    b.api.startAnswer
      .mockResolvedValueOnce(multipartStart(1, 'bad0'))
      .mockResolvedValueOnce(multipartStart(1, 'bad1', 5, 1))
      .mockResolvedValueOnce(multipartStart(1, 'bad2', 5, 2))
      .mockRejectedValueOnce(viError(409, 'retry_not_allowed'));
    b.fetch.mockImplementation(async () => new Response(null, { status: 403 }));
    const { c } = make(b, { question: question({ attemptsAllowed: 2 }) });
    await c.acquire();
    await recordTake(b, c, 2, 1000);
    c.stopEarly();
    await vi.advanceTimersByTimeAsync(20);
    c.keep();
    await vi.advanceTimersByTimeAsync(20);
    for (let i = 0; i < 3; i += 1) {
      const s = c.getSnapshot().state;
      expect(s.status === 'error' && s.error.recovery).toBe('retry-upload');
      c.retryUpload();
      await vi.advanceTimersByTimeAsync(20);
    }
    const calls = b.api.startAnswer.mock.calls.map((call) => call[0]);
    expect(calls).toHaveLength(4);
    expect(calls.slice(1).map((r) => r.retryOfAttempt)).toEqual([1, 1, 1]);
    // The server said no: the way on is an explicit new recording, never a silent fresh attempt.
    const s = c.getSnapshot();
    expect(s.state.status === 'error' && s.state.error.recovery).toBe('retake');
    expect(b.api.startAnswer).toHaveBeenCalledTimes(4);
  });
});

describe('VI-SIZE: decision D-size, an answer over maxUploadBytes is stopped, never uploaded, re-recorded once as the same attempt', () => {
  // maxSeconds 30 -> maxUploadBytes(30) = 15,013,576 bytes (~14.3 MiB): 14 one-MiB chunks fit, the 15th does not.
  const q30 = () => question({ maxSeconds: 30, thinkSeconds: 0, attemptsAllowed: 1 });

  it('VI-SIZE-1: positive control: an answer just under the cap uploads and finalizes normally', async () => {
    const { maxUploadBytes } = await import('../src/lib/videoInterviewPolicy');
    expect(maxUploadBytes(30)).toBe(15_013_576);
    const b = fakeBrowser();
    const { c } = make(b, { question: q30() });
    await c.acquire();
    c.start();
    b.recorders[0].finalChunkBytes = 1000;
    await speak(b.recorders[0], 14, 1 * MiB);
    c.stopEarly();
    await vi.advanceTimersByTimeAsync(20);
    expect(status(c)).toBe('submitted');
    expect(b.api.finalizeAnswer.mock.calls[0][0]).toMatchObject({ sizeBytes: 14 * MiB + 1000 });
  });

  it('VI-SIZE-2: going past the cap stops recording and uploading at once; the re-record is the SAME attempt on low bandwidth', async () => {
    const b = fakeBrowser();
    b.api.startAnswer.mockReset();
    b.api.startAnswer.mockResolvedValueOnce(multipartStart(1, 'a1')).mockResolvedValueOnce(multipartStart(1, 'a1r', 5, 1));
    const { c } = make(b, { question: q30() });
    await c.acquire();
    c.start();
    const rec = b.recorders[0];
    await speak(rec, 14, 1 * MiB);
    expect(status(c)).toBe('recording'); // positive control: under the cap it records on
    const putsBefore = b.fetch.mock.calls.length;
    await speak(rec, 1, 1 * MiB); // the 15th MiB crosses the cap
    expect(rec.stopCalls).toBe(1);
    await speak(rec, 2, 1 * MiB); // late chunks are not kept or sent
    await vi.advanceTimersByTimeAsync(20);
    const s = c.getSnapshot();
    expect(s.state.status === 'error' && s.state.error.recovery).toBe('rerecord-low-bandwidth');
    expect(b.fetch.mock.calls.length).toBe(putsBefore); // nothing more went to R2
    expect(b.api.finalizeAnswer).not.toHaveBeenCalled();
    expect(s.attemptsLeft).toBe(1); // the attempt is offered again
    expect(b.streams[0].allStopped()).toBe(true);

    c.retake();
    await vi.advanceTimersByTimeAsync(0);
    expect(status(c)).toBe('ready');
    expect(c.getSnapshot().lowBandwidth).toBe(true);
    expect(b.getUserMedia).toHaveBeenLastCalledWith(LOW_BANDWIDTH);
    c.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(b.api.startAnswer).toHaveBeenCalledTimes(2);
    expect(b.api.startAnswer.mock.calls[1][0]).toMatchObject({ retryOfAttempt: 1, lowBandwidth: true });
    expect(b.recorders[1].options).toMatchObject({ videoBitsPerSecond: 600_000, audioBitsPerSecond: 64_000 });
    await speak(b.recorders[1], 5, 100_000);
    c.stopEarly();
    await vi.advanceTimersByTimeAsync(20);
    expect(status(c)).toBe('submitted');
    expect(b.api.finalizeAnswer.mock.calls[0][0]).toMatchObject({ attempt: 1 });
  });

  it('VI-SIZE-3: never loops: a second oversize on the same question offers no re-record, and no fresh attempt is ever taken', async () => {
    const b = fakeBrowser();
    b.api.startAnswer.mockReset();
    b.api.startAnswer.mockResolvedValueOnce(multipartStart(1, 'a1')).mockResolvedValueOnce(multipartStart(1, 'a1r', 5, 1));
    const { c } = make(b, { question: q30() });
    await c.acquire();
    c.start();
    await speak(b.recorders[0], 15, 1 * MiB);
    await vi.advanceTimersByTimeAsync(20);
    expect(c.getSnapshot().state).toMatchObject({ status: 'error', error: { recovery: 'rerecord-low-bandwidth' } });
    c.retake();
    await vi.advanceTimersByTimeAsync(0);
    c.start();
    await speak(b.recorders[1], 15, 1 * MiB);
    await vi.advanceTimersByTimeAsync(20);
    const s = c.getSnapshot().state;
    expect(s.status === 'error' && s.error.recovery).toBe('contact-recruiter');
    c.retake();
    c.retryUpload();
    c.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(status(c)).toBe('error');
    const calls = b.api.startAnswer.mock.calls.map((call) => call[0]);
    expect(calls).toHaveLength(2);
    expect(calls[1].retryOfAttempt).toBe(1);
  });

  it('VI-SIZE-6 (AC-19): a second oversize with an attempt still unissued offers a fresh attempt, low-bandwidth kept, never a dead end', async () => {
    const b = fakeBrowser();
    b.api.startAnswer.mockReset();
    b.api.startAnswer
      .mockResolvedValueOnce(multipartStart(1, 'a1'))
      .mockResolvedValueOnce(multipartStart(1, 'a1r', 5, 1))
      .mockResolvedValueOnce(multipartStart(2, 'a2'));
    const { c } = make(b, { question: question({ maxSeconds: 30, thinkSeconds: 0, attemptsAllowed: 2 }) });
    await c.acquire();
    c.start();
    await speak(b.recorders[0], 15, 1 * MiB);
    await vi.advanceTimersByTimeAsync(20);
    c.retake(); // the one same-attempt low-bandwidth re-record
    await vi.advanceTimersByTimeAsync(0);
    c.start();
    await speak(b.recorders[1], 15, 1 * MiB);
    await vi.advanceTimersByTimeAsync(20);
    const s = c.getSnapshot().state;
    expect(s.status === 'error' && s.error.recovery).toBe('retake');
    expect(c.attemptsLeft()).toBe(1);
    c.retake();
    await vi.advanceTimersByTimeAsync(0);
    c.start();
    await vi.advanceTimersByTimeAsync(0);
    const calls = b.api.startAnswer.mock.calls.map((call) => call[0]);
    expect(calls).toHaveLength(3);
    expect(calls[1].retryOfAttempt).toBe(1); // positive control: the re-record was the same attempt
    expect(calls[2].retryOfAttempt).toBeUndefined(); // then a fresh attempt
    expect(calls[2].lowBandwidth).toBe(true);
  });

  it('VI-SIZE-4: a 409 on the same-attempt re-record is shown, never turned silently into a fresh attempt', async () => {
    const b = fakeBrowser();
    b.api.startAnswer.mockReset();
    b.api.startAnswer
      .mockResolvedValueOnce(multipartStart(1, 'a1'))
      .mockRejectedValueOnce(viError(409, 'retry_not_allowed'))
      .mockResolvedValue(multipartStart(2, 'a2'));
    const { c } = make(b, { question: question({ maxSeconds: 30, thinkSeconds: 0, attemptsAllowed: 2 }) });
    await c.acquire();
    c.start();
    await speak(b.recorders[0], 15, 1 * MiB);
    await vi.advanceTimersByTimeAsync(20);
    c.retake();
    await vi.advanceTimersByTimeAsync(0);
    c.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(b.api.startAnswer.mock.calls[1][0]).toMatchObject({ retryOfAttempt: 1 }); // positive control
    const s = c.getSnapshot().state;
    expect(s.status === 'error' && s.error.recovery).toBe('retake'); // explicit, the candidate decides
    expect(b.api.startAnswer).toHaveBeenCalledTimes(2); // no silent third, fresh call
  });

  it('VI-SIZE-5: a server tampered that survives the silent timing retry goes to the re-record offer, not a re-upload loop', async () => {
    const b = fakeBrowser();
    b.api.startAnswer.mockReset();
    b.api.startAnswer.mockResolvedValueOnce(multipartStart(1, 'a1')).mockResolvedValueOnce(multipartStart(1, 'a1r', 5, 1));
    b.api.finalizeAnswer.mockReset();
    b.api.finalizeAnswer.mockRejectedValue(viError(400, 'tampered')); // the server refused the size and deleted it
    const { c } = make(b, { question: question({ attemptsAllowed: 1 }) });
    await c.acquire();
    await recordTake(b, c, 4, 1000);
    c.stopEarly();
    await vi.advanceTimersByTimeAsync(5_000);
    const s = c.getSnapshot().state;
    expect(b.api.finalizeAnswer).toHaveBeenCalledTimes(2); // the try and the one silent timing retry
    expect(s.status === 'error' && s.error.recovery).toBe('rerecord-low-bandwidth');
    c.retryUpload(); // no re-upload of bytes the server deleted
    await vi.advanceTimersByTimeAsync(20);
    expect(b.api.startAnswer).toHaveBeenCalledTimes(1);
    c.retake();
    await vi.advanceTimersByTimeAsync(0);
    c.start();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(b.api.startAnswer.mock.calls[1][0]).toMatchObject({ retryOfAttempt: 1, lowBandwidth: true });
    await speak(b.recorders[1], 2, 1000);
    c.stopEarly();
    await vi.advanceTimersByTimeAsync(5_000);
    const s2 = c.getSnapshot().state;
    expect(s2.status === 'error' && s2.error.recovery).toBe('contact-recruiter'); // second time: no loop
    expect(b.api.startAnswer).toHaveBeenCalledTimes(2);
  });
});

describe('VI-W3: wave 3, the camera is off while a committed answer uploads in the background', () => {
  it('VI-W3-1: keep() stops every track and closes the AudioContext at once, while the upload is still running; finishing needs no camera', async () => {
    const b = fakeBrowser();
    let release: (value: { ok: true; answeredCount: number; totalQuestions: number; allAnswered: boolean }) => void = () => undefined;
    b.api.finalizeAnswer.mockImplementationOnce(
      () => new Promise((resolve) => {
        release = resolve;
      })
    );
    const { c, onSubmitted } = make(b);
    await c.acquire();
    await recordTake(b, c, 2, 1000);
    c.stopEarly();
    await vi.advanceTimersByTimeAsync(10);
    expect(status(c)).toBe('review');
    // Positive control: still live while reviewing, because a retake may follow.
    expect(b.streams[0].allStopped()).toBe(false);
    expect(b.contexts[0].closeCalls).toBe(0);

    c.keep();
    await vi.advanceTimersByTimeAsync(10);
    expect(status(c)).toBe('uploading');
    expect(b.streams[0].allStopped()).toBe(true);
    expect(b.contexts[0].closeCalls).toBe(1);

    release({ ok: true, answeredCount: 1, totalQuestions: 3, allAnswered: false });
    await vi.advanceTimersByTimeAsync(10);
    expect(status(c)).toBe('submitted');
    expect(onSubmitted).toHaveBeenCalledWith(expect.objectContaining({ attempt: 1 }));
    expect(b.getUserMedia).toHaveBeenCalledTimes(1);
  });
});
