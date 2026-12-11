# Video interviews: Wave 6 verification (VI6.1), 2026-12-11

`vi-verifier` over every `(vi)` commit on `feat/change-requests-wave-a-d`
(56 commits, `4a6310d`..`bddef20`; HEAD `5f9882e` at the time). Pass 1 is
every line of `06-acceptance-criteria.md` A to H. Pass 2 attacked the
section B P0s by calling the Functions, Firestore and Auth emulators
directly, with real round trips to the dev R2 bucket (`autumhire-v1-dev`).
Report only: the fixes are VI6.2 (section 9 records them).

## 1. Summary

- **P0 0, P1 5, P2 12.**
- **Security: clean.** Every token, role, scope, ContentType, mime, CORS,
  expiry, rate-limit and bundle attack was refused on the emulator against
  the real dev bucket. No raw token was found in Firestore or in the
  emulator logs.
- **Not shippable as found:** four acceptance lines failed (D10, E3, E4,
  E11), each a small UI fix (VER-2 to VER-5).
- **VER-1 needs a product decision:** a question with one take can be
  re-recorded without limit, and reviewers cannot see it. Proven on the
  emulator. Fixing it changes the contract (03 AC-14), so it is not fixed
  in VI6.2; see "Decisions for Maina". **Closed 2026-12-11** (prompt 17,
  section 10): Maina chose (b).
- **Outstanding:** the NEEDS-DEVICE list (section 5), and nothing is
  deployed (`10-deploy-runbook.md`).

## 2. Findings

| id | rank | file:line | what is wrong | concrete failure scenario | owning area | needs |
|---|---|---|---|---|---|---|
| VER-1 | P1 | `functions/videoInterviewsLogic.js:245-259` (`reissuedAttempt`), `functions/videoInterviews.js:379-394`, `src/lib/videoRecorder/recorder.ts:552`, `:1674` | A reissue of an attempt that has no bytes in R2 is free and unlimited. `uploadRetries` goes up only when data was received, and the original `startedAt` is kept. The client offers the reissue when the page is reopened ("1 try left"). | Emulator probe: a question with `attemptsAllowed: 1`. `viStartAnswer` → 200, then `retryOfAttempt: 1` six times → 200, attempt 1, `uploadRetries` 0 each time, for both single PUT and multipart. Stored: one attempt, `uploadRetries 0`; the session shows `attemptsUsed 1, pendingAttempt 1`. In practice: see the question, record, close the tab before any bytes land, reopen, record again, as often as wanted (only the 8-per-minute limit applies). Reviewers see "attempt 1 of 1". | functions (contract owner) + recorder | **Contract change and product decision** (AC-14 allows it as written) |
| VER-2 | P1 | `src/pages/candidate/videoInterview/QuestionSlot.tsx:279` (ring) inside `:254` `overflow-hidden`; `DeviceCheck.tsx:187` inside `:155` | The tap-to-start overlay's `ring-offset-2` focus ring is drawn outside a parent with `overflow-hidden`, so it is clipped. | A keyboard user tabs to the "tap to start" preview: no focus ring is visible. D10 fails. | candidate UI | none |
| VER-3 | P1 | `src/pages/recruiter/videoInterview/InviteDialog.tsx` (result panel) | The result shows only the server's `created` and `skipped`; applicants the dialog filtered out on the client never appear. | Bulk invite of 5 where 2 were filtered on the client: the result says "3 invited" and gives no reason for the other 2. E3 fails. | staff UI | none |
| VER-4 | P1 | `src/pages/recruiter/videoInterview/VideoInterviewsPage.tsx:65`, `:88` | `now` is set only on load; no interval (the candidate's `CandidateVideoInvites` ticks every 60 s). | A recruiter leaves the tracker open for 3 h: a row still shows "2 h left" after the invite expired. E4 fails. | staff UI | none |
| VER-5 | P1 | `src/pages/recruiter/videoInterview/VideoCompare.tsx:226` (`onEnded` only, no `<video onError>`) | Play-all advances only on `ended`. | One card's media errors (deleted object, decode error, expired URL): the sequence stops there for good. E11 fails. | staff UI | none |
| VER-6 | P2 | `functions/videoInterviewsLogic.js:411` (`sessionQuestions`); rules let a candidate read their own `kitSnapshot` | Every question text comes back up front; think time is not enforced on the server. | The candidate reads every question in the `viSession` response in devtools and prepares before pressing Begin. `05-ui-spec.md:79` accepts this ("fetch is fine"). | functions | Contract change and product decision |
| VER-7 | P2 | `functions/videoInterviewsLogic.js:188-193` | The timing check has no lower bound on `durationSec`. | A real upload finalized with `durationSec: 0.1` → 200; the reviewer sees a 0:00 duration. | functions | Contract change |
| VER-8 | P2 | `functions/videoInterviews.js:597` (`viFinalizeAnswer`); `viSession` and `viSkipQuestion` likewise | No rate limit; each finalize does an R2 `HeadObject` or `CompleteMultipartUpload`. | Probe: 25 back-to-back finalizes all processed (25 × 409) in 9 s. A token holder can loop it and run up R2 class-B operations and invocations. | functions | Contract change |
| VER-9 | P2 | `functions/videoInterviews.js:519` (single-PUT TTL), `:1282-1319` | The presigned single PUT stays valid after finalize. | Probe: finalize → 200, then a PUT of other bytes through the same URL → 200. Caught at playback ("answer changed after submission", audited); the answer becomes unplayable. | functions | Accepted (03 AC-18) |
| VER-10 | P2 | `src/pages/candidate/videoInterview/VideoInterviewPage.tsx:192-196` | A reopened submitted session renders `<Completion durations={{}}>` with no `skipped`. | A deadline partial with q2 not answered: on reopening, the candidate sees q2 as "Answered". | candidate UI | none |
| VER-11 | P2 | `functions/videoInterviews.js:288` (`gate`), `:857` (`expireOrSubmitPartial`) | After the deadline, the first `viSession` answers 410 while it submits the partial; only the next call answers 200 submitted. | A candidate with one answer opens after the deadline and sees "This interview is closed"; on reload, the completion screen. (Wave 5 audit #5, still true; documented in 03 AC-21.) | functions + candidate UI | none |
| VER-12 | P2 | `src/App.tsx` (static `AuthProvider` import), `src/lib/firebase.ts` | `/vi` loads the 2.65 MB index chunk and initialises Firebase Auth although the route is public. | A candidate on a metered phone downloads the whole staff bundle and Auth before the 97.89 kB `VideoInterviewPage` chunk. (Wave 5 audit #7.) | integrator | none |
| VER-13 | P2 | `src/pages/recruiter/videoInterview/VideoCompare.tsx:141-144` | The question list comes from the first invite's `kitSnapshot`. | A job invited with kit A and later kit B: compare shows kit A's questions only, so kit B candidates show no answer or a mismatched one. | staff UI | none |
| VER-14 | P2 | `src/services/videoInterviewService.ts:623` (`limit(500)`); `VideoInterviewsPage.tsx:81` `getJobsInScope(user.id)` excludes archived jobs | The tracker truncates silently. | Invite 501 and older disappear from the recruiter tracker; an HM's invites on an archived job vanish from theirs. | staff UI | none |
| VER-15 | P2 | `src/pages/admin/VideoKitBuilder.tsx:737` | Close calls `open(null, blankKit())` without `guardDirty` (used at `:331`, `:336`, `:412`). | An admin edits three questions and clicks Close: the edits are gone with no prompt. | admin UI | none |
| VER-16 | P2 | `src/pages/recruiter/videoInterview/VideoInterviewsPage.tsx:331` | The empty state points to "Applications or Shortlisting"; the invite buttons are on ApplicationsPage and JobViewPage, not Shortlisting. | A new recruiter follows the hint to Shortlisting and finds no invite action. | staff UI | none |
| VER-17 | P2 | `src/pages/recruiter/InterviewsPage.tsx` (video-result block: `border-gray-200`, `text-gray-900`, `hover:bg-orange-50`, `border-gray-100`); `ApplicationsPage.tsx` `border-gray-300` | Raw Tailwind greys and oranges instead of tokens, copied from neighbouring legacy classes. | In the async-video Manage dialog the result textarea has a cool `#E5E7EB` border next to the warm `border-border` `#E5DDD5` select. (Wave 5 audit #9.) | staff UI | none |

Dropped (no bad outcome): part PUT Content-Type unbound (the object's type
is fixed at create, and GET forces `ResponseContentType`); executable bytes
under a valid `video/webm` header (served as video, never executed);
superseded takes kept in R2 (by design, 02 §1); a reminder's rotation 401s a
candidate mid device check (by design, AC-9, the `link_replaced` screen).

## 3. Acceptance criteria (06, A to H)

| Line | Verdict | Evidence |
|---|---|---|
| A1 tsc exits 0 | PASS | `npx tsc --noEmit -p tsconfig.app.json`: exit 0, no output (the bare form checks nothing, CLAUDE.md) |
| A2 build, no new warnings | PASS | `pnpm build` exit 0; only the existing >500 kB chunk warning |
| A3 no `any` | PASS | none added in `(vi)` diffs; the `any` in those files blames to b8ae3cd, 5d39e88, 419ce29, 763435e (pre-existing) |
| A4 no ts-ignore | PASS | none in `(vi)` diffs; four `eslint-disable jsx-a11y/media-has-caption` only |
| A5 shared types | PASS | from `src/services/videoInterviewService.ts` |
| A6 exhaustive `RecorderState` | PASS | `recorder.ts` `transition()` `default: assertNever`; `never` checks in the UI (`VideoInterviewPage.tsx:180`) |
| B1 raw token nowhere in Firestore | PASS | 190 docs scanned for 44 tokens (raw, URL-encoded, `/vi/` link, base64, hex, 20-char prefix): 0 hits |
| B2 `allow write: if false` | PASS | `firestore.rules:644`; `staff/` too |
| B3 rubric stripped | PASS | `viSession` question keys: attemptsAllowed, id, maxSeconds, order, text, thinkSeconds; the rubric canary text absent |
| B4 token from header only | PASS | no header → 401; token in the query string → 401 (`tokenEndpoint` `:250-281`) |
| B5 A cannot touch B | PASS | section 4, attack 1 |
| B6 attempts enforced server-side | PASS | 200, 200, 429 `attempts_exhausted`; 6 parallel: 2×200, 4×429. See VER-1 |
| B7 expiry server-side | PASS | 410 `expired` on all four token endpoints |
| B8 playback rejects non-staff | PASS | candidate, out-of-scope HM, inactive recruiter 403; signed out 401 |
| B9 invite rejects non-staff | PASS | candidate, HM, inactive recruiter 403; signed out 401 |
| B10 PUT binds ContentType | PASS | SignedHeaders `content-type;host`; x-msdownload, text/html, none → 403; video/webm → 200 |
| B11 mime allowlist | PASS | five off-list variants → 400 `invalid_mime` |
| B12 no R2 credentials in dist | PASS | section 7: 0 hits |
| B13 CORS origin specific | PASS | exact echo with `Vary: Origin`; evil.example and `null` → 403, no ACAO |
| B14 GET ≤ 900 s | PASS | `X-Amz-Expires=900` |
| B15 rate limit triggers | PASS | eight 200s, then 429 `rate_limited` |
| C1 codec negotiated | PASS | `codec.ts`; no hardcoded mime elsewhere |
| C2 five browsers | NEEDS-DEVICE | |
| C3 iOS inline preview | PASS (code) | `QuestionSlot.tsx:270` `muted playsInline autoPlay`; `recorder.ts:1484`. iOS behaviour on a device |
| C4 camera light off | NEEDS-DEVICE | code: `releaseMedia` `recorder.ts:1463-1476` on fail, completeTake, pagehide, dispose; `useRecorder.ts:137-160` on unmount |
| C5 `start(1000)` | PASS | `recorder.ts:800`, `:54` |
| C6 final chunk before stop | PASS | `waitForFinalChunk` `recorder.ts:885-923` |
| C7 cap within 1 s | NEEDS-DEVICE | code: cap timer `recorder.ts:812` |
| C8 failed upload keeps the attempt | PASS | `retryUpload` `recorder.ts:635`; server counts only data-bearing retries. See VER-1 |
| C9 Slow 3G | NEEDS-DEVICE | |
| C10 network kill | NEEDS-DEVICE | |
| C11 beforeunload | PASS | `guardsUnload` `recorder.ts:179`: recording, stopping, uploading, review |
| C12 AudioContext closed | NEEDS-DEVICE | code: closed in `releaseMedia`; the 10-cycle warning needs a browser |
| C13 audio-only playable | NEEDS-DEVICE | |
| C14 parts ≥ 5 MiB, etag readable | PASS | `uploadDriver.ts` 5 MiB buffer (`:246`, `:275`); null etag → `cors_etag_missing` (`:351-357`); R2 part ETags read in the probe |
| D1 `/vi` with no user | PASS | `App.tsx:615-637` outside AuthProvider, ProtectedRoute, DashboardLayout. See VER-12 |
| D2 device check blocks | PASS | `DeviceCheck.tsx:290` |
| D3 denial instructions | NEEDS-DEVICE | |
| D4 text hidden before think timer | PASS | `QuestionSlot.tsx:138-142`, `:220`. See VER-6 |
| D5 retake count matches server | PASS | from server progress; server 429 agrees. See VER-1 |
| D6 last answer submits | PASS | last finalize → 200 `submitted: true`, Interview linked |
| D7 reopen shows completion | PASS | `VideoInterviewPage.tsx:166-171`, `:190-196`. See VER-10, VER-11 |
| D8 expired message | PASS | ExpiredScreen "This interview is closed" |
| D9 360 px one-handed | NEEDS-DEVICE | |
| D10 keyboard + visible focus | **FAIL** | VER-2 |
| D11 reduced motion | PASS | pulses under `motion-safe` |
| E1 kit save/duplicate/archive/reorder | PASS | all persist. See VER-15 |
| E2 kit edit leaves invites alone | PASS | probe: kit edited (text, rubric, 300 s, 3 attempts) then deleted; `viSession` questions identical, `viStartAnswer` 200 |
| E3 bulk invite reports created and skipped | **FAIL** | VER-3 |
| E4 tracker filters and countdown | **FAIL** | VER-4 (filters pass; the countdown does not tick) |
| E5 playback speed persists | PASS | `VideoPlayer.tsx:11` localStorage |
| E6 shortcuts | PASS | `isTypingTarget` guard; legend shown |
| E7 blind mode | PASS (code) | `blindCandidate` hides identity fields on the review page |
| E8 others' scores hidden | PASS | `visiblePanelScores`; UI-only per delta A12 |
| E9 scorecard writes staff/review and Interviews | PASS | `viSubmitScore`; `staff/review.scores` per DM-2 |
| E10 report has video scores | PASS | `printInterviewReport.ts` `videoBlock` |
| E11 compare one at a time, sequence | **FAIL** | VER-5 (Safari playback needs a device) |
| E12 logAudit on staff actions | PASS | kits batched (`videoInterviewService.ts:566/576/586/595`); invite, score (`update`), playback (`view`, before the presign, `:1314`) server-side, seen in the probe; video result batched (`interviewService.ts:701`) |
| F1 no hex | PASS | grep over the four paths: no output |
| F2 no new primitives | PASS | only AppSidebar.tsx and StatusBadge.tsx changed under `src/components` |
| F3 StatusBadge extended | PASS | `StatusBadge.tsx:39-46` |
| F4 skeletons | PASS | tracker `:312-315`, kit builder `:494`, review `:400-403`, compare, invite dialog `:221` |
| F5 loading/empty/error | PASS | tracker `:327` and error state; dashboard widget and CandidateDetail line retry on error, hide when empty |
| F6 sonner | PASS | 6 files |
| F7 matches neighbours | NEEDS-DEVICE | side-by-side visual check. See VER-17 |
| G1 routes | PASS | `App.tsx:76-90`, `:615-637` |
| G2 sidebar | PASS | `AppSidebar.tsx:28-29`, `:43-44`, `:56`, gated `:75` |
| G3 `async-video` mode | PASS | `interviewScheduling.ts:82`, `interviewService.ts:55` |
| G4 notifications | PASS | submit `:787`, invite `:1089`, reminder `:1187`, cancel `:1264`; probe: 4 rows, `emailStatus: 'skipped'` |
| G5 timeline | PASS | `statusHistory` on invite `:1084`, submit `:777` |
| G6 `.env.example` | PASS | `.env.example:24`; `functions/.env.example:14-29`, secrets excluded |
| G7 README | PASS | buckets, CORS JSON with `ExposeHeaders: ETag`, secrets, deploy order |
| G8 four indexes | PASS | `firestore.indexes.json:54-83` (plus `jobId`+`invitedAt`, DM-8) |
| G9 no console errors | NEEDS-DEVICE | first paint on a real browser (the flow suite checks the new routes on Chromium) |
| H1 server timestamps | PASS | probe |
| H2 duration > max + 5 rejected | PASS | `maxSeconds` 10, 8.6 s elapsed: 16 → 400 `tampered`; 15 passes the check |
| H3 kept retake replaces once | PASS | two takes, keep a2: answers `q1/a2` only; re-finalize a1 → 400; five parallel finalizes of one attempt → 1 answer |
| H4 sweeper | PASS | expired the no-answer invite, submitted the partial, left the submitted one |
| H5 two reminders max | PASS | two sent, third `limit-reached`; the next sweep sent nothing |

## 4. Pass 2: security attacks on the emulator

| # | Call | Status / body | Verdict |
|---|---|---|---|
| 1 | X's token, `viStartAnswer` on B's `qb2` (fresh, and with `retryOfAttempt`) | 400 `unknown_question` | refused |
| 1 | X's token, `viFinalizeAnswer` `qb2` with B's `uploadId`, `completeToken`, `objectKey` | 400 `unknown_question` | refused |
| 1 | X's token, finalize its own q1 with B's `uploadId` and/or `completeToken` | 400 `invalid_request` | refused |
| 1 | X's token, `viSkipQuestion` `qb2` | 400 `unknown_question` | refused |
| 1 | B's doc and `staff/review`, before vs after | byte-identical | no write, no leak |
| 2 | candidate, out-of-scope HM, in-scope HM (invite/cancel/remind), inactive recruiter, signed out: every staff callable | 6 callables × 6 roles: recruiter 200; candidate, inactive recruiter, out-of-scope HM 403; in-scope HM playback 200; signed out 401; `viResendMyLink` on another's invite 403 | matches AC-2 |
| 2 | Firestore REST: candidate X reads `VideoInterviews/B`; B reads own `staff/review` | 403, 403 | clean |
| 3 | Full lifecycle invite → record → submit, plus remind and resend on a second invite (in-process, fake SMTP; 44 tokens captured from the emails) | every collection and subcollection (190 docs) and the emulator logs: 0 hits for any token form, 0 `X-Amz-Signature`, 0 `/vi/<token>` | clean |
| 4 | `pnpm build`, grep `dist/` for `R2_SECRET`, `R2_ACCESS_KEY`, `447923646e85aa6101e742721845f82b`, `cloudflarestorage`, `autumhire-v1`, `.secret.local`, `SMTP_PASSWORD` | 0 files each | clean |
| 5 | `viStartAnswer` × 3, `attemptsAllowed` 2 | 200, 200, 429 `attempts_exhausted` | enforced |
| 5 | 9 starts in a minute | 8 × 200, then 429 `rate_limited` | enforced |
| 5 | `expiresAt` in the past: each token endpoint | 410 `expired`; no answers → `expired`; with an answer → `submitted` partial | AC-21 |
| 5 | 7.5 MB PUT on a 10 s question (cap 7,033,576) | PUT 200; finalize 400 `tampered`; object deleted (then 409 `upload_missing`) | cap holds |
| 5 | 50 MiB `MZ` executable PUT as `application/x-msdownload`; `text/html`; no type | 403 each | binding holds |
| 5 | finalize the same attempt twice; 5 in parallel | same 200 body, 1 answer; after submit 409 `already_submitted` | no duplicate |
| 5 | reissue with no bytes, `attemptsAllowed` 1 | 6 × 200, `uploadRetries` 0 | **VER-1** |
| 6 | VI3.0: finalize single PUT, recruiter playback (control 200), overwrite through the same URL, playback again | overwrite PUT 200 (VER-9); then `failed-precondition` "answer changed after submission", no URL, one AuditLog entry | caught at playback |
| 7 | OPTIONS and calls from `https://evil.example` and `null` | 403, no ACAO; `http://localhost:5173` echoed exactly; never `*` | clean |
| 8 | URL expiry | playback 900; single PUT `min(900, maxSeconds + 180)`; parts 900 | AC-18 |

## 5. NEEDS-DEVICE

C2 five browsers; C3 iOS inline preview; C4 camera light; C7 cap within 1 s;
C9 Slow 3G; C10 network kill; C12 AudioContext warning; C13 audio-only
playback; D3 denial instructions; D9 360 px; E11 on Safari; F7 side-by-side
visual; G9 console on first paint. `10-deploy-runbook.md` §7 covers
them: its table (04 §7: C2, C3, C4, C9, C13, E11 on Safari) and its "Also on
a device" list (C7, C10, C12, D3, D9, F7, G9). Corrected after the Wave 6
wave-auditor (#4): this line first said the table alone covered them.

## 6. Dev-bucket objects

None left. Deleted through the functions' own retry-delete path and checked
with `viPlaybackUrl` ("recording not found"): `vi/slMC862skbFBIQQv9OP4/q1/a1.webm`,
`vi/slMC862skbFBIQQv9OP4/qa2/a1.webm`, `vi/PR-DUR/q1/a1.webm`,
`vi/PR-ETAG/q1/a1.webm`, `vi/PR-H3/q1/a1.webm`, `vi/PR-H3/q1/a2.webm`,
`vi/PR-PAR-FIN/q1/a1.webm`. PR-CAP was deleted by finalize. Open multipart
uploads were aborted by `viCancelInvite` or on each reissue.

## 7. Commands

- `npx tsc --noEmit -p tsconfig.app.json`: exit 0, no output.
- `pnpm build`: exit 0, "3057 modules transformed ... built in 29.38s"; the
  only warning is the existing ">500 kB" (index 2,652.47 kB, locations
  572.50 kB). Video chunks: VideoInterviewPage 97.89 kB, VideoInterviewReview
  22.46 kB, VideoKitBuilder 16.22 kB, VideoCompare 13.57 kB,
  VideoInterviewsPage 10.81 kB.
- `FUNCTIONS_DISCOVERY_TIMEOUT=60 npx firebase emulators:exec --only firestore,auth,functions "node <scratchpad>/probe.mjs"` (then probe2, probe3): exit 0 each.
- Email only to a fake SMTP server on 127.0.0.1. Nothing touched production.
  `functions/.secret.local` was checked for existence only, never read.
  `git status` unchanged by the pass.

## 8. Decisions for Maina

- **VER-1 (P1): unlimited free re-recording of a take.** Options: (a) count
  every reissue of an attempt after the question was shown, data or not, so
  a reopen costs the retry budget (2 per attempt), which reverses AC-14's
  "free when no data got through" and brings back the cost of a genuinely
  failed upload start; (b) keep AC-14 but count free reissues on the
  attempt record and show them to reviewers ("re-started 4 times"); (c)
  accept as is. Recommended: (b), a contract change to 03 AC-14 and
  `VideoAttemptRecord`. **Decided 2026-12-11: (b). Closed, section 10.**
- VER-6, VER-7, VER-8: contract changes, logged as P2.

## 9. Fix pass (VI6.2)

One commit per finding, each P1 with a flow test in
`tests/flows/video-interviews.spec.ts` shown failing before the fix and
passing after (break-then-fix).

| Finding | Commit | Break-then-fix |
|---|---|---|
| VER-1 (P1) | not fixed here; closed in section 10 | Contract change and product decision (section 8) |
| VER-2 (P1) | 0fa150c | focus-ring test: before `visible: false` (ring outside the overflow-hidden parent), after `visible: true`, on the device check and in the runner |
| VER-3 (P1) | 7cff76f | before "Skipped (1)", the rejected candidate missing; after "Skipped (2)" with "Not at a stage that can be invited" |
| VER-4 (P1) | 70cedaf | Playwright clock, 3 h forward without reload: before still "in 2 h", after "passed" |
| VER-5 (P1) | 88afe5f, tests f21c42a | before: 1 of 2 answers requested. Then each half removed on its own: without `onError` the media-failure tests fail (1 of 2); without the catch's advance the refused-URL test fails (1 of 2) |
| VER-15 (P2) | bf2d9da | one line, no test |
| VER-16 (P2) | 4b727d9 | copy only |

**Re-verification** (vi-verifier on the fixes only): VER-2, -3, -4, -5, -15,
-16 CLOSED, no regression. **P0 left 0, P1 left 0** (VER-1 excluded,
pending decision). It found four P2s:

| id | what | outcome |
|---|---|---|
| RV-P2-1 | `VideoCompare.tsx` `request()` returned early on a card already marked `changed`, stalling play-all | fixed ee0c741 (two lines) |
| RV-P2-2 | the first VER-5 test was thought to miss the `onError` path | tests added f21c42a; removing `onError` broke both media tests, so the gap was the refused-URL path, now covered too |
| RV-P2-3 | the inset ring `--ring` #C75B39 over the charcoal overlay is about 2.6:1 | fixed 83b23c4: `ring-white` (text is already white) |
| RV-P2-4 | pre-existing: a playback URL that returns after a question switch is stored for the new question | logged |

Counts: before the fixes P0 0, P1 5, P2 12. After: P0 0, P1 1 (VER-1,
decision), P2 11 open (VER-6 to VER-14, VER-17, RV-P2-4; VER-15/16 and
RV-P2-1/3 fixed).

## 10. VER-1 closed (prompt 17, 2026-12-11)

Maina chose option (b): restarts stay free, so a dropped mobile connection
never costs a question, and the server counts each one for reviewers.
Contract: 03 "Delta 2026-12-11b" (AC-22) and 02 "Delta 2026-12-11b".

| Commit | What | Break-then-fix |
|---|---|---|
| 2166361 | the delta in 02 and 03; `VideoAttemptRecord.restartCount?`, `VideoAnswer.restarts?` | types only |
| e0997b4 | server: each reissue counted once in its transaction (`restartCount` when no data landed, `uploadRetries` when it did); `answerRestarts` copied onto the kept answer as `restarts`; never in a candidate response | without the counting line the logic test fails and the emulator tests on real R2 fail 2 of 4 (abandoned once, twice; the data-retry and zero controls still pass); without the copy at finalize all 4 fail |
| 12bfdfc | reviewers: "Restarted N time(s) before submitting" (reworded below, audit #1) on the review badge (with the tooltip), the compare card and the printed report's question line; nothing at 0 | allowing 0 fails the wording and report unit tests; with the badge removed the flow test fails on the review page; with the card line hidden it fails on the compare grid (expected 1, received 0) |

The probe from VER-1's row, rerun as `tests/vi-functions.test.ts` "VI-1
(VER-1)": start, abandon, reopen (`viSession` still offers `pendingAttempt
1`), start again: the kept answer has `restarts: 1`, `uploadRetries: 0`;
twice gives 2; an upload retry after bytes landed gives `uploadRetries: 1,
restarts: 0`. Reopening is still unlimited by design; the reviewer now
sees how often it happened.

**wave-auditor on the VER-1 follow-up (prompt 17):** P0 0, P1 0, P2 4.

| # | What | Outcome |
|---|---|---|
| 1 | The server counts a restart by "no bytes of the earlier upload in R2", so a single PUT that dropped and was re-sent from the same tab with the same recording also showed as "Restarted", which says more than is known | Reworded (Maina, 2026-12-11): badge, compare card and report line read "Answer re-sent or restarted N time(s) before submitting"; tooltip "The candidate's answer was sent again, or started again before it was saved — for example after a dropped connection or closing the page. This is allowed and doesn't use up a take." (03 AC-22). The older reverse case (a new take after a reopen counted as "Upload retried" when bytes had landed) is unchanged, D-retry-count |
| 2 | Two restarts of the same take reaching the server at the same moment: the second fails `sameUpload` (`restartCount` changed) and is counted as an upload retry; twice on a one-take question would end the question | **Accepted** (Maina, 2026-12-11): rare. It needs two concurrent `retryOfAttempt` calls inside one R2 HEAD plus a transaction; the client sends one at a time. It fails closed (never a free extra take), and the same change makes a finalize racing a same-key restart answer 409 `upload_missing` instead of keeping a deleted object |
| 3 | The copy onto the kept answer was tested only with R2 keys | Fixed: two in-process `commitFinalize` tests in `tests/vi-functions.test.ts` "VI-1 (VER-1, audit #3)" run without R2 (the sum over the question's attempts; a record from before VER-1 gives 0) |
| 4 | STATUS still listed VER-1 as open | Fixed with the STATUS update |

Counts after VER-1: P0 0, P1 0, P2 11 open (unchanged); audit #2 accepted.
