# Video Interviews — Recorder Spec

Owner: `vi-recorder`. Lives in `src/lib/videoRecorder/`. Zero React imports except `useRecorder.ts`.

This is the highest-risk code in the module. Most async video interview builds fail here, on Safari.

## 1. Codec negotiation (`codec.ts`)

`MediaRecorder` support is not uniform. Chrome and Firefox give WebM. Safari, desktop and iOS, gives MP4 with H.264/AAC and will **reject** any `video/webm` mime type. Never hardcode.

```ts
const VIDEO_CANDIDATES = [
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4',
];

const AUDIO_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
];
```

Pick the first for which `MediaRecorder.isTypeSupported(t)` is true. If none match, the device cannot record — surface a clear unsupported-browser screen naming Chrome, Safari 14.3+, Firefox and Edge, with a "try audio only" button if audio negotiation succeeded.

Extension map: `video/webm*` → `webm`, `video/mp4*` → `mp4`, `audio/webm*` → `webm`, `audio/mp4*` → `m4a`.

Export:
```ts
export function negotiate(audioOnly: boolean): { mimeType: string; ext: string } | null;
export function isRecordingSupported(): boolean;
```

Guard the whole module: `typeof MediaRecorder !== 'undefined' && navigator.mediaDevices?.getUserMedia`. Some in-app browsers (older Instagram, some Android WebViews) expose neither. Detect and tell the candidate to open the link in a real browser — do not let them fail halfway through question 3.

## 2. Constraints (`constraints.ts`)

```ts
const STANDARD = {
  video: { width: { ideal: 1280 }, height: { ideal: 720 },
           frameRate: { ideal: 24, max: 30 }, facingMode: 'user' },
  audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
};

const LOW_BANDWIDTH = {
  video: { width: { ideal: 640 }, height: { ideal: 360 },
           frameRate: { ideal: 20, max: 24 }, facingMode: 'user' },
  audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
};

const AUDIO_ONLY = {
  video: false,
  audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
};
```

Bitrates passed to `MediaRecorder`:

| Mode | video | audio | ~size / 2 min |
|---|---|---|---|
| standard | 1_500_000 | 96_000 | ~24 MB |
| low bandwidth | 600_000 | 64_000 | ~10 MB |
| audio only | n/a | 64_000 | ~1 MB |

Always request permissions with a **specific** error map. `NotAllowedError` means the candidate blocked it and needs browser-level instructions per platform. `NotFoundError` means no camera, offer audio only. `NotReadableError` means another app holds the camera, tell them to close Zoom or Teams. `OverconstrainedError` means retry with `LOW_BANDWIDTH`, then with bare `{video: true, audio: true}`.

Connection estimate: read `navigator.connection?.downlink` (Mbps) when present. Under 1.5, default to low bandwidth and say so. This API is absent on Safari, so also run a small timed fetch of a known-size asset as a fallback, and default to standard when both are unavailable.

## 3. Upload driver (`uploadDriver.ts`)

Interface:

```ts
export interface UploadDriver {
  /** Called for every MediaRecorder chunk, in order. */
  push(chunk: Blob): Promise<void>;
  /** Called after the recorder stops. Resolves when every byte is in R2. */
  finish(): Promise<{ sizeBytes: number; parts?: { partNumber: number; etag: string }[] }>;
  abort(): Promise<void>;
  /** 0..1, for the progress bar. */
  readonly progress: number;
}
```

Two implementations.

### `MultipartDriver` (default)

S3 multipart, which R2 implements. **Minimum part size is 5 MiB for every part except the last.** At 1.5 Mbps that is roughly 28 seconds of video, so a 2-minute answer becomes about 5 parts.

Algorithm:
1. Buffer incoming chunks in an array with a running byte count.
2. When the buffer reaches 5 MiB (5 * 1024 * 1024), concatenate into one Blob, `PUT` it to the next presigned part URL, read the `etag` response header, record `{ partNumber, etag }`, clear the buffer. Upload parts **concurrently, max 2 in flight**, but keep part numbers strictly sequential.
3. On `finish()`, flush whatever is left as the final part (any size), wait for all in-flight parts, return the parts array.
4. Each part gets 3 retries with exponential backoff (1s, 3s, 9s) and jitter. A part that still fails after 3 tries fails the whole upload.
5. If `partUrls` runs out (recording longer than expected), abort to `SinglePutDriver` is not possible mid-stream — instead the server issues 12 part URLs, enough for ~60 MB, which covers the 300-second maximum with headroom. If it still runs out, `finish()` rejects with `parts_exhausted` and the UI offers a re-record in low-bandwidth mode.

**The `etag` header is only readable if the R2 bucket CORS config lists `etag` in `ExposeHeaders`.** If `response.headers.get('etag')` is null, the CORS config is wrong — throw a distinct `cors_etag_missing` error rather than a silent corrupt upload.

### `SinglePutDriver` (fallback)

Buffers everything, uploads one `PUT` on `finish()`. Used when `viStartAnswer` was called with `multipart: false`, or when multipart init failed. Simpler and fine for short answers; loses everything on a mid-upload disconnect, so it is the fallback, not the default.

Selection logic: request multipart when `maxSeconds >= 60` and the connection estimate is not "slow-2g" or "2g". Otherwise single PUT.

## 4. Recorder state machine (`recorder.ts`)

```ts
type RecorderState =
  | 'idle'
  | 'requesting-permission'
  | 'ready'          // stream live, previewing
  | 'countdown'      // think timer running
  | 'recording'
  | 'stopping'       // recorder.stop() called, waiting for final dataavailable
  | 'uploading'
  | 'review'         // retake available, candidate deciding
  | 'submitted'
  | 'error';
```

Model this as an exhaustive discriminated union and switch on it with no `default` branch that silently swallows — TypeScript should error if a state is unhandled.

Critical implementation details:

1. **`recorder.start(1000)`**. A 1-second timeslice keeps memory low and feeds the driver steadily. Do not call `start()` with no argument; that buffers the entire recording in memory and gives you nothing to stream.
2. **Do not resolve `stop()` on the `stop` event alone.** The final `dataavailable` can fire after `stop`. Wait for both: collect the last chunk, then resolve.
3. **Hard cap enforcement** with `setTimeout(maxSeconds * 1000)`, cleared on manual stop. Also run a `requestAnimationFrame` loop for the visible countdown so it stays smooth and does not drift.
4. **Blur counter**: `window.addEventListener('blur')` incremented only while state is `recording`. Also listen to `visibilitychange`. Remove both listeners on teardown.
5. **`beforeunload` guard** while state is `recording`, `uploading` or `stopping`, with a plain-language message.
6. **Always stop every track** (`stream.getTracks().forEach(t => t.stop())`) on unmount, on error, and on completion. Leaving the camera light on is the single most alarming bug a candidate can see.
7. **iOS Safari quirk**: the video preview element must have `playsInline`, `muted` and `autoPlay` set, or iOS takes the video fullscreen and the layout breaks. Set all three.
8. **Audio level meter**: `AudioContext` + `AnalyserNode` on the stream, `getByteFrequencyData` in an rAF loop. Close the `AudioContext` on teardown or Chrome leaks them and eventually refuses new ones.
9. **Duration** is measured from the first `dataavailable` to the last, not from `start()`, because permission and encoder warm-up add a variable lead.

## 5. Hook (`useRecorder.ts`)

```ts
export function useRecorder(opts: {
  question: SessionQuestion;
  audioOnly: boolean;
  lowBandwidth: boolean;
  onSubmitted: (result: { durationSec: number; attempt: number }) => void;
}): {
  state: RecorderState;
  previewRef: React.RefObject<HTMLVideoElement>;
  secondsLeft: number;
  uploadProgress: number;
  audioLevel: number;        // 0..1
  error: RecorderError | null;
  start(): void;             // begins think countdown then recording
  stopEarly(): void;
  keep(): void;              // from 'review' -> finalize
  retake(): void;            // from 'review' -> back to 'ready'
  attemptsLeft: number;
};
```

The hook owns the API calls to `viStartAnswer` and `viFinalizeAnswer`. The UI never calls them directly.

## 6. Error taxonomy

Every error surfaced to a candidate must have a cause and a next action. No raw exception text.

| code | candidate-facing meaning | action offered |
|---|---|---|
| `unsupported_browser` | this browser cannot record | list of supported browsers |
| `permission_denied` | camera or mic blocked | platform-specific unblock steps |
| `no_camera` | no camera found | switch to audio only |
| `device_busy` | camera in use by another app | close other apps, retry |
| `attempts_exhausted` | no retakes left | continue to next question |
| `upload_failed` | upload could not complete | retry upload (does not consume an attempt) |
| `cors_etag_missing` | configuration problem | contact support, retry in single-upload mode |
| `expired` | deadline passed | contact the recruiter |
| `network_lost` | connection dropped | auto-retry with backoff, then manual retry |

A failed **upload** must never consume an attempt. Only a completed recording does.

## 7. Manual test matrix

`vi-verifier` runs this. It cannot be automated here.

| Browser | Expected mime | Must verify |
|---|---|---|
| Chrome desktop | `video/webm;codecs=vp9,opus` | multipart, retake, blur count |
| Firefox desktop | `video/webm;codecs=vp8,opus` or vp9 | multipart, etag readable |
| Safari desktop 17+ | `video/mp4;codecs=avc1...` | mp4 path, playback in reviewer |
| iOS Safari | `video/mp4` | `playsInline`, portrait layout, camera light off after |
| Android Chrome | `video/webm;codecs=vp9,opus` | low-bandwidth auto-select, backgrounding mid-record |
| Any, throttled to Slow 3G | either | low-bandwidth mode, upload retry, no data loss |
| Any, audio-only | `audio/webm;codecs=opus` or `audio/mp4` | reviewer shows audio player |
