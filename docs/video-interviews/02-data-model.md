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
