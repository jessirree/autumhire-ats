# Video Interviews — API Contract

Frozen in Wave 0. `vi-backend` implements exactly this. `vi-recorder`, `vi-candidate-ui` and `vi-reviewer-ui` code against exactly this. Any change goes back through `vi-architect`.

Runtime: Firebase Cloud Functions, `functions/videoInterviews.js`, CommonJS, Node 20, `firebase-functions` v2 where practical.

Base URL comes from `VITE_VI_API_BASE` on the client.

---

## Auth model

Two classes of endpoint:

- **Staff endpoints** are `onCall` functions. Firebase verifies the ID token; the function checks `request.auth.token.role` is in `['admin','recruiter','hiring-manager']` and throws `permission-denied` otherwise.
- **Candidate endpoints** are `onRequest` HTTPS functions with **no Firebase Auth**. Authorisation is the raw token in the `Authorization: Bearer <token>` header. The function hashes it with SHA-256 and looks up `VideoInterviews` by `tokenHash`. A miss is a flat `401` with no detail.

Never put the token in a query string on an endpoint that logs. The invite link carries it in the path (`/vi/:token`) because that is a client-side route the browser never sends to the server, but every API call moves it into the header.

---

## 1. `createVideoInterviewInvites` — callable, staff

Bulk-capable. One call can invite many candidates to one kit.

Request:
```ts
{
  kitId: string;
  applicationIds: string[];      // 1..100
  expiresInDays: number;         // 1..30, default 7
  extendedTime?: boolean;        // default false
  message?: string;              // optional note included in the email
}
```

Response:
```ts
{
  created: { interviewId: string; applicationId: string; candidateEmail: string; link: string }[];
  skipped: { applicationId: string; reason: string }[];
}
```

Behaviour:
1. Verify staff role.
2. Load the kit; `404` if missing or archived.
3. For each application: load it, skip with a reason if the candidate already has a non-expired, non-cancelled invite for this job.
4. Mint a token: 32 random bytes, base64url encoded, ~43 chars. Store `tokenHash = sha256hex(token)`. **The raw token exists only in the response and the email.**
5. Write the `VideoInterviews` doc with `kitSnapshot` copied from the kit and `rubric` fields stripped is NOT done here — the snapshot keeps rubrics, and the candidate endpoint strips them on read.
6. `notify(...)` the candidate and `logAudit(...)` the staff action.
7. `link` is `${VI_APP_BASE_URL}/vi/${token}`.

Errors: `unauthenticated`, `permission-denied`, `not-found` (kit), `invalid-argument`.

## 2. `viSession` — HTTPS GET, token

`GET /viSession` with `Authorization: Bearer <token>`.

Response `200`:
```ts
{
  interviewId: string;
  jobTitle: string;
  companyName: string;
  candidateFirstName: string;
  status: VideoInterviewStatus;
  expiresAt: string;             // ISO
  extendedTime: boolean;
  practiceEnabled: boolean;
  allowAudioOnly: boolean;
  questions: {                   // rubric STRIPPED
    id: string; order: number; text: string; guidance?: string;
    thinkSeconds: number; maxSeconds: number; attemptsAllowed: number;
  }[];
  progress: {
    questionId: string; answered: boolean; attemptsUsed: number;
  }[];
}
```

Behaviour: on first successful call, if status is `invited`, set it to `opened` and stamp `openedAt`. If `expiresAt` has passed, set `expired` and return `410`. If already `submitted`, return the payload with that status so the UI can show the completion screen instead of a dead end.

`thinkSeconds` and `maxSeconds` are returned **already multiplied** by 1.5 and rounded up when `extendedTime` is true, so the client never does accommodation maths.

Errors: `401` bad token, `410` expired, `409` cancelled.

## 3. `viStartAnswer` — HTTPS POST, token

`POST /viStartAnswer` with `Authorization: Bearer <token>`.

Request:
```ts
{
  questionId: string;
  mimeType: string;              // exactly what MediaRecorder.isTypeSupported accepted
  audioOnly: boolean;
  lowBandwidth: boolean;
  multipart: boolean;            // true = client wants a multipart upload
}
```

Response `200`:
```ts
{
  attempt: number;               // the attempt this issues, 1-based
  objectKey: string;
  // when multipart === false:
  uploadUrl?: string;            // presigned PUT, expires in 900s
  // when multipart === true:
  uploadId?: string;
  partUrls?: string[];           // 12 presigned part URLs, enough for ~10 min at 1.5 Mbps
  completeToken?: string;        // opaque, echoed back to viFinalizeAnswer
}
```

Behaviour:
1. Resolve the interview by token hash. Reject if expired, submitted or cancelled.
2. Validate `questionId` exists in `kitSnapshot`.
3. Count attempts already issued for this question. If `attemptsUsed >= attemptsAllowed`, return `429` with `{ error: 'attempts_exhausted' }`.
4. Validate `mimeType` against an allowlist: `video/webm`, `video/webm;codecs=vp9,opus`, `video/webm;codecs=vp8,opus`, `video/mp4`, `video/mp4;codecs=avc1.42E01E,mp4a.40.2`, `audio/webm;codecs=opus`, `audio/webm`, `audio/mp4`. Reject anything else with `400`.
5. Derive the extension and build the object key.
6. Presign. Single PUT uses `PutObjectCommand` with `ContentType` bound. Multipart uses `CreateMultipartUploadCommand` then presigned `UploadPartCommand` per part.
7. Record a pending attempt on the document with a **server** `startedAt`. Set status to `in-progress`.
8. Rate limit: max 8 `viStartAnswer` calls per token per minute. Over that, `429`.

Errors: `400`, `401`, `410`, `429`.

## 4. `viFinalizeAnswer` — HTTPS POST, token

`POST /viFinalizeAnswer` with `Authorization: Bearer <token>`.

Request:
```ts
{
  questionId: string;
  attempt: number;
  durationSec: number;
  sizeBytes: number;
  blurEvents: number;
  userAgent: string;
  // multipart only:
  uploadId?: string;
  completeToken?: string;
  parts?: { partNumber: number; etag: string }[];
}
```

Response `200`:
```ts
{ ok: true; answeredCount: number; totalQuestions: number; allAnswered: boolean }
```

Behaviour:
1. Resolve and validate as above.
2. If multipart, call `CompleteMultipartUploadCommand` with the parts. A failure here returns `502` and the client retries finalize, not the whole recording.
3. `HeadObject` the key to confirm the object exists and read its real size. If missing, `409` and the client re-uploads that attempt.
4. Cross-check: reject with `400` if `durationSec` exceeds the question's `maxSeconds` by more than 5 seconds, or if `submittedAt - startedAt` on the server is less than `durationSec * 0.5`. Both indicate a tampered client.
5. Replace any existing answer for this `questionId` with the new one (a kept retake supersedes). Stamp server `submittedAt`.
6. If every question now has an answer, set status `submitted`, stamp `submittedAt`, `notify` both the candidate and the inviting staff member, and create or update the linked `Interviews` document with `mode: 'async-video'`.

## 5. `viPlaybackUrl` — callable, staff

Request: `{ interviewId: string; questionId: string }`
Response: `{ url: string; expiresInSec: 900; mimeType: string; audioOnly: boolean }`

Behaviour: verify staff role, load the interview, find the answer, presign a `GetObjectCommand` for 900 seconds with `ResponseContentType` set to the stored mime. `logAudit` the view. Do not presign for longer — a leaked URL should die fast.

## 6. `viSweepExpired` — scheduled

Runs hourly. Query `VideoInterviews` where `status in ['invited','opened','in-progress']` and `expiresAt < now`, set `expired`, notify the inviting staff member once per batch. Also the place to send reminders: at 48h and 12h before expiry, if `remindersSent` is below 2 and status is not `submitted`, send a reminder and increment.

---

## Environment

Functions config / secrets (never `VITE_`):

```
R2_ACCOUNT_ID
R2_ACCESS_KEY_ID
R2_SECRET_ACCESS_KEY
R2_BUCKET               # autumhire-vi
VI_APP_BASE_URL         # https://<your-domain>
VI_COMPANY_NAME         # Autumhire
```

R2 S3 endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`, region `auto`.

Client:

```
VITE_VI_API_BASE        # https://<region>-<project>.cloudfunctions.net
```

## Dependencies to add to `functions/package.json`

```
"@aws-sdk/client-s3": "^3.700.0"
"@aws-sdk/s3-request-presigner": "^3.700.0"
```

## CORS on the HTTPS endpoints

The three token endpoints are called from the app origin and must return:

```
Access-Control-Allow-Origin: <VI_APP_BASE_URL>   (and http://localhost:5173 in dev)
Access-Control-Allow-Headers: authorization, content-type
Access-Control-Allow-Methods: GET, POST, OPTIONS
```

Handle `OPTIONS` preflight explicitly and return `204`. Do not use `*` for the origin, because these endpoints accept a bearer credential.

---

## Delta 2026-12-10 (Wave 0)

Records `08-resume-brief.md` §3 (A1-A12) as amended by its §6 (D1-D6).
**Where this section and the text above disagree, this section wins.** Every
type named here is exported from `src/services/videoInterviewService.ts`,
which is the source of truth for field names.

### AC-1. Runtime, config, deploy (A7, A8, D5)

- Node 22, `firebase-functions` v2, region **us-central1**. Code in
  `functions/videoInterviews.js`, re-exported from `functions/index.js`.
- Deploys name each function: `firebase deploy --only functions:viSession,functions:viStartAnswer,...`,
  never the whole codebase.
- Gates: `node --check functions/videoInterviews.js` and
  `cd functions && node -e "require('./index.js')"`.
- **Invite links use `APP_BASE_URL`**, the variable the email functions
  already read (`functions/interviewNotifications.js`). There is no
  `VI_APP_BASE_URL`. Link: `${APP_BASE_URL}/vi/${token}`.
- Plain env (`functions/.env.<project>`, `.env.local` for the emulator):
  `R2_ACCOUNT_ID`, `R2_BUCKET`, `VI_COMPANY_NAME`, `VI_ALLOWED_ORIGINS`
  (comma-separated; the CORS allowlist for the token endpoints, never `*`).
- Secrets (`defineSecret`): `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, and
  `SMTP_PASSWORD` on every function that emails (invite, remind, resend, the
  sweeper).
- Client: `VITE_VI_API_BASE` is optional. Unset, the base is
  `https://us-central1-${VITE_FIREBASE_PROJECT_ID}.cloudfunctions.net`, or
  `http://127.0.0.1:5001/${projectId}/us-central1` when
  `VITE_USE_EMULATOR === 'true'` (`resolveViApiBase`).

### AC-2. Who may call what (D2; SEC-3 matrix M41-M50)

Rules do not apply to the Admin SDK, so each callable checks, in order: signed
in (`unauthenticated`), the `role` claim **and** an active `Users` doc
(`permission-denied`, the same as `shareCandidateProfiles`), then the cell
below. "In scope" means `uid in Jobs/{jobId}.hiringTeamIds`, read on the
server.

| Endpoint | Candidate | Recruiter | Hiring manager | Admin | Matrix |
|---|---|---|---|---|---|
| `createVideoInterviewInvites` | deny | allow | deny | allow | M45 |
| `viCancelInvite` | deny | allow | deny | allow | M46 |
| `viSendReminder` | deny | allow | deny | allow | M47 |
| `viSubmitScore` | deny | allow | if in scope | allow | M48 |
| `viPlaybackUrl` | deny | allow | if in scope | allow | M49 |
| `viResendMyLink` | if own invite, at most 3 | deny | deny | deny | M50 |
| `viSession`, `viStartAnswer`, `viFinalizeAnswer` | token holder | (token holder) | (token holder) | (token holder) | §2.3 F9-F11 |

Invite, cancel and remind match M20/M23 (HMs do not schedule or cancel
interviews). Playback follows the staff half of the read rule (M43); a
candidate does not play back their own answers in this release.

### AC-3. Raw token never stored (A1)

`createVideoInterviewInvites`, `viSendReminder`, `viResendMyLink` and the
sweeper's reminders send the link **directly** with `sendMail`
(`functions/mail.js`). The in-app `Notifications` row says "We've emailed you
a link to your video interview for {job}" with no link. That row is written
only **after** the direct send succeeds, and with `emailStatus: 'skipped'`,
because `deliverNotificationEmail` (`functions/outbox.js`) emails every
Notifications row that has no `emailStatus`: without it the candidate gets a
second, linkless email. The token is not in
any response either: `created[]` has no `link` (this replaces §1 step 7's
`link`). Staff who need to resend use `viSendReminder`.

### AC-4. `createVideoInterviewInvites` changes

Types: `CreateVideoInvitesRequest`, `CreateVideoInvitesResponse`.

```ts
type VideoInviteSkipReason = 'not-found' | 'not-eligible' | 'already-invited' | 'no-email' | 'email-failed';
interface CreateVideoInvitesResponse {
  created: { interviewId: string; applicationId: string; candidateEmail: string }[];
  skipped: { applicationId: string; reason: VideoInviteSkipReason; detail?: string }[];
}
```

- Recruiter or admin only (M45).
- Eligibility (D6): skip `not-eligible` when the application is archived or
  its status is `hired`, `regretted`, `rejected` or `withdrawn`. Never compare
  against a label.
- `already-invited`: the candidate has an invite for this job whose status is
  `invited`, `opened`, `in-progress` or `submitted`.
- Re-validates the kit on the server with the same limits as
  `validateVideoKit` (unique question ids matching `[A-Za-z0-9_-]{1,40}`,
  1-20 questions, the time and attempt ranges). The rules cannot check a
  kit's shape, so a kit written by hand is refused here (`invalid-argument`)
  rather than producing two answers with one R2 key or hundreds of part URLs.
- Writes, per candidate, in one transaction: the `VideoInterviews` doc
  (`kitSnapshot` without rubrics, `practiceEnabled`, `allowAudioOnly`,
  `attempts: []`, `remindersSent: 0`, `resendsUsed: 0`), its `staff/review`
  (`rubrics`, `scores: []`).
- Then the email. If `sendMail` throws **or returns `{ skipped: true }`**
  (`MAIL_ENABLED` off), nobody holds the link (it is not in the response or in
  Firestore), so the invite is cancelled in a follow-up write and reported as
  skipped `email-failed`, and the Application is not touched.
- Only after a successful send: the Application's `statusHistory` entry
  (DM-7: status `interview` with "Video interview invited" unless already at
  `interview` or `offer`) and the in-app notification (AC-3).
- `logAudit`-shaped `AuditLog` entry per invite (entity `VideoInterview`).

### AC-5. `viSession` (A11)

Response unchanged (`ViSessionResponse`). Returns only the documented fields:
never `attempts`, `rateWindow`, `tokenHash`, `uploadRetries`, rubrics or
scores. `progress[].attemptsUsed` is the highest issued attempt for the
question. `progress[].pendingAttempt` (added) is the latest attempt for the
question that was issued, not finalized and still retryable under A3
(`uploadRetries < 2`), else `null`. A session opened after a reload, a lost
connection or a new link sends it as `retryOfAttempt`, so an upload cut off
mid-way never costs an attempt. Error body for every token endpoint: `{ error: ViErrorCode }`:

| HTTP | `error` |
|---|---|
| 400 | `invalid_request`, `unknown_question`, `invalid_mime`, `tampered` |
| 401 | `unauthorized` |
| 409 | `cancelled`, `already_submitted`, `retry_not_allowed`, `upload_missing` |
| 410 | `expired` |
| 429 | `attempts_exhausted`, `rate_limited` |
| 502 | `complete_failed` |
| 500 | `server_error` |

### AC-6. `viStartAnswer` (A3, A4)

```ts
interface ViStartAnswerRequest {
  questionId: string; mimeType: string; audioOnly: boolean; lowBandwidth: boolean; multipart: boolean;
  retryOfAttempt?: number;   // A3
}
interface ViStartAnswerResponse {
  attempt: number; objectKey: string;
  uploadUrl?: string;                 // single PUT, 900 s
  uploadId?: string; partUrls?: string[]; partSizeBytes?: number; completeToken?: string;
  uploadRetries: number;              // reissues of this attempt so far, this one included
}
```

- **A3 retry.** With `retryOfAttempt`, the server reissues that **same**
  attempt number only when it is the latest attempt for the question, not
  finalized, and `uploadRetries < 2`; otherwise `409 retry_not_allowed`.
  Before reissuing it calls `AbortMultipartUpload` on the old upload id (or
  deletes the single-PUT object), increments `uploadRetries`, and issues new
  URLs. It **keeps the attempt's original `startedAt`**: a retry re-uploads
  the recording the client still holds, so the timing check in AC-7 must
  measure from when recording could first start, or a fast re-upload of a
  long answer would fail it as `tampered`. A retry does not use an attempt and is
  not counted against `attemptsAllowed`. Residual risk accepted: a candidate
  could fake two failures to re-record; `uploadRetries` is shown to reviewers.
- **A4 part count.** `partUrls.length = max(3, ceil(maxSeconds x 1.7e6 / 8 / 5 MiB) + 2)`
  using the already-extended `maxSeconds` (`partUrlCount`). Part size 5 MiB.
- `completeToken` is random; only its SHA-256 is stored on the attempt
  (`completeTokenHash`).
- The attempt record, the rate window and `status: 'in-progress'` are written
  in one transaction (A11).

### AC-7. `viFinalizeAnswer`

Request and response unchanged (`ViFinalizeAnswerRequest`,
`ViFinalizeAnswerResponse`). Additions:
- The kept answer carries `uploadRetries` from its attempt record and the
  `HeadObject` size as `sizeBytes`.
- The `startedAt` used in the timing cross-check is the attempt's original
  one; an A3 retry never resets it.
- On the last answer: status `submitted`, `submittedAt`; the Application gets
  the "Video interview submitted" `statusHistory` entry with its status kept
  (DM-7); the `Interviews` doc is created as in data model DM-5, including
  `staff/details.questions`; `linkedInterviewId` is set; the candidate and the
  inviter are notified (no link in either).

### AC-8. `viPlaybackUrl`

Unchanged types. Recruiter, admin, or an HM in scope for the invite's job
(M49). Audited per URL issued.

### AC-9. Four new callables (A2, amended)

Each: role and active-account check, the matrix cell in AC-2, an `AuditLog`
entry (entity `VideoInterview`), errors as `HttpsError`
(`unauthenticated`, `permission-denied`, `not-found`, `invalid-argument`,
`failed-precondition`, `resource-exhausted`).

**`viSubmitScore`** (M48). Replaces the caller's own scorecard in
`staff/review.scores`, keyed by `request.auth.uid`, never a client-supplied id.

```ts
interface ViSubmitScoreRequest {
  interviewId: string;
  perQuestion: { questionId: string; score: number; comments: string }[]; // score 1-5, ids from kitSnapshot
  overall: number;                                                       // 0-100
  recommendation: 'recommended' | 'not-recommended' | 'on-hold';
  comments: string;
  submit: boolean;          // false = draft
}
interface ViSubmitScoreResponse { ok: true; submitted: boolean; linkedInterviewId: string | null }
```

Refused (`failed-precondition`) unless the invite is `submitted`. With
`submit: true`, data model DM-5: add the caller to the linked Interview's
`panel`/`panelIds` and write `Interviews/{id}/scores/{uid}`, in the same
transaction. A submitted scorecard may be resubmitted (it replaces the entry
and the score doc).

**`viCancelInvite`** (M46).

```ts
interface ViCancelInviteRequest { interviewId: string }
interface ViCancelInviteResponse { ok: true; status: 'cancelled' }
```

`failed-precondition` once `submitted`, `expired` or already `cancelled`.
Stamps `cancelledAt`, `cancelledBy`. Aborts any unfinalized multipart upload.

**`viSendReminder`** (M47).

```ts
interface ViSendReminderRequest { interviewIds: string[] }   // 1..100
type VideoReminderSkipReason = 'not-found' | 'not-open' | 'limit-reached' | 'email-failed';
interface ViSendReminderResponse {
  sent: { interviewId: string; remindersSent: number; newLink: boolean }[];
  skipped: { interviewId: string; reason: VideoReminderSkipReason; detail?: string }[];
}
```

Only for `invited`, `opened` or `in-progress` invites (`not-open`
otherwise). At most **2 reminders per invite, staff and automatic together**
(`remindersSent`; `limit-reached` after), as `06-acceptance-criteria.md` H
requires.
- `invited` or `opened`: mints a fresh token (the old one cannot be re-sent:
  only its hash exists), replaces `tokenHash`, emails the new link
  (`newLink: true`). The email says the earlier link no longer works.
- `in-progress`: **never rotates the token**. The candidate may be recording
  right now, and a new hash would turn their next finalize into a 401. The
  email has no link and asks them to carry on with the link they have, or to
  sign in and use "Send me my link again" (`viResendMyLink`) if it is lost
  (`newLink: false`).

**`viResendMyLink`** (M50). Amended from A2's `{}`: a candidate can hold
invites for several jobs, so the request names one.

```ts
interface ViResendMyLinkRequest { interviewId: string }
interface ViResendMyLinkResponse { ok: true; resendsRemaining: number }
```

Only when the caller's role claim is `candidate`, the Users doc is active, and
`candidateId == request.auth.uid` (`permission-denied` otherwise, without
saying whether the invite exists). Only while open. At most 3 per invite
(`resendsUsed`; `resource-exhausted` after). Same token rotation and email as
a reminder for an unopened invite (the candidate asked for it, so rotating
mid-session is their choice; `pendingAttempt` lets the new session finish an
interrupted upload), to the invite's `candidateEmail`. The response carries no
link.

### AC-10. `viSweepExpired`

As §6, plus: its reminders follow `viSendReminder` exactly (rotate for
`invited`/`opened`, no rotation and no link for `in-progress`), and share its
cap: none once `remindersSent >= 2`.
Expiry aborts unfinalized multipart uploads.

### AC-11. Rate limits and transactions (A11)

`attempts`, `rateWindow`, `resendsUsed` and `remindersSent` live on the
`VideoInterviews` doc and are only ever changed inside a transaction with the
check that reads them.

## Delta 2026-12-11 (Maina's decisions after Wave 2)

Amends the 2026-12-10 delta. **Where they disagree, this section wins.**
No type in `src/services/videoInterviewService.ts` changed; no `ViErrorCode`
was added.

### AC-12. D-size: an upload cap, checked on finalize

- `maxUploadBytes(maxSeconds) = ceil((maxSeconds + 5) x 2 x 1,596,000 / 8) + 1 MiB`,
  where `maxSeconds` is the already-extended cap (`extendSeconds`) and the
  `+ 5` is the AC-7 duration slack, added inside the function. 1,596,000 bps
  is the standard profile (1.5 Mbps video + 96 kbps audio), doubled. A
  120 s question allows **50,923,576 bytes** (48.6 MiB). The server copy is
  `functions/videoInterviewsLogic.js` and the client copy is
  `src/lib/videoInterviewPolicy.ts`; a unit test pins them equal.
- `viFinalizeAnswer` compares the `HeadObject` `ContentLength` with the cap.
  If the object is larger, the function deletes it and refuses with
  `400 tampered`, and the attempt stays unfinalized. As before, no object or
  0 bytes is `409 upload_missing`.
- Gap accepted: the cap is enforced only at finalize. An object whose
  finalize is never called stays in the bucket until the invite is cancelled
  or expires (both abort unfinalized multipart uploads, but neither deletes
  completed objects). Incomplete multipart parts are removed by R2's default
  7-day abort of incomplete uploads. A single-PUT URL also stays usable for
  its 900 s, including after finalize. **Narrowed and caught by AC-18 (VI3.0).**

### AC-13. D-mime: a retry may change mime

An A3 retry (`retryOfAttempt`) may use a different mime type than the
attempt it reissues, including a switch to or from audio-only. The usual
checks still apply: the mime must be on the allowlist (`400 invalid_mime`),
`audioOnly` must agree with the mime, and audio-only needs the kit's
`allowAudioOnly` (`400 invalid_request`). The reissue keeps the attempt
number and the original `startedAt`. It gets a new `objectKey` with the new
extension, and the attempt record takes the new `objectKey`, `mimeType`,
`audioOnly` and `lowBandwidth`. The previous multipart upload is aborted and
any object at the previous key is deleted, whether that upload was single or
multipart. This replaces the `409 retry_not_allowed` on a mime change.

Overwrite after finalize (VI3.0, see AC-18): a multipart answer cannot be
overwritten through its part URLs once `CompleteMultipartUpload` has run,
because the upload id no longer exists and R2 refuses every part PUT for it
(`NoSuchUpload`). So only the single-PUT path had an overwrite window, and
only it is narrowed; the playback ETag check covers both. Not tested
separately: VI-R2-2 already shows a part PUT on a finished upload id gets 404.

### AC-14. D-retry-count: only a retry that got data through counts

- A reissue counts against the two `uploadRetries` only when the previous
  upload got data into R2. For multipart, `ListParts` on the old upload id
  must find at least one part, or, once the upload is completed or gone, an
  object must exist at the old key. For a single PUT, `HeadObject` on the old
  key must find more than 0 bytes. If no data got through, the server
  reissues without incrementing.
- The probe runs before the transaction and before the old upload is
  aborted or deleted. It runs only for a retry the server is likely to allow
  (token, open status, rate window and `retryAllowed` all pass on a plain
  read), so it cannot be used to make R2 calls past the rate limit. The
  transaction trusts the probe only if the attempt record is still the
  upload that was probed. With no probe, a probe that failed, or a reissue
  in between, the retry counts.
- `uploadRetries` in `ViStartAnswerResponse`, on the attempt record and on
  the kept answer now means "counted reissues". `pendingAttempt` is
  unchanged: the latest attempt if it is unfinalized and has
  `uploadRetries < 2`. Free reissues are bounded only by the 8-per-minute
  rate limit.
- Finalize's race check (audit #2) now compares the whole upload (key,
  upload id, complete-token hash and `uploadRetries`), because an uncounted
  reissue can leave `uploadRetries` unchanged.

### AC-15. D-409: a repeat finalize of the last answer

Decided as built: a repeat `viFinalizeAnswer` after the interview is
`submitted` answers `409 already_submitted`. Only a repeat finalize while the
interview is still open gets `200` with the counts (audit #1).

### AC-16. D-view: playback is audited as `view`

`AuditAction` gains `'view'`. `viPlaybackUrl` writes one `AuditLog` entry with
action `view` for each URL it issues (AC-8). Before this change it used
`share`.

### AC-17. D-N1: only rotation turns a working token into a 401

`tokenHash` is written in exactly two places: on invite creation, and by
rotation (`viSendReminder`, `viResendMyLink` and the sweeper's reminders, all
through `rotateAndSend`, plus its rollback that restores the previous hash
when the email fails). Cancel, expiry, the sweeper's expiry and submission
never change `tokenHash`, so a token that worked keeps getting `409 cancelled`,
`410 expired` or `409 already_submitted`. It gets `401` only after a
rotation. Clients cannot write `VideoInterviews` (`allow write: if false`),
and no code deletes these documents.

## Delta 2026-12-11 (b): VI3.0, the single-PUT overwrite window

Prompt 14, Waves 3+4, item VI3.0. **Wins over AC-12's accepted gap.**

### AC-18. Single-PUT expiry and the playback ETag check

- `viStartAnswer` presigns a single PUT for `singlePutTtlSec(maxSeconds)` =
  `min(900, maxSeconds + 180)` seconds, where `maxSeconds` is the question's
  already-extended cap (`functions/videoInterviewsLogic.js`). The 180 s covers
  the think phase (the attempt is issued when the think timer starts; the
  longest think time is 120 s, 180 s extended) and the hand-off to the PUT.
  A 60 s question's URL lives 240 s, a 120 s one 300 s. Part URLs keep 900 s.
  Edge accepted: with a 120 s think time on extended time (180 s) and a
  full-length answer, the PUT starts at the very end of the window, as it
  can after an offline gap longer than the slack. If it arrives late R2
  answers 403. The upload driver does not retry a 403 by itself: the
  candidate's background row shows the upload error and "Try again", which
  asks `viStartAnswer` for the same attempt again with a fresh URL (free when
  no data got through, AC-14). Corrected after the Waves 3+4 audit; an
  earlier draft said the recorder reissues automatically.
- `viFinalizeAnswer` stores the object's `HeadObject` ETag on the kept answer
  (`VideoAnswer.etag`).
- `viPlaybackUrl` calls `HeadObject` before presigning. If the ETag differs
  from the stored one it writes an `AuditLog` entry (action `view`, detail
  "Playback refused ... the recording changed after submission") and refuses
  with `failed-precondition` and the message `answer changed after
  submission`. If the object is gone (deleted, for example by a future
  retention rule, which is not evidence of tampering) it writes "Playback
  refused ... the recording is no longer in storage" and refuses with
  `not-found`, `recording not found`. No URL is issued either way. An answer
  with no stored ETag (finalized before VI3.0; none exist outside the dev
  emulator) is played without the check and without the `HeadObject` call.
- Tests: `tests/videoInterviewsLogic.test.ts` "VI3.0" (expiry maths, the
  integrity decision); `tests/vi-functions.test.ts` INT-4 attempts (expiry
  240 s) and VI-R2-7 (real R2: finalize, control playback, overwrite through
  the same URL, refusal, one audit entry).

## Delta 2026-12-11 (c): Maina's decisions on Waves 3+4

Decided by Maina 2026-12-11 after the Waves 3+4 report. **Wins over every
earlier section.**

### AC-19. Partial interviews (D-partial)

Before this, an interview was submitted only when every question had an
answer, so a candidate who used up the attempts on one question left the rest
unseen until the sweeper expired it.

- New token endpoint **`viSkipQuestion`**: `POST`, `Authorization: Bearer
  <token>`, body `{ questionId }`. In one transaction it runs the same gate as
  `viStartAnswer` and `viFinalizeAnswer`: 401 unauthorized, 409 cancelled,
  410 expired (and marks the invite expired), 409 already_submitted. Then:
  - 400 `unknown_question` if the question is not in the kit.
  - **409 `attempts_remaining`** (a new `ViErrorCode`) while the server has
    issued fewer attempts than `attemptsAllowed`. The server's count decides,
    never the client's. A question with attempts left must be recorded.
  - Answered already, or already marked: 200 with the counts, no change.
  - Otherwise the id is appended to `VideoInterviews.notAnsweredQuestionIds`.
    Any multipart upload still open for that question is aborted afterwards.
- Completion rule (`completionState`): the interview is submitted when every
  kit question is **answered or marked not answered**. The submit is the same
  `viFinalizeAnswer` already did (`writeSubmission`): status `submitted`,
  `submittedAt`, the linked `Interviews/{id}`, the application history entry,
  and the candidate and inviter notifications (hence the confirmation email).
  A partial submit says so: the history comment and the inviter's notice add
  "(partial, 4 of 5 answered)".
- `viFinalizeAnswer` applies the same rule. A finalize for a question that
  was marked removes the mark, because an answer beats a mark.
- Both responses are `{ ok, answeredCount, totalQuestions, allAnswered,
  submitted }`. `submitted` is new: true when this call submitted.
  `allAnswered` keeps its literal meaning.
- `viSession` `progress[]` gains `notAnswered: boolean`.
- A submit where every question is marked and none answered is allowed. It
  can only happen if every attempt on every question failed; it shows the
  recruiter "Partial, 0 of n answered" instead of expiring silently.
- Staff: a submitted interview with a marked question shows "Partial, N of M
  answered" (StatusBadge `partial`) in the tracker and review header. The
  question reads "Not answered" and cannot be played or scored. The compare
  grid counts who did not answer.
- Scoring: `viSubmitScore` refuses a per-question score for a marked
  question (invalid-argument). The roll-up covers answered questions only.
- Recorder: a second oversize on an attempt that still has a fresh attempt
  unissued now offers "Record again" on that fresh attempt (low-bandwidth
  kept), not "contact the recruiter". Without this the candidate would reach
  a question that cannot be recorded and cannot be skipped either. With no
  attempt left it ends the question as before, and Continue calls
  `viSkipQuestion`.
- Not changed: the sweeper still expires an interview that is open at its
  deadline, answers or not.

### AC-20. Draft recommendation (D-draft)

- `ViSubmitScoreRequest.recommendationChosen?: boolean`, default true. A
  draft saved before the reviewer chose still sends `recommendation:
  'on-hold'` (the field is required) with `recommendationChosen: false`.
- The staff/review entry stores `recommendationChosen`. The review page
  shows an entry with `false` as no recommendation chosen, so the "On hold"
  placeholder is never preselected.
- `submit: true` with `recommendationChosen: false` is refused
  (invalid-argument "Choose a recommendation before submitting."). The UI
  cannot send it, and the server refuses it anyway.

### D-score. Roll-up

The overall score on the scorecard is `round((mean - 1) / 4 x 100)` of the
1-5 question scores (`src/lib/videoReview.ts` `overallFromPerQuestion`). All
1s give 0, all 3s give 50 and all 5s give 100. It replaces `mean x 20`, which
put the floor at 20 and the middle at 60. The server still only range-checks
`overall` (0-100). Scores submitted before the change keep their old value.

### Accepted as is (no change)

- No poster frames in the compare grid. A card shows the candidate, the
  duration and (via the selector) the question. The video URL is requested,
  and audited, only on play.
- The single-PUT expiry edge with extended think time (AC-18): "Try again"
  reissues the same attempt at no cost.
- Answers finalized before VI3.0 (dev data only) play without the ETag check.

Tests:
- `tests/videoInterviewsLogic.test.ts`: VI-PARTIAL and VI-DRAFT.
- `tests/videoReview.test.ts`: the D-score roll-up and VI-PARTIAL labels.
- `tests/videoRecorder.recorder.test.ts`: VI-SIZE-6.
- `tests/vi-functions.test.ts` VI-PARTIAL: `attempts_remaining`; mark with
  questions still open; the partial submit with its Interview, history and
  notices; scoring and the draft flag.
- `tests/flows-vi`: the candidate's Continue submits as partial; the badge,
  "Not answered" and the roll-up; the draft reopens unchosen.

## Delta 2026-12-11 (d): Wave 5

Prompt 15, Wave 5. **Wins over every earlier section**, including AC-19's
"Not changed: the sweeper still expires an interview that is open at its
deadline".

### AC-21. Expiry with recorded answers (VI5.0, Maina 2026-12-11: submit as partial)

- At the deadline an open invite (`invited`, `opened`, `in-progress`) with
  **at least one kept answer** is submitted as partial instead of expired
  (`expiryDecision`, `functions/videoInterviewsLogic.js`). Every kit question
  without an answer joins `notAnsweredQuestionIds` (an earlier mark is kept,
  never duplicated), and the doc gets `expiredBeforeFinishing: true`.
- The submission is `writeSubmission`, the path `viSkipQuestion` and
  `viFinalizeAnswer` use: status `submitted`, `submittedAt`, the linked
  `Interviews/{id}` (DM-5, with `staff/details.questions`), the
  application's "Video interview submitted (partial: expired before
  finishing, 3 of 5 answered)" history entry, and the two notices. The
  inviter's notice carries the same label. The candidate's notice reads
  "The deadline for your video interview for {job} has passed. The 3 of 5
  answers you recorded have been sent to the hiring team." (not "Thank you
  ... submitted", which they did not do).
- An invite with **no** answer expires exactly as before (status
  `expired`, the inviter's "Video interviews expired" digest, no Interview).
- Either way, every unfinalized multipart upload is aborted afterwards.
- One helper, `expireOrSubmitPartial`, decides for **every** path that finds
  an open invite past its deadline: the sweeper, and `viSession`,
  `viStartAnswer`, `viFinalizeAnswer` (via `expireOne` before R2, and
  inside its commit transaction when the deadline passes after the
  pre-check: that late answer is not kept, its object is deleted) and
  `viSkipQuestion`. Without that, an invite would be submitted or lost
  depending on whether the candidate reopened the link before the hourly
  sweep. The token endpoint still answers `410 expired` to that call; a
  later `viSession` returns the submitted payload (the completion screen).
- Every path audits each one in the same transaction (`status-change`):
  "Expired: ..." or "Submitted at the deadline: ..., N of M answered", as
  `system:vi-sweeper` from the sweep and `system:vi-deadline` from a token
  endpoint (wave-auditor #4). The sweeper's result gains `submittedPartial: string[]`, and the
  log line "N submitted as partial".
- Staff badge: "Partial: expired before finishing, 3 of 5 answered"
  (`partialLabel` on both sides, with the flag). The candidate dashboard
  shows "Submitted (not every question was recorded)".
- Tests: `tests/videoInterviewsLogic.test.ts` "VI5.0" (selection);
  `tests/videoReview.test.ts` "VI5.0" (label); `tests/vi-functions.test.ts`
  "INT-2 / VI5.0" (sweeper, both branches; reopened after the deadline) and
  VI-R2-8 (real R2: the open multipart upload is aborted), plus
  viStartAnswer, viSkipQuestion and the finalize commit past the deadline.
- `viResendMyLink` (wave-auditor #6): a failed email answers the candidate
  "We could not email your link just now. Please try again later, or
  contact the recruiter."; the cause (SMTP code, `MAIL_ENABLED`) stays in
  the AuditLog entry and the function log, for staff.

## Delta 2026-12-11b: VER-1, free restarts counted for reviewers

Not the same as "Delta 2026-12-11 (b)" (VI3.0) above. Maina, 2026-12-11,
closing `09-verification-2026-12.md` VER-1 with option (b). **Wins over
AC-14** where they differ. No new function, endpoint or rule.

### AC-22. A restart is free, counted, and shown to reviewers

- A **restart** is a reissue of an issued, unfinalized attempt
  (`retryOfAttempt`, the A3 path) whose earlier upload got **no** data into
  R2 (AC-14's probe found none): the candidate closed the page or lost the
  connection before any bytes landed, reopened the link and recorded that
  take again. It stays free: it never uses a take (`attemptsAllowed`) or an
  upload retry (`uploadRetries`), so a dropped mobile connection never
  costs a question.
- This is the only path that lets a reopened session record the same take
  again. A start without `retryOfAttempt` issues the next attempt and uses a
  take, as before.
- `viStartAnswer` increments `restartCount` on that attempt record, once per
  restart, in the same transaction as the reissue (`reissuedAttempt`,
  `functions/videoInterviewsLogic.js`). Every reissue is counted exactly
  once: in `uploadRetries` when data had landed (or the probe could not
  tell, AC-14 fails closed), otherwise in `restartCount`. Never both, never
  neither. A new attempt record starts at `restartCount: 0`.
- `restartCount` joins the fields the transaction compares before trusting
  the probe (`sameUpload`), so a restart between the probe and the
  transaction is not mistaken for the probed upload.
- `viFinalizeAnswer` copies onto the kept answer `restarts: number`, the sum
  of `restartCount` over every attempt of that question (`answerRestarts`).
  A restarted take that was then retaken still shows. Records and answers
  written before this delta have no field; both read as 0.
- **Never sent to the candidate.** `viSession`, `ViStartAnswerResponse`,
  `ViFinalizeAnswerResponse` and every candidate-facing screen leave it out:
  it does not affect them. (The candidate can still read their own
  `VideoInterviews` document under M43, which DM-2 already accepts for
  `uploadRetries` and the attempts bookkeeping.)
- **Reviewers** see "Answer re-sent or restarted N time(s) before
  submitting" when N > 0, never at 0: an integrity badge on the review
  player with the tooltip "The candidate's answer was sent again, or started
  again before it was saved — for example after a dropped connection or
  closing the page. This is allowed and doesn't use up a take.", a line on
  the compare grid card (same tooltip), and the
  question's line in the printed report (`restartLabel`, `RESTART_TIP`,
  `src/lib/videoReview.ts`). Worded as
  "re-sent or restarted" (Maina, 2026-12-11, VER-1 audit #1): the server
  sees only that no bytes of the earlier upload were in R2, so a single PUT
  that dropped and was sent again from the same tab with the same recording
  also counts here, and it cannot tell that apart from a new take.
- Tests: `tests/videoInterviewsLogic.test.ts` "VI-1 (VER-1)" (counting,
  probe trust, the sum); `tests/vi-functions.test.ts` "VI-1 (VER-1)" (real
  R2: abandoned once is 1, twice is 2, an upload retry after data landed is
  `uploadRetries: 1, restarts: 0`, none is 0; the session leak check covers
  `restart`); `tests/videoReview.test.ts` and
  `tests/printInterviewReport.test.ts` "VER-1" (wording, nothing at 0);
  `tests/flows/video-interviews.spec.ts` "VI-4 (VER-1)" (badge, tooltip,
  compare card, nothing for an answer without the field).
