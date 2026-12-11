// Video interviews Wave 2 (VI2.2): codec negotiation and the getUserMedia
// error map, src/lib/videoRecorder/codec.ts and constraints.ts.
// 04-recorder-spec.md §1 and §2. No real browser: each environment is a fake.
import { describe, expect, it, vi } from 'vitest';
import { extensionForMime, isRecordingSupported, negotiate, type CodecEnv } from '../src/lib/videoRecorder/codec';
import {
  BARE_AUDIO,
  BARE_AV,
  AUDIO_ONLY,
  LOW_BANDWIDTH,
  STANDARD,
  acquireStream,
  estimateConnection,
  mapGetUserMediaError,
} from '../src/lib/videoRecorder/constraints';

const gum = () => Promise.resolve();

/** Chrome / Edge / Android Chrome: WebM (VP9, VP8, Opus), no MP4. */
const chromeLike: CodecEnv = {
  MediaRecorder: { isTypeSupported: (t) => t.startsWith('video/webm') || t.startsWith('audio/webm') },
  getUserMedia: gum,
};
/** Firefox: WebM but no VP9 in older builds. */
const firefoxLike: CodecEnv = {
  MediaRecorder: { isTypeSupported: (t) => (t.startsWith('video/webm') && !t.includes('vp9')) || t.startsWith('audio/webm') },
  getUserMedia: gum,
};
/** Safari desktop and iOS: MP4 only, every WebM type rejected. */
const safariLike: CodecEnv = {
  MediaRecorder: { isTypeSupported: (t) => t.startsWith('video/mp4') || t === 'audio/mp4' },
  getUserMedia: gum,
};

describe('VI-CODEC: negotiate() picks from the candidate list, never a hardcoded type', () => {
  it('VI-CODEC-1: picks WebM VP9/Opus on a Chrome-like browser', () => {
    expect(negotiate(false, chromeLike)).toEqual({ mimeType: 'video/webm;codecs=vp9,opus', ext: 'webm' });
  });

  it('VI-CODEC-2: falls to VP8 when VP9 is refused (Firefox-like)', () => {
    expect(negotiate(false, firefoxLike)).toEqual({ mimeType: 'video/webm;codecs=vp8,opus', ext: 'webm' });
  });

  it('VI-CODEC-3: picks MP4 H.264/AAC on a Safari-like browser that rejects WebM', () => {
    expect(negotiate(false, safariLike)).toEqual({ mimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', ext: 'mp4' });
  });

  it('VI-CODEC-4: a Safari build that accepts only bare video/mp4 still records', () => {
    const env: CodecEnv = { MediaRecorder: { isTypeSupported: (t) => t === 'video/mp4' || t === 'audio/mp4' }, getUserMedia: gum };
    expect(negotiate(false, env)).toEqual({ mimeType: 'video/mp4', ext: 'mp4' });
  });

  it('VI-CODEC-5: returns null when MediaRecorder is missing (in-app browser)', () => {
    // Positive control first: the same env with MediaRecorder present negotiates.
    expect(negotiate(false, chromeLike)).not.toBeNull();
    const noRecorder: CodecEnv = { MediaRecorder: undefined, getUserMedia: gum };
    expect(isRecordingSupported(noRecorder)).toBe(false);
    expect(negotiate(false, noRecorder)).toBeNull();
    expect(negotiate(true, noRecorder)).toBeNull();
  });

  it('VI-CODEC-6: returns null when getUserMedia is missing (insecure context, WebView)', () => {
    expect(isRecordingSupported(chromeLike)).toBe(true);
    const noGum: CodecEnv = { MediaRecorder: chromeLike.MediaRecorder, getUserMedia: undefined };
    expect(isRecordingSupported(noGum)).toBe(false);
    expect(negotiate(false, noGum)).toBeNull();
  });

  it('VI-CODEC-7: audio-only falls back: Opus WebM on Chrome, audio/mp4 (m4a) on Safari', () => {
    expect(negotiate(true, chromeLike)).toEqual({ mimeType: 'audio/webm;codecs=opus', ext: 'webm' });
    expect(negotiate(true, safariLike)).toEqual({ mimeType: 'audio/mp4', ext: 'm4a' });
    const plainWebmAudio: CodecEnv = { MediaRecorder: { isTypeSupported: (t) => t === 'audio/webm' }, getUserMedia: gum };
    expect(negotiate(true, plainWebmAudio)).toEqual({ mimeType: 'audio/webm', ext: 'webm' });
  });

  it('VI-CODEC-8: video refused but audio accepted gives null for video and a type for audio (the "try audio only" case)', () => {
    const audioOnlyDevice: CodecEnv = { MediaRecorder: { isTypeSupported: (t) => t.startsWith('audio/') }, getUserMedia: gum };
    expect(negotiate(true, audioOnlyDevice)).not.toBeNull();
    expect(negotiate(false, audioOnlyDevice)).toBeNull();
  });

  it('VI-CODEC-9: isTypeSupported that throws is treated as "not this one"', () => {
    const throwing: CodecEnv = {
      MediaRecorder: {
        isTypeSupported: (t) => {
          if (t.includes('codecs')) throw new Error('boom');
          return t === 'video/webm';
        },
      },
      getUserMedia: gum,
    };
    expect(negotiate(false, throwing)).toEqual({ mimeType: 'video/webm', ext: 'webm' });
  });

  it('VI-CODEC-10: extension map', () => {
    expect(extensionForMime('video/webm;codecs=vp9,opus')).toBe('webm');
    expect(extensionForMime('video/mp4;codecs=avc1.42E01E,mp4a.40.2')).toBe('mp4');
    expect(extensionForMime('audio/webm;codecs=opus')).toBe('webm');
    expect(extensionForMime('audio/mp4')).toBe('m4a');
    expect(extensionForMime('video/x-matroska')).toBeNull();
  });
});

function domError(name: string): Error {
  const e = new Error(name);
  e.name = name;
  return e;
}

describe('VI-GUM: getUserMedia errors map to the taxonomy', () => {
  it('VI-GUM-1: NotAllowedError -> permission_denied', () => {
    expect(mapGetUserMediaError(new DOMException('blocked', 'NotAllowedError'), false).code).toBe('permission_denied');
    expect(mapGetUserMediaError(domError('PermissionDeniedError'), false).code).toBe('permission_denied');
  });

  it('VI-GUM-2: NotFoundError -> no_camera, offering audio only when it negotiates', () => {
    const e = mapGetUserMediaError(new DOMException('none', 'NotFoundError'), false, true);
    expect(e.code).toBe('no_camera');
    expect(e.recovery).toBe('audio-only');
    expect(e.canUseAudioOnly).toBe(true);
  });

  it('VI-GUM-3: NotReadableError -> device_busy', () => {
    const e = mapGetUserMediaError(new DOMException('busy', 'NotReadableError'), false);
    expect(e.code).toBe('device_busy');
    expect(e.recovery).toBe('retry-devices');
  });

  it('VI-GUM-4: the candidate never sees raw exception text', () => {
    const raw = 'Could not start video source (0x80070005) at line 12';
    const e = mapGetUserMediaError(new DOMException(raw, 'NotReadableError'), false);
    expect(e.message).not.toContain(raw);
    expect(e.action).not.toContain(raw);
    expect(e.reason).toBe('NotReadableError');
  });

  it('VI-GUM-5: OverconstrainedError retries low bandwidth, then bare { video: true, audio: true }', async () => {
    const stream = { id: 'ok' } as unknown as MediaStream;
    const getUserMedia = vi
      .fn<(c: MediaStreamConstraints) => Promise<MediaStream>>()
      .mockRejectedValueOnce(domError('OverconstrainedError'))
      .mockRejectedValueOnce(domError('OverconstrainedError'))
      .mockResolvedValueOnce(stream);
    await expect(acquireStream('standard', getUserMedia)).resolves.toBe(stream);
    expect(getUserMedia.mock.calls.map((c) => c[0])).toEqual([STANDARD, LOW_BANDWIDTH, BARE_AV]);
  });

  it('VI-GUM-6: the ladder stops at the first success', async () => {
    const stream = { id: 'ok' } as unknown as MediaStream;
    const getUserMedia = vi
      .fn<(c: MediaStreamConstraints) => Promise<MediaStream>>()
      .mockRejectedValueOnce(domError('OverconstrainedError'))
      .mockResolvedValueOnce(stream);
    await acquireStream('standard', getUserMedia);
    expect(getUserMedia.mock.calls.map((c) => c[0])).toEqual([STANDARD, LOW_BANDWIDTH]);
  });

  it('VI-GUM-7: audio-only steps down to bare audio, never asks for video', async () => {
    const stream = { id: 'ok' } as unknown as MediaStream;
    const getUserMedia = vi
      .fn<(c: MediaStreamConstraints) => Promise<MediaStream>>()
      .mockRejectedValueOnce(domError('OverconstrainedError'))
      .mockResolvedValueOnce(stream);
    await acquireStream('audio-only', getUserMedia);
    expect(getUserMedia.mock.calls.map((c) => c[0])).toEqual([AUDIO_ONLY, BARE_AUDIO]);
  });

  it('VI-GUM-8: a non-constraint error is not retried down the ladder', async () => {
    const getUserMedia = vi.fn<(c: MediaStreamConstraints) => Promise<MediaStream>>().mockRejectedValue(domError('NotAllowedError'));
    await expect(acquireStream('standard', getUserMedia)).rejects.toMatchObject({ name: 'NotAllowedError' });
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  it('VI-GUM-9: every rung overconstrained ends as device_busy, not a raw error', async () => {
    const getUserMedia = vi.fn<(c: MediaStreamConstraints) => Promise<MediaStream>>().mockRejectedValue(domError('OverconstrainedError'));
    const err = await acquireStream('standard', getUserMedia).catch((e: unknown) => e);
    expect(getUserMedia).toHaveBeenCalledTimes(3);
    expect(mapGetUserMediaError(err, false).code).toBe('device_busy');
  });
});

describe('VI-NET: connection estimate', () => {
  it('VI-NET-1: navigator.connection under 1.5 Mbps defaults to low bandwidth', async () => {
    const est = await estimateConnection({ nav: { connection: { downlink: 0.9, effectiveType: '3g' } } });
    expect(est).toMatchObject({ downlinkMbps: 0.9, lowBandwidth: true, source: 'network-information' });
  });

  it('VI-NET-2: no Network Information API (Safari) and a probe that cannot run defaults to standard', async () => {
    const failing = vi.fn(async () => {
      throw new TypeError('offline');
    }) as unknown as typeof fetch;
    const est = await estimateConnection({ nav: {}, fetchImpl: failing });
    expect(failing).toHaveBeenCalledTimes(1);
    expect(est).toMatchObject({ lowBandwidth: false, source: 'none' });
  });

  it('VI-NET-3: Safari falls back to a timed fetch of a known asset', async () => {
    let t = 0;
    const now = () => t;
    const body = new Uint8Array(40 * 1024);
    const fetchImpl = vi.fn(async () => {
      t = 100; // headers after 100 ms
      return {
        ok: true,
        arrayBuffer: async () => {
          t = 100 + 1000; // 40 KB body in 1 s: ~0.33 Mbps
          return body.buffer;
        },
      } as unknown as Response;
    }) as unknown as typeof fetch;
    const est = await estimateConnection({ nav: {}, fetchImpl, now });
    expect(est.source).toBe('probe');
    expect(est.lowBandwidth).toBe(true);
    expect(est.downlinkMbps).toBeCloseTo((40 * 1024 * 8) / 1e6, 2);
  });
});
