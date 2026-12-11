// Video interviews Wave 2 (VI2.2): the useRecorder hook's teardown and API
// ownership, src/lib/videoRecorder/useRecorder.ts. React is replaced by a
// minimal hook runtime (tests/helpers/fakeReact.ts) so the hook's real effect
// cleanup runs on unmount without jsdom; the service module is mocked so
// Firebase is never initialised.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react', async () => await import('./helpers/fakeReact'));
const service = vi.hoisted(() => ({
  viStartAnswer: vi.fn(),
  viFinalizeAnswer: vi.fn(),
  viGetSession: vi.fn(),
}));
vi.mock('../src/services/videoInterviewTokenApi', () => service);

import { useRecorder, type UseRecorderOptions } from '../src/lib/videoRecorder/useRecorder';
import { renderHook } from './helpers/fakeReact';
import { FakeStream, fakeBrowser, multipartStart, question } from './helpers/videoRecorderFakes';

const TOKEN = 'VI-FLOW-token-abcdefghijklmnopqrstuvwxyz0123456';

function options(env: UseRecorderOptions['env'], overrides: Partial<UseRecorderOptions> = {}): UseRecorderOptions {
  return {
    question: question({ thinkSeconds: 0 }),
    audioOnly: false,
    lowBandwidth: false,
    onSubmitted: () => undefined,
    token: TOKEN,
    env,
    ...overrides,
  };
}

function fakeVideo() {
  return {
    muted: false,
    defaultMuted: false,
    playsInline: false,
    autoplay: false,
    srcObject: null as unknown,
    attrs: {} as Record<string, string>,
    setAttribute(name: string, value: string) {
      this.attrs[name] = value;
    },
    play: vi.fn(async () => undefined),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  service.viStartAnswer.mockReset();
  service.viStartAnswer.mockResolvedValue(multipartStart(1, 'a1'));
});
afterEach(() => {
  vi.useRealTimers();
});

describe('VI-HOOK: useRecorder', () => {
  it('VI-HOOK-1: on mount it opens the devices; on unmount every track is stopped and the AudioContext closed', async () => {
    const b = fakeBrowser();
    const hook = renderHook(useRecorder, options(b.env));
    await vi.advanceTimersByTimeAsync(0);
    expect(hook.result.state.status).toBe('ready');
    expect(b.streams).toHaveLength(1);
    expect(b.streams[0].allStopped()).toBe(false); // positive control
    hook.unmount();
    expect(b.streams[0].allStopped()).toBe(true);
    expect(b.contexts[0].closeCalls).toBe(1);
  });

  it('VI-HOOK-2: unmount mid-recording stops the recorder and the camera; the hook, not the UI, called viStartAnswer with the token', async () => {
    const b = fakeBrowser();
    const hook = renderHook(useRecorder, options(b.env));
    await vi.advanceTimersByTimeAsync(0);
    hook.result.start();
    await vi.advanceTimersByTimeAsync(1000);
    b.recorders[0].emit(1000);
    expect(hook.result.state.status).toBe('recording');
    expect(service.viStartAnswer).toHaveBeenCalledTimes(1);
    expect(service.viStartAnswer.mock.calls[0][0]).toBe(TOKEN);
    expect(service.viStartAnswer.mock.calls[0][1]).toMatchObject({ questionId: 'q1', multipart: true });
    hook.unmount();
    expect(b.recorders[0].stopCalls).toBe(1);
    expect(b.streams[0].allStopped()).toBe(true);
    expect(b.contexts[0].closeCalls).toBe(1);
    const e = new Event('beforeunload', { cancelable: true });
    b.window.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
  });

  it('VI-HOOK-3: unmount while the permission prompt is open: the late stream is stopped when it arrives', async () => {
    const b = fakeBrowser();
    let resolveGum: (s: MediaStream) => void = () => undefined;
    b.getUserMedia.mockImplementationOnce(
      () =>
        new Promise<MediaStream>((resolve) => {
          resolveGum = resolve;
        })
    );
    const hook = renderHook(useRecorder, options(b.env));
    expect(hook.result.state.status).toBe('requesting-permission');
    hook.unmount();
    const late = new FakeStream(true);
    resolveGum(late as unknown as MediaStream);
    await vi.advanceTimersByTimeAsync(0);
    expect(late.allStopped()).toBe(true);
  });

  it('VI-HOOK-4: the preview gets playsInline, muted and autoplay (iOS), and is detached on unmount', async () => {
    const b = fakeBrowser();
    const hook = renderHook(useRecorder, options(b.env));
    const video = fakeVideo();
    hook.result.previewRef(video as unknown as HTMLVideoElement);
    await vi.advanceTimersByTimeAsync(0);
    expect(video.playsInline).toBe(true);
    expect(video.muted).toBe(true);
    expect(video.autoplay).toBe(true);
    expect(video.attrs).toMatchObject({ playsinline: '', muted: '', autoplay: '' });
    expect(video.srcObject).toBe(b.streams[0]);
    expect(video.play).toHaveBeenCalled();
    hook.unmount();
    expect(video.srcObject).toBeNull();
  });

  it('VI-HOOK-5: practice never calls the token endpoints', async () => {
    const b = fakeBrowser();
    const onSubmitted = vi.fn();
    const hook = renderHook(useRecorder, options(b.env, { practice: true, token: undefined, onSubmitted }));
    await vi.advanceTimersByTimeAsync(0);
    hook.result.start();
    await vi.advanceTimersByTimeAsync(1000);
    b.recorders[0].emit(500);
    hook.result.stopEarly();
    await vi.advanceTimersByTimeAsync(10);
    expect(hook.result.state.status).toBe('review');
    hook.result.keep();
    expect(hook.result.state.status).toBe('submitted');
    expect(onSubmitted).toHaveBeenCalledWith({ durationSec: 1, attempt: 0, allAnswered: null });
    expect(service.viStartAnswer).not.toHaveBeenCalled();
    expect(service.viFinalizeAnswer).not.toHaveBeenCalled();
    hook.unmount();
  });
});

describe('VI-N1: the hook treats a token with progress as an established session', () => {
  it('VI-N1-5: with progress from viSession, a 401 from viStartAnswer is link_replaced; without, it maps as before', async () => {
    // Positive control first: no progress, no session established.
    service.viStartAnswer.mockReset();
    service.viStartAnswer.mockRejectedValue(viError401());
    const b0 = fakeBrowser();
    const h0 = renderHook(useRecorder, options(b0.env));
    await vi.advanceTimersByTimeAsync(0);
    h0.result.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(h0.result.error?.code).toBe('expired');
    h0.unmount();

    const b = fakeBrowser();
    const h = renderHook(useRecorder, options(b.env, { progress: { attemptsUsed: 0, pendingAttempt: null } }));
    await vi.advanceTimersByTimeAsync(0);
    h.result.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.result.error?.code).toBe('link_replaced');
    expect(h.result.error?.message).toBe('This link was replaced. Check your email for the new one');
    h.unmount();
  });
});

function viError401(): Error {
  const err = new Error('Video interview request failed (401 unauthorized)');
  err.name = 'ViApiError';
  Object.assign(err, { status: 401, code: 'unauthorized' });
  return err;
}
