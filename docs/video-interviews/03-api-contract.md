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
