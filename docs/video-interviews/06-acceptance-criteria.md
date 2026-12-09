# Video Interviews — Acceptance Criteria

`vi-verifier` works through this. Findings are ranked P0 (ship blocker), P1 (must fix this session), P2 (log for later).

## A. Build and types

- [ ] `npx tsc --noEmit` exits 0
- [ ] `pnpm build` exits 0 with no new warnings
- [ ] No `any` in any file created this session
- [ ] No `@ts-ignore` or `@ts-expect-error` added
- [ ] All shared types imported from `src/services/videoInterviewService.ts`, never redeclared
- [ ] The `RecorderState` switch is exhaustive and TypeScript proves it

## B. Security — every one of these is P0

- [ ] Raw invite tokens appear nowhere in Firestore. Grep the codebase for any write of a raw token.
- [ ] `VideoInterviews` has `allow write: if false` in `firestore.rules`
- [ ] `viSession` strips `rubric` from every question before responding
- [ ] All three token endpoints read the token from the `Authorization` header, never from a query string
- [ ] A token for interview A cannot read, upload to, or finalize interview B. Verified by tampering with `questionId` and `objectKey`.
- [ ] `attemptsAllowed` is enforced in `viStartAnswer`, server-side. Verified by calling it directly more times than allowed.
- [ ] `expiresAt` is enforced server-side, not only in the UI
- [ ] `viPlaybackUrl` rejects a non-staff caller
- [ ] `createVideoInterviewInvites` rejects a non-staff caller
- [ ] Presigned PUT URLs bind `ContentType` so an arbitrary file type cannot be substituted
- [ ] `mimeType` is validated against the allowlist and anything else is rejected
- [ ] No R2 credentials reachable from the browser bundle. Grep `dist/` for `R2_SECRET` and the account id.
- [ ] CORS `Access-Control-Allow-Origin` is a specific origin, never `*`, on the bearer-token endpoints
- [ ] Signed GET URLs expire in 900 seconds or less
- [ ] Rate limit on `viStartAnswer` is present and actually triggers

## C. Recorder — P0 unless noted

- [ ] Codec negotiation is used; no hardcoded mime type anywhere
- [ ] Recording works in Chrome desktop, Firefox desktop, Safari desktop, iOS Safari, Android Chrome
- [ ] iOS Safari: preview does not go fullscreen (`playsInline` + `muted` + `autoPlay` all present)
- [ ] Camera indicator light turns off after the flow completes and after navigating away mid-flow
- [ ] `recorder.start(1000)` timeslice is used, not `start()`
- [ ] The final `dataavailable` chunk is captured before stop resolves
- [ ] Hard cap auto-stops the recording within 1 second of `maxSeconds`
- [ ] A failed upload does **not** consume an attempt (P0)
- [ ] Throttled to Slow 3G: a 2-minute answer still completes, with retries visible
- [ ] Killing the network mid-upload and restoring it recovers without losing the answer
- [ ] `beforeunload` guard fires while recording or uploading
- [ ] `AudioContext` is closed on teardown (check for the Chrome "max contexts" warning after 10 cycles)
- [ ] Audio-only path produces a playable file that the reviewer can hear
- [ ] Multipart: every part except the last is at least 5 MiB, and `etag` is readable (P0 — silent corruption otherwise)

## D. Candidate flow

- [ ] `/vi/:token` renders with **no** Firebase user signed in
- [ ] Device check blocks progress until the test recording is confirmed
- [ ] Permission denial shows platform-correct instructions, not a raw error
- [ ] A question's text is not rendered before its think timer starts
- [ ] Retake count shown matches what the server enforces
- [ ] Submitting the last answer moves status to `submitted` and shows the completion screen
- [ ] Re-opening a submitted link shows the completion screen, not a dead end
- [ ] An expired link shows a clear message
- [ ] Usable one-handed at 360px width with no horizontal scroll
- [ ] All interactive elements reachable by keyboard with a visible focus ring
- [ ] `prefers-reduced-motion` removes the pulsing indicators

## E. Staff flow

- [ ] Kit builder saves, duplicates and archives; reordering persists
- [ ] Editing a kit does not change an already-sent invite (verify `kitSnapshot`)
- [ ] Bulk invite reports created and skipped separately with reasons
- [ ] Tracker filters and the countdown are correct
- [ ] Review player: playback speed control works and persists across questions
- [ ] Keyboard shortcuts work and are discoverable
- [ ] Blind mode hides name, photo, age, gender and nationality everywhere on the page
- [ ] Another panelist's scores are invisible until this reviewer submits
- [ ] Submitting a scorecard writes to `VideoInterviews.scores` and creates or updates the linked `Interviews` document
- [ ] `printInterviewReport.ts` output includes the video interview scores
- [ ] Compare grid plays one at a time and the sequence control works
- [ ] `logAudit` fires on: kit create/update/delete, invite send, scorecard submit, playback URL issue

## F. Theme and consistency

- [ ] `grep -rnE '#[0-9a-fA-F]{3,8}\b' src/pages/candidate/videoInterview src/pages/recruiter/videoInterview src/lib/videoRecorder` returns nothing
- [ ] No new UI primitives; everything comes from `components/ui`
- [ ] Status badges extend `StatusBadge.tsx` rather than defining local colour maps
- [ ] Loading states use skeletons, not bare spinners, on tables and grids
- [ ] Every list has loading, empty and error states
- [ ] Toasts use `sonner`'s `toast`, matching existing call sites
- [ ] Font, spacing and border radius match neighbouring pages side by side

## G. Integration

- [ ] Routes registered in `App.tsx`; `/vi/:token` is outside both `ProtectedRoute` and `DashboardLayout`
- [ ] Sidebar entries added for the roles that should see them
- [ ] `InterviewMode` includes `'async-video'`
- [ ] Notifications fire on invite, on submission, and on reminder
- [ ] Application timeline shows the invite and the submission
- [ ] `.env.example` lists every new variable with a comment
- [ ] `README.md` documents the R2 bucket setup, the CORS JSON, and the Functions secrets
- [ ] `firestore.indexes.json` has all four new indexes
- [ ] No console errors or warnings on first paint of any new route

## H. Data integrity

- [ ] Server timestamps, never client clocks, on `startedAt` and `submittedAt`
- [ ] A duration that exceeds `maxSeconds` by more than 5 seconds is rejected
- [ ] A kept retake replaces the previous answer for that question, exactly once
- [ ] The expiry sweeper flips stale invites and does not touch submitted ones
- [ ] Reminders send at most twice per invite

---

## Deferred — explicitly not this session

Log these, do not build them:

1. Transcription (Whisper via Workers AI) populating `VideoAnswer.transcript`, plus transcript search across a job's answers
2. Auto-generated highlight clips
3. Candidate-side retry of a whole interview after an expiry, at recruiter discretion
4. Per-organisation usage limits and plan enforcement
5. R2 lifecycle rules wired to `retentionDays` (document the rule, do not automate it yet)
6. Thumbnail poster frames generated server-side (use the `preload="metadata"` first frame for now)
7. Email template styling beyond the existing notification path
8. Live two-way interviews
