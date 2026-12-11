// Video interviews (Wave 3): the candidate's camera and microphone choice.
//
// The recorder has no deviceId option and is not edited for this. Instead the
// getUserMedia in the RecorderEnv is wrapped: every constraint set the
// recorder tries gets the chosen device added. Pure, so it is unit tested.
import type { RecorderEnv } from '../../../lib/videoRecorder';

export interface DevicePrefs {
  cameraId: string | null;
  micId: string | null;
}

function withDeviceId(track: boolean | MediaTrackConstraints | undefined, deviceId: string): boolean | MediaTrackConstraints | undefined {
  // `false` stays false (audio-only has no video), `undefined` stays unset.
  if (track === false || track === undefined) return track;
  const base: MediaTrackConstraints = track === true ? {} : track;
  return { ...base, deviceId: { exact: deviceId } };
}

export function applyDevicePrefs(constraints: MediaStreamConstraints, prefs: DevicePrefs): MediaStreamConstraints {
  const next: MediaStreamConstraints = { ...constraints };
  if (prefs.cameraId) {
    const video = withDeviceId(constraints.video, prefs.cameraId);
    if (typeof video === 'object') {
      // A chosen camera makes facingMode meaningless, and it can conflict.
      const { facingMode: _facingMode, ...rest } = video;
      void _facingMode;
      next.video = rest;
    } else {
      next.video = video;
    }
  }
  if (prefs.micId) next.audio = withDeviceId(constraints.audio, prefs.micId);
  return next;
}

/** The same env, with getUserMedia asking for the chosen devices. No choice: the env itself. */
export function withDevicePrefs(env: RecorderEnv, prefs: DevicePrefs): RecorderEnv {
  const original = env.getUserMedia;
  if (!original || (!prefs.cameraId && !prefs.micId)) return env;
  return { ...env, getUserMedia: (constraints) => original(applyDevicePrefs(constraints, prefs)) };
}
