# Video Interviews — Data Model

Frozen by `vi-architect` in Wave 0. Changes after that go through the architect, not around it.

## 1. Firestore

### `VideoKits/{kitId}`

Reusable question set. Created by admin or recruiter, attachable to any job.

```ts
interface VideoQuestion {
  id: string;                 // nanoid-ish, stable, used as the R2 path segment
  order: number;
  text: string;               // shown to the candidate
  guidance?: string;          // optional hint shown to the candidate
  rubric?: string;            // shown ONLY to reviewers, never sent to /vi/:token
  thinkSeconds: number;       // default 30, range 0-120
  maxSeconds: number;         // default 120, range 30-300
  attemptsAllowed: number;    // default 1, range 1-3
}

interface VideoKit {
  id: string;
  title: string;
  description?: string;
  jobId?: string | null;      // null = org-wide template
  questions: VideoQuestion[];
  practiceEnabled: boolean;   // default true
  allowAudioOnly: boolean;    // default true
  retentionDays: number;      // default 365
  createdBy: { id: string; name: string };
  createdAt: Timestamp;
  updatedAt: Timestamp;
  archived: boolean;
}
```

### `VideoInterviews/{interviewId}`

One document per invited candidate. **Written only by Cloud Functions.**

```ts
type VideoInterviewStatus =
  | 'invited' | 'opened' | 'in-progress' | 'submitted' | 'expired' | 'cancelled';

interface VideoAnswer {
  questionId: string;
  attempt: number;            // 1-based, the attempt that was kept
  objectKey: string;          // R2 key, see section 2
  mimeType: string;           // exactly what MediaRecorder produced
  durationSec: number;        // client-reported, cross-checked against server window
  sizeBytes: number;
  audioOnly: boolean;
  lowBandwidth: boolean;
  startedAt: Timestamp;       // SERVER stamped when the upload URL was issued
  submittedAt: Timestamp;     // SERVER stamped on finalize
  blurEvents: number;         // window blur count during this recording
  transcript?: string | null; // reserved, always null this session
}

interface VideoInterview {
  id: string;
  applicationId: string;
  candidateId: string;
  candidateName: string;
  candidateEmail: string;
  jobId: string;
  jobTitle: string;
  kitId: string;
  kitSnapshot: VideoQuestion[]; // frozen copy; editing the kit never changes a sent invite
  tokenHash: string;            // SHA-256 hex of the raw token. Raw token is NEVER stored.
  status: VideoInterviewStatus;
  extendedTime: boolean;        // 1.5x accommodation
  answers: VideoAnswer[];
  scores: {                     // mirrors PanelScore in interviewService
    panelistId: string;
    panelistName: string;
    perQuestion: { questionId: string; score: number; comments: string }[];
    overall: number;            // 0-100
    recommendation: 'recommended' | 'not-recommended' | 'on-hold';
    submitted: boolean;         // hidden from other panelists until true
    recordedAt: Timestamp;
  }[];
  userAgent?: string;
  invitedAt: Timestamp;
  openedAt?: Timestamp | null;
  submittedAt?: Timestamp | null;
  expiresAt: Timestamp;
  remindersSent: number;
  createdBy: { id: string; name: string };
  updatedAt: Timestamp;
}
```

**Why `kitSnapshot`:** editing a kit after invites go out must not change what an in-flight candidate sees, and must not orphan already-recorded answers. Snapshot on invite, always.

### Indexes to add to `firestore.indexes.json`

- `VideoInterviews`: `jobId` ASC + `status` ASC + `invitedAt` DESC
- `VideoInterviews`: `candidateId` ASC + `invitedAt` DESC
- `VideoInterviews`: `status` ASC + `expiresAt` ASC  (for the sweeper)
- `VideoKits`: `archived` ASC + `updatedAt` DESC

## 2. Cloudflare R2

Bucket: `autumhire-vi` (create a separate `autumhire-vi-dev` for development).

Key layout:

```
vi/{interviewId}/{questionId}/a{attempt}.{ext}
```

Example: `vi/8kQ2xN/q_intro/a1.webm`

Rules:
- `ext` derives from the mime type: `webm` or `mp4` for video, `webm` or `m4a` for audio-only.
- Superseded attempts are **not** deleted immediately; an R2 lifecycle rule removes objects older than `retentionDays`. Keeping them costs nothing meaningful and protects against a finalize that half-failed.
- The bucket is **private**. No public bucket, no public custom domain. Every read is a signed GET.
- CORS on the bucket allows `PUT` and `POST` from the app origins with `Content-Type` and `x-amz-*` headers. Nothing else.

Suggested CORS:

```json
[{
  "AllowedOrigins": ["https://<your-domain>", "http://localhost:5173"],
  "AllowedMethods": ["PUT", "POST", "GET", "HEAD"],
  "AllowedHeaders": ["content-type", "x-amz-*"],
  "ExposeHeaders": ["ETag"],
  "MaxAgeSeconds": 3600
}]
```

`ExposeHeaders: ["ETag"]` is required or multipart uploads cannot read the part ETags and will fail silently.

## 3. Security rules

Append to `firestore.rules` inside the existing `match /databases/{database}/documents` block, reusing the existing `isStaff()` and `isAdmin()` helpers.

```
    // Reusable video interview question sets.
    match /VideoKits/{kitId} {
      allow read: if isStaff();
      allow create, update: if isStaff();
      allow delete: if isAdmin();
    }

    // Video interview invites. Written ONLY by Cloud Functions via the Admin
    // SDK, which bypasses these rules. Clients read; they never write.
    // Candidates authorise with an opaque token over HTTPS, not with Auth,
    // so the public recording flow does not read this collection directly.
    match /VideoInterviews/{id} {
      allow read: if isStaff()
        || (isSignedIn() && resource.data.candidateId == request.auth.uid);
      allow write: if false;
    }
```

Note what this buys: a candidate who is signed in can see their own invite in their dashboard, but cannot forge a submission, change a timestamp, or read another candidate's answers. A staff member can read everything but cannot fabricate an answer, because the write path is server-only.

Nothing changes in `storage.rules` — video does not live in Firebase Storage.

## 4. Extension to the existing `Interview` type

In `src/services/interviewService.ts`:

```ts
export type InterviewMode = 'in-person' | 'video' | 'phone' | 'async-video';
```

Add an optional `videoInterviewId?: string` to `Interview`. When a video interview is scored and closed out, create or update the matching `Interviews` document so the existing reports, timelines and `printInterviewReport.ts` pick it up with no other change. Do not duplicate the score data; reference it.

## 5. Application status

Reuse the existing pipeline rather than adding a stage. On invite, append a timeline entry to the application ("Video interview invited"). On submission, another ("Video interview submitted"). Status moves to `interview` on invite, as `scheduleInterview` already does.

---

## Delta 2026-12-10 (Wave 0)

Written by Wave 0. It records `08-resume-brief.md` §3 (A1-A12) as amended by
§6 of that brief (D1-D6, from prompt 11). **Where this section and the text
above disagree, this section wins.** The types are in
`src/services/videoInterviewService.ts`; later waves import them and never
redefine them. Pure limits and helpers are in `src/lib/videoInterviewPolicy.ts`.

### DM-1. Security rules (D2, replaces §3)

The rules follow the SEC-3 matrix (`docs/sec-3-permission-matrix.md` §3, rows
M41-M50), using the existing helpers, not `isStaff()` alone:

```
match /VideoKits/{kitId} {
  allow read: if isStaff();                       // M41 read
  allow create, update: if isRecruiterOrAdmin();  // M41
  allow delete: if isAdmin();                     // M42
}
match /VideoInterviews/{id} {
  allow read: if isRecruiterOrAdmin()             // M43
    || inScope(resource.data.jobId)
    || (isActive() && resource.data.candidateId == request.auth.uid);
  allow write: if false;                          // M44: Cloud Functions only
  match /staff/{docId} {                          // DM-2
    allow read: if isRecruiterOrAdmin()
      || inScope(get(/databases/$(database)/documents/VideoInterviews/$(id)).data.jobId);
    allow write: if false;
  }
}
```

A hiring manager's list query must constrain `jobId` with `==` (as on
Applications), or the rules cannot prove `inScope` and refuse the whole query.
A candidate's list query must constrain `candidateId == uid`.
`isActive()` replaces `isSignedIn()` in the candidate clause, so a deactivated
account reads nothing.

### DM-2. Reviewer-only data moves off the parent (Wave 0 decision)

D2 lets the candidate read their own `VideoInterviews` doc (for the dashboard
card). With the §1 shape that read would also return every rubric (in
`kitSnapshot`) and every reviewer's scorecard (`scores`), the same leak the
`Interviews` collection closed in G6/I3.0 by moving scores and questions to
subcollections. So:

- `kitSnapshot` on the parent is `VideoQuestionSnapshot[]` (a `VideoQuestion`
  without `rubric`).
- `VideoInterviews/{id}/staff/review` holds `{ rubrics: Record<questionId, string>, scores: VideoScoreEntry[], updatedAt }`.
  Written by the invite function (rubrics) and `viSubmitScore` (scores), read
  by recruiters, admins and in-scope HMs. No client writes.
- The parent has no `scores` field. `06-acceptance-criteria.md`'s
  "`VideoInterviews.scores`" means `staff/review.scores`.

A12 still stands: one reviewer's scores are hidden from another reviewer by the
UI, not the rules.

Accepted (audit #12): the parent still carries the candidate's own
bookkeeping, which they can therefore read: `answers[].blurEvents` and
`uploadRetries` (shown to reviewers), `attempts`, `rateWindow` and
`tokenHash` (a SHA-256 of their own token; useless without the token).
Nothing written by a reviewer is on the parent. If the client does not want
candidates to see their own tab-switch counts, move `blurEvents` to
`staff/review` in Wave 1.

### DM-3. Fields added to `VideoInterview` (A2, A3, A11, D3)

| Field | Type | Why |
|---|---|---|
| `practiceEnabled`, `allowAudioOnly` | boolean | Copied from the kit on invite, so `viSession` never reads the (editable, deletable) kit |
| `resendsUsed` | number | A2 `viResendMyLink`, at most 3 per invite |
| `cancelledAt`, `cancelledBy` | Timestamp, `{id,name}` | A2 `viCancelInvite` |
| `linkedInterviewId` | string \| null | D3: set on submission; equals this doc's id |
| `attempts` | `VideoAttemptRecord[]` | A11: every attempt the server issued (finalized or not): `questionId, attempt, objectKey, mimeType, audioOnly, lowBandwidth, multipart, uploadId, completeTokenHash, startedAt, uploadRetries, finalized`. `attemptsUsed` for a question is its highest `attempt` |
| `rateWindow` | `{ windowStart, count }` \| null | A11: `viStartAnswer`'s 8-per-minute limit, updated in the same transaction |
| `scores` | removed | DM-2 |

`VideoAnswer` gains `uploadRetries: number` (A3), and its `sizeBytes` is the
server's `HeadObject` size. `VideoScoreEntry` (the old inline `scores[]` item)
gains an overall `comments: string`; `perQuestion[].score` is 1-5 (the
five-button scorecard in 05), `overall` is 0-100 (the `Interviews` scale).

`tokenHash` is replaced on every reminder and resend (A2): a new token is
minted and the old link stops working.

### DM-4. Raw token never in Firestore (A1)

The invite link (`${APP_BASE_URL}/vi/${token}`) goes out by `sendMail` from
the function. It is never written to `Notifications` (which is stored, and is
the email outbox), to `AuditLog`, to `VideoInterviews` or anywhere else. The
in-app notification reads "We've emailed you a link to your video interview
for {job}" and carries no link. Wave 1 check: grep `functions/` for a
Firestore write whose value contains `/vi/`; there must be none.

### DM-5. Linking to `Interviews` (D3, replaces A5 and §4)

On final submission `viFinalizeAnswer` writes `Interviews/{videoInterviewId}`
in the I2/I3 shape:

| Field | Value |
|---|---|
| `applicationId`, `jobId`, `jobTitle`, `candidateId`, `candidateName`, `candidateEmail` | from the invite |
| `mode` | `'async-video'` |
| `videoInterviewId` | the invite's id (same as the doc id) |
| `status` | `'completed'` (never in the candidate's "upcoming" list, which filters on `scheduled`) |
| `scheduledAt` | submission time, ISO |
| `durationMinutes` | sum of the kept answers' `durationSec`, rounded up to minutes, at least 1 (`videoInterviewDurationMinutes`) |
| `candidateResponse` | `'confirmed'` |
| `scheduledById` / `scheduledByName` | the inviter (`createdBy`) |
| `panel` / `panelIds` | `[inviter]` / `[inviter.id]` |
| `locationOrLink`, `candidateInstructions`, `declineReason` | `''` |
| `createdAt`, `updatedAt` | server time |

The kit's question texts go to `Interviews/{id}/staff/details` as `questions`,
never to the parent (I3.0; the rules refuse them on the parent for clients,
and the server keeps the same shape). No scores are copied.

When `viSubmitScore` is called with `submit: true` it, in one transaction:
adds the caller to the linked Interview's `panel` and `panelIds` if absent,
writes `Interviews/{id}/scores/{uid}` as `{ panelistId, panelistName, score: overall, comments, recordedAt }`,
and stores the scorecard in `staff/review`. The existing UI and the existing
score rule (M26, active panel) then agree with what the server wrote. `result`
stays with the existing complete-interview flow. Creating the Interview with
`candidateResponse: 'confirmed'` does not fire `notifyInterviewResponse`
(that trigger is `onDocumentUpdated`).

If the inviter is an HM later removed from the job, the panel still names
them; that is the same as a scheduled interview today.

**Known gap (audit #3), decision needed before Wave 5.** D3 creates the
Interview already `completed` and leaves `result` to "the existing
complete-interview flow", but that flow only renders for a `scheduled`
interview (`InterviewsPage.tsx`, the manage dialog's complete form). As
written, nobody can record a verdict on a video interview: it shows
"Result: -" and `printInterviewReport` prints "pending". Recommended: Wave 5
(owner of `InterviewsPage.tsx`) adds "Record result" for a `completed`
`async-video` interview with no `result`, for recruiters and admins, writing
`staff/details.result` (and `notes`). The current rules already allow that for
recruiters and admins (Interviews `staff/{docId}` update,
`isRecruiterOrAdmin()`); an HM on the panel would need M22 extended, so the
recommendation leaves HMs out. Creating the Interview as `scheduled` instead
is not an option: the candidate dashboard would show it as an upcoming
interview.

### DM-6. `InterviewMode` (D4, replaces §4's type line)

`InterviewMode` lives in `src/lib/interviewScheduling.ts`; `Interview.mode`
in `interviewService.ts` repeats the union. Both gain `'async-video'`, labelled
"Video interview (recorded)" in `INTERVIEW_MODE_LABELS` and the candidate
dashboard's map. `Interview` gains `videoInterviewId?: string`. The
scheduler's mode picker on `InterviewsPage` does not offer `'async-video'`
(only the video flow creates one; `tests/interviewScheduling.test.ts` pins it).

**Left for Wave 5 (audit #11; D4 forbade these edits in Wave 0).** Three
displays branch on `mode` without the compiler catching the new value: the
`InterviewsPage.tsx` list (an `async-video` interview shows as "In-Person"
with a map pin), `CandidateDetail.tsx`'s interview line and
`printInterviewReport.ts`'s Mode row (both print the raw `async-video`).
Wave 5 switches all three to `INTERVIEW_MODE_LABELS`.

### DM-7. Application status (D6, A9, refines §5)

Eligibility is by stored key, never the label: any application that is not
archived and not in `hired`, `regretted`, `rejected` or `withdrawn`
(`VI_TERMINAL_APPLICATION_STATUSES`, `isVideoInviteEligible`). `'applied'`
(shown "New") is eligible. The server keeps the same list.

Timeline entries are written server-side as `statusHistory` entries
(`status, byId, byName, comment, at`):
- On invite: status `interview`, comment "Video interview invited", unless the
  application is already at `interview` or later (`interview`, `offer`).
- On submission: current status kept, comment "Video interview submitted".

### DM-8. Indexes (adds one to §1)

The four in §1, plus `VideoInterviews`: `jobId` ASC + `invitedAt` DESC, for
the tracker's per-job list without a status filter
(`listVideoInterviewsForJob`). The sweeper's `status in [...]` + `expiresAt`
query uses the `status` + `expiresAt` index.

### DM-9. Kit limits (not in §1)

`src/lib/videoInterviewPolicy.ts` `VI_LIMITS`: 1-20 questions, title up to
120 characters, question text 1000, guidance 1000, rubric 2000,
`retentionDays` 30-730 (default 365). Question ids match
`[A-Za-z0-9_-]{1,40}` (they are R2 path segments). The service refuses to
write a kit that fails `validateVideoKit`.

### DM-10. Audit entities

Kit writes are audited in the same batch as the write (`auditEntryFields`),
entity `VideoKit`. The functions audit with entity `VideoInterview` (invite,
cancel, remind, resend, score, playback). Recruiters, admins and in-scope
HMs who play a video are audited each time a URL is issued.

### DM-11. Real bucket names (settled 2026-12-10, replaces §2 and 08 §1)

The R2 buckets are `autumhire-v1` (production, `functions/.env.autumhire2-4a087`)
and `autumhire-v1-dev` (development and the emulator, `functions/.env.local`).
The `autumhire-vi` / `autumhire-vi-dev` names in §2 and `08-resume-brief.md` §1
are wrong. Account id `447923646e85aa6101e742721845f82b` (not a secret).

## Delta 2026-12-11 (c): partial interviews and draft recommendations

See 03 "Delta 2026-12-11 (c)". Both fields are written only by Cloud
Functions; no rule change.

- `VideoInterviews/{id}.notAnsweredQuestionIds?: string[]` (AC-19): the
  questions the candidate used every attempt on and moved past, via
  `viSkipQuestion`. Absent on older documents. A question with an answer is
  never counted as not answered.
- `VideoInterviews/{id}/staff/review` `scores[].recommendationChosen?: boolean`
  (AC-20): false on a draft whose `recommendation` is only the required
  placeholder. Absent on entries written before 2026-12-11; read as chosen.

## Delta 2026-12-11 (d): Wave 5

See 03 "Delta 2026-12-11 (d)". Written only by Cloud Functions; no rule
change for this field.

- `VideoInterviews/{id}.expiredBeforeFinishing?: true` (AC-21, VI5.0): the
  invite reached its deadline with at least one answer and was submitted as
  partial, every unanswered question in `notAnsweredQuestionIds`. Absent on
  every other document.
- DM-5's known gap (audit #3) is closed by VI5.5 (Maina, 2026-12-10):
  "Record result" on a completed `async-video` Interview writes
  `staff/details.result` and `notes` (`recordVideoInterviewResult`,
  audited), for recruiters, admins **and** a hiring manager on that
  interview's panel. Rule: SEC-3 matrix M51, `hmRecordingVideoResult()` in
  the Interviews `staff/{docId}` block (firestore.rules); live interviews
  are unchanged (M22).

## Delta 2026-12-11b: VER-1 restarts

See 03 "Delta 2026-12-11b" (AC-22). Written only by Cloud Functions; no rule
change. Types in `src/services/videoInterviewService.ts`.

- `VideoAttemptRecord.restartCount?: number`: reissues of this attempt whose
  earlier upload got no data into R2 (free restarts). 0 on a new record;
  absent on records written before 2026-12-11b, read as 0.
- `VideoAnswer.restarts?: number`: copied at finalize, the sum of
  `restartCount` over every attempt of the question. Shown to reviewers
  (badge, compare card, printed report) when above 0; never returned by
  `viSession`. Absent on answers saved before 2026-12-11b, read as 0.
