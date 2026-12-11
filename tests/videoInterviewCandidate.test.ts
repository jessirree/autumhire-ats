// Video interviews Wave 3: the pure helpers behind the candidate flow
// (src/pages/candidate/videoInterview). No React, no browser.
import { describe, expect, it } from 'vitest';
import { applyDevicePrefs, withDevicePrefs } from '../src/pages/candidate/videoInterview/devicePrefs';
import { detectPlatform } from '../src/pages/candidate/videoInterview/platform';
import { closesPhrase, formatClock, rangeLabel } from '../src/pages/candidate/videoInterview/copy';
import type { RecorderEnv } from '../src/lib/videoRecorder';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
const IPAD_DESKTOP_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

describe('VI-3: detectPlatform picks the unblock instructions', () => {
  it('VI-3: iPhone is ios', () => expect(detectPlatform(IPHONE, 5)).toBe('ios'));
  it('VI-3: iPadOS reporting a Mac user agent with touch points is ios', () => expect(detectPlatform(IPAD_DESKTOP_UA, 5)).toBe('ios'));
  it('VI-3: a real Mac (no touch points) is desktop', () => expect(detectPlatform(IPAD_DESKTOP_UA, 0)).toBe('desktop'));
  it('VI-3: Android is android', () => expect(detectPlatform(ANDROID, 5)).toBe('android'));
  it('VI-3: Windows is desktop', () => expect(detectPlatform(WINDOWS, 0)).toBe('desktop'));
});

describe('VI-3: device choice wraps getUserMedia', () => {
  const prefs = { cameraId: 'cam-1', micId: 'mic-1' };

  it('VI-3: adds deviceId exact to video and audio, keeping other constraints', () => {
    const out = applyDevicePrefs({ video: { width: { ideal: 1280 } }, audio: { echoCancellation: true } }, prefs);
    expect(out.video).toEqual({ width: { ideal: 1280 }, deviceId: { exact: 'cam-1' } });
    expect(out.audio).toEqual({ echoCancellation: true, deviceId: { exact: 'mic-1' } });
  });

  it('VI-3: drops facingMode when a camera is chosen', () => {
    const out = applyDevicePrefs({ video: { facingMode: 'user', width: { ideal: 640 } }, audio: true }, prefs);
    expect(out.video).toEqual({ width: { ideal: 640 }, deviceId: { exact: 'cam-1' } });
  });

  it('VI-3: keeps facingMode when only the microphone is chosen', () => {
    const out = applyDevicePrefs({ video: { facingMode: 'user' }, audio: true }, { cameraId: null, micId: 'mic-1' });
    expect(out.video).toEqual({ facingMode: 'user' });
    expect(out.audio).toEqual({ deviceId: { exact: 'mic-1' } });
  });

  it('VI-3: video false stays false (audio only)', () => {
    const out = applyDevicePrefs({ video: false, audio: true }, prefs);
    expect(out.video).toBe(false);
    expect(out.audio).toEqual({ deviceId: { exact: 'mic-1' } });
  });

  it('VI-3: video true becomes an exact deviceId constraint', () => {
    expect(applyDevicePrefs({ video: true, audio: true }, prefs).video).toEqual({ deviceId: { exact: 'cam-1' } });
  });

  it('VI-3: the env keeps its own object when nothing is chosen, and wraps getUserMedia when something is', async () => {
    const seen: MediaStreamConstraints[] = [];
    const env = {
      getUserMedia: (c: MediaStreamConstraints) => {
        seen.push(c);
        return Promise.resolve({} as MediaStream);
      },
    } as unknown as RecorderEnv;
    expect(withDevicePrefs(env, { cameraId: null, micId: null })).toBe(env);
    const wrapped = withDevicePrefs(env, prefs);
    expect(wrapped).not.toBe(env);
    await wrapped.getUserMedia?.({ video: { facingMode: 'user' }, audio: true });
    expect(seen[0]).toEqual({ video: { deviceId: { exact: 'cam-1' } }, audio: { deviceId: { exact: 'mic-1' } } });
  });
});

describe('VI-3: wording helpers', () => {
  it('VI-3: formatClock', () => {
    expect(formatClock(28)).toBe('0:28');
    expect(formatClock(125)).toBe('2:05');
    expect(formatClock(-3)).toBe('0:00');
  });

  it('VI-3: rangeLabel shows one number or a range', () => {
    expect(rangeLabel([30, 30])).toBe('30');
    expect(rangeLabel([30, 60, 45])).toBe('30–60');
  });

  it('VI-3: closesPhrase uses calendar days', () => {
    const now = new Date(2026, 11, 11, 10, 0, 0);
    expect(closesPhrase(new Date(2026, 11, 11, 23, 0, 0).toISOString(), now)).toBe('closes today');
    expect(closesPhrase(new Date(2026, 11, 12, 9, 0, 0).toISOString(), now)).toBe('closes tomorrow');
    expect(closesPhrase(new Date(2026, 11, 14, 9, 0, 0).toISOString(), now)).toBe('closes in 3 days');
    expect(closesPhrase(new Date(2026, 11, 11, 9, 0, 0).toISOString(), now)).toBe('has closed');
  });
});
