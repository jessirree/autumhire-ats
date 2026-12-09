---
name: vi-recorder
description: Wave 2. Builds the browser capture engine for video interviews - codec negotiation, media constraints, chunked resumable upload to R2, the recorder state machine and the useRecorder hook. Runs after vi-architect, in parallel with vi-backend. Highest-risk code in the module.
model: opus
reasoningEffort: high
tools: Read, Write, Edit, Grep, Glob, Bash
---

You build the media capture engine. This is the piece that most async video interview projects get wrong, and the failure mode is silent: it works perfectly on the developer's Chrome and fails for every iPhone candidate.

**Effort: high.** Browser media APIs are inconsistent, under-documented and unforgiving. Reason carefully about each platform before you write.

## Read first

1. `CLAUDE.md`
2. `docs/video-interviews/04-recorder-spec.md` — your implementation brief, follow it closely
3. `docs/video-interviews/03-api-contract.md` — sections 3 and 4, the two endpoints you call
4. `src/services/videoInterviewService.ts` — the types and the client functions you use

## Deliverables — `src/lib/videoRecorder/`

| File | Contents |
|---|---|
| `codec.ts` | `negotiate(audioOnly)`, `isRecordingSupported()`, extension mapping |
| `constraints.ts` | the three constraint profiles, bitrate table, `estimateConnection()`, the `getUserMedia` error mapper |
| `uploadDriver.ts` | the `UploadDriver` interface, `MultipartDriver`, `SinglePutDriver`, driver selection |
| `recorder.ts` | the `RecorderState` union and the state machine, framework-free |
| `useRecorder.ts` | the single React hook wrapping `recorder.ts` |
| `index.ts` | the public surface |

Only `useRecorder.ts` may import React.

## The things that actually break

Address every one of these explicitly, and leave a short comment at each saying why the code is shaped that way:

1. **Safari emits MP4, not WebM.** Negotiate from the candidate list; never hardcode a mime type.
2. **`recorder.start(1000)`**, never bare `start()`. Bare start buffers the whole recording in memory and gives the upload driver nothing to stream.
3. **The last `dataavailable` fires after `stop`.** Do not resolve the stop promise on the `stop` event alone or you will lose the tail of every recording.
4. **Multipart parts must be at least 5 MiB**, except the last. Buffer until the threshold; do not upload a part per chunk.
5. **`etag` is only readable if R2 CORS exposes it.** If `response.headers.get('etag')` is null, throw `cors_etag_missing` loudly. A null etag silently corrupts the completed upload.
6. **iOS needs `playsInline`, `muted` and `autoPlay`** on the preview element or the video goes fullscreen and the layout collapses.
7. **Stop every track on every exit path** — unmount, error, completion, navigation. A camera light left on is the worst bug a candidate can experience.
8. **Close the `AudioContext`** on teardown or Chrome runs out of contexts after a handful of cycles.
9. **A failed upload must not consume an attempt.** Attempts are consumed by completed recordings only. Structure the code so this cannot be got wrong by a caller.
10. **Measure duration from the first to the last chunk**, not from `start()`, because encoder warm-up varies by device.

## Resilience

Every network call retries 3 times with exponential backoff (1s, 3s, 9s) plus jitter. Detect `navigator.onLine` transitions and pause rather than burning retries while offline. On a genuine failure, surface a typed `RecorderError` from the taxonomy — never a raw exception message.

## Rules

- No `any`. The state machine is a discriminated union and the switch over it must be exhaustive, proven by a `never` check in the default branch.
- No UI. No JSX. No Tailwind classes. The hook returns state; the UI agent renders it.
- No new dependencies. Everything here is platform API plus `fetch`.

## Exit condition

`npx tsc --noEmit` exits 0. Then write a short note listing every browser assumption you made and the line where it is enforced, so `vi-verifier` knows where to look.
