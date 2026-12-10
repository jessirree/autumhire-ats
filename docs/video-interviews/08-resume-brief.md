# Video Interviews — Resume Brief (Dec 2026)

Written 2026-12-07. Picks the async video interview build back up. Read it alongside
`07-master-prompt.md`, which still describes the overall run. Where the two disagree,
**this brief wins**: section 3 lists the corrections.

---

## 0. Where things stand

| Item | State |
|---|---|
| Specs `00` to `07` in `docs/video-interviews/` | Present and still accurate, apart from the gaps in section 3 |
| `vi-*` subagents in `.claude/agents/` | All seven are installed. `vi-integrator.md` there is an **older copy** (3.9 KB, against 4.4 KB in `docs/video-interviews/agents/`). Re-run the install step before Wave 5 |
| Code | **None yet.** No `videoInterviewService.ts`, no `src/lib/videoRecorder/`, no `functions/videoInterviews.js`, no `/vi` route, no rules block |
| R2 in the repo | Nothing. No env key names, no SDK dependency, no CORS file |
| R2 on Cloudflare | Started by Maina. How far it got is unconfirmed (see section 1) |
| Branch | `feat/c`, shared with two other workstreams (section 2) |
| Typecheck baseline | `npx tsc --noEmit -p tsconfig.app.json` exits 0 on the current tree (checked 2026-12-07) |

---

## 1. Cloudflare and Firebase steps (Maina, by hand)

Claude Code can't do these. Do steps 1 to 5 before Wave 1 runs. Step 6 can wait until
the functions exist.

1. **Buckets.** You need `autumhire-vi` (production) and `autumhire-vi-dev` (local work),
   both **private**, with no public domain. If you've already created buckets under
   other names, keep them and use those names everywhere below.
2. **CORS.** Set this on both buckets (bucket › Settings › CORS policy):
   ```json
   [{
     "AllowedOrigins": ["https://YOUR-PRODUCTION-DOMAIN", "http://localhost:5173", "http://localhost:4173"],
     "AllowedMethods": ["PUT", "POST", "GET", "HEAD"],
     "AllowedHeaders": ["content-type", "x-amz-*"],
     "ExposeHeaders": ["ETag"],
     "MaxAgeSeconds": 3600
   }]
   ```
   `4173` is the `vite preview` port that the Playwright flow suite runs against. Without
   `ExposeHeaders: ["ETag"]`, multipart uploads fail without any error.
3. **API token.** Under R2 › Manage API tokens, create one with **Object Read & Write**,
   limited to those two buckets. Save the Access Key ID and the Secret. Cloudflare shows
   the secret only once. **Never paste either one into a chat or a file in the repo.**
4. **Account ID.** Copy it from the R2 overview page. It isn't secret, but it doesn't
   belong in `VITE_*` either.
5. **Secrets.** Run these from the repo root. They prompt for each value, so nothing
   lands in the shell history:
   ```
   firebase functions:secrets:set R2_ACCESS_KEY_ID
   firebase functions:secrets:set R2_SECRET_ACCESS_KEY
   ```
   For the emulator, the same two values go in `functions/.secret.local`. That file is
   **not** covered by today's `functions/.gitignore` (which only ignores `.env.*`), so
   wait until Wave 1 has added it to the ignore list. Then create it with:
   ```
   R2_ACCESS_KEY_ID=...
   R2_SECRET_ACCESS_KEY=...
   ```
6. **Non-secret config.** This follows the same pattern as SMTP (section 3, A8). Add these
   to `functions/.env.autumhire2-4a087`:
   ```
   R2_ACCOUNT_ID=<account id>
   R2_BUCKET=autumhire-vi
   VI_COMPANY_NAME=Autumhire
   VI_ALLOWED_ORIGINS=https://YOUR-PRODUCTION-DOMAIN
   ```
   Invite links use `APP_BASE_URL`, which the email setup already put in these
   files; there is no `VI_APP_BASE_URL` (§6 D5).
   Then add these to `functions/.env.local`, which only the emulator reads:
   ```
   R2_BUCKET=autumhire-vi-dev
   VI_ALLOWED_ORIGINS=http://localhost:5173,http://localhost:4173
   ```

---

## 2. Working alongside the other two workstreams

Two other streams are editing this same folder on `feat/c`. One is closing requirement
rows through Phase 5. The other is building the client's change list, which includes
interview scheduling, panel invites, bulk interview invites and the rename of
**"applied" to "new"**.

Rules for every wave below:

- Run `git status` before committing. Stage **explicit paths only** (`git add <path> ...`),
  never `git add -A` or `git add .`. Commit once per wave.
- New files stay inside the video module paths in `00-orchestration-plan.md` §5.
- These files are **shared**: `src/App.tsx`, `src/components/ats/AppSidebar.tsx`,
  `src/services/interviewService.ts`, `src/pages/candidate/CandidateDashboard.tsx`,
  `src/pages/recruiter/ApplicationsPage.tsx`, `src/pages/hiring-manager/ShortlistingPage.tsx`,
  `src/pages/recruiter/InterviewsPage.tsx`, `firestore.rules`, `firestore.indexes.json`.
  In these, make only the additive edits listed, re-read the file right before editing
  it, and don't reformat anything.
- **Never hardcode the `'applied'` status.** Decide eligibility by excluding terminal
  statuses (`hired`, `regretted`, `rejected`, `withdrawn`), so the rename doesn't break
  the video code.
- The video invite is **not** the scheduled-interview invite. Keep it in its own dialog
  component (`src/pages/recruiter/videoInterview/InviteDialog.tsx`), opened by its own
  button. Don't merge it into the scheduling flow the other stream is building.

---

## 3. Corrections to the frozen spec

Each of these is a real gap found by reading the spec against the current code. Wave 0
writes them into `02-data-model.md` / `03-api-contract.md` as a dated delta section, so
every later agent sees them.

**A1. The raw token must never pass through `Notifications`.** `functions/outbox.js` emails
whatever is in a `Notifications` doc, and that collection is stored in Firestore. If the
invite link goes into a notification body, the raw token gets persisted, which breaks
hard rule 3 in CLAUDE.md. Fix: `createVideoInterviewInvites` and the reminder path send
the link email **directly** with `sendMail` from `functions/mail.js`, and declare
`secrets: ['SMTP_PASSWORD', ...]`. The in-app `Notifications` entry says "We've emailed
you a link to your video interview for {job}" and carries no link. Check: grep the
functions for any Firestore write whose value contains `/vi/`. It must return nothing.

**A2. Some write paths are missing.** `VideoInterviews` is `allow write: if false`, but
the contract gives staff no server path for scorecards, cancel or remind. Add four
`onCall` staff endpoints, each checking the role and calling `logAudit`:
- `viSubmitScore { interviewId, perQuestion[], overall, recommendation, submit }`
  replaces this caller's own entry in `scores[]`. Keyed by `request.auth.uid`, never by
  a client-supplied id.
- `viCancelInvite { interviewId }` sets status to `cancelled` (not allowed once `submitted`).
- `viSendReminder { interviewIds[] }` **mints a fresh token**, because the old one can't
  be re-sent when only its hash is stored. It replaces `tokenHash`, emails the new link
  and increments `remindersSent`. The old link stops working, and the email says so.
- `viResendMyLink {}` is for a signed-in candidate, from the dashboard card. It works
  like a reminder but only for invites where `candidateId == request.auth.uid`, at most
  3 per invite.

This replaces `viResolveLink` in `05-ui-spec.md` §2.6. It can't work as written, because
the raw token isn't stored.

**A3. A failed upload must not use up an attempt.** The recorder spec (P0) says this,
but the contract counts attempts as they're *issued*, so the two conflict. Fix:
`viStartAnswer` takes an optional `retryOfAttempt: number`. The server reissues that
**same** attempt number only when all of these hold:
- it's the latest pending attempt for that question,
- it hasn't been finalized,
- it has been retried fewer than 2 times.

Before reissuing, the server calls `AbortMultipartUpload` on the old upload (or deletes
the single-PUT object) so earlier bytes never survive. Accepted residual risk: a
candidate could fake a failure to re-record twice. That is bounded, and it's logged as
`uploadRetries` on the answer so reviewers can see it.

**A4. The number of part URLs should scale with the answer length.** A fixed 12 × 5 MiB
is only just enough for 300 s at standard quality. Issue
`ceil(maxSeconds × 1.7e6 / 8 / 5 MiB) + 2` part URLs (minimum 3), using the
already-extended `maxSeconds`.

**A5. How it links to `Interviews`.** On final submission, write
`Interviews/{sameIdAsVideoInterview}` with:
- `mode: 'async-video'`, `videoInterviewId`,
- `status: 'completed'`, so it never appears in the candidate's "upcoming" list, which
  filters on `scheduled`,
- `scheduledAt` set to the submission time as an ISO string,
- `panel: [inviter]` and `questions` set to the kit question texts.

`viSubmitScore` with `submit: true` also writes `Interviews/{id}/scores/{uid}` with
`{ panelistId, panelistName, score: overall (0-100), comments }` via the Admin SDK.
That's the G6 subcollection, **never** the legacy `scores` array. `result` stays with the
existing "complete interview" flow on `InterviewsPage`.

**A6. Adding `'async-video'` breaks two label maps.** Both
`interviewService.ts` (`modeLabel` in `scheduleInterview`) and
`CandidateDashboard.tsx:366` index a literal map by `mode`. Add the key
`'async-video': 'Video interview (recorded)'` to both, plus any similar map in
`InterviewsPage.tsx`. That is the **whole** edit to those shared files in Wave 0.

**A7. Use the right gate commands.** `07-master-prompt.md` says `npx tsc --noEmit`.
CLAUDE.md explains that the bare form checks zero files and always passes. Use
`npx tsc --noEmit -p tsconfig.app.json` for every gate. For functions, use
`node --check functions/videoInterviews.js` and `cd functions && node -e "require('./index.js')"`.

**A8. Config follows the SMTP pattern, not "everything is a secret".** Only
`R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` are `defineSecret`. These are plain env
values from `functions/.env.<project>` (links use the existing `APP_BASE_URL`, §6 D5): `R2_ACCOUNT_ID`, `R2_BUCKET`,
`VI_COMPANY_NAME` and `VI_ALLOWED_ORIGINS` (comma-separated, used
for the CORS allowlist on the token endpoints, never `*`). On the client,
`VITE_VI_API_BASE` is **optional**. When it's unset, use
`https://us-central1-${VITE_FIREBASE_PROJECT_ID}.cloudfunctions.net`, or
`http://127.0.0.1:5001/${projectId}/us-central1` when `VITE_USE_EMULATOR === 'true'`.

**A9. Application timeline.** Write timeline entries server-side as `statusHistory`
entries (the existing shape: `status, byId, byName, comment, at`):
- On invite, set status to `interview` with the comment "Video interview invited",
  unless the application is already at `interview` or later.
- On submission, keep the current status and add the comment "Video interview submitted".

Invite eligibility follows section 2: any status that isn't terminal.

**A10. The sidebar file is `AppSidebar.tsx`.** The plan names `Sidebar.tsx`, which
`DashboardLayout` doesn't use. Add the nav entries in `AppSidebar.tsx` and gate them
behind a flag in `src/config/features.ts`, the same way the other optional modules are.

**A11. Keep internal state off the public payload.** Pending attempts, the rate-limit
window and `uploadRetries` live on the `VideoInterviews` doc so they can be updated in
a transaction. `viSession` must return only the documented fields.

**A12. Accepted gap: other panellists' scores are hidden by the UI, not by the rules.**
Staff can read the whole `VideoInterviews` doc, so the "hidden until you submit" rule is
only enforced in the UI. This matches how `Interviews` behaves today. If the client
wants it enforced by the rules, move `scores` to a subcollection later.

---

## 4. Paste-in prompts, one session per wave

Run each one in a **fresh** Claude Code session from `C:\Users\MC\ats\autumhire-ats`.
After each wave, paste Claude Code's final report into the project thread, or just say
"done", and I'll read the repo and check it against the acceptance list before you
start the next wave.

### Wave 0: Foundation (vi-architect)

```
Read CLAUDE.md, then docs/video-interviews/00-orchestration-plan.md, 02-data-model.md,
03-api-contract.md and 08-resume-brief.md. 08-resume-brief.md section 3 overrides the
older docs wherever they disagree.

Run Wave 0 using the vi-architect subagent:
1. Append a section "Delta 2026-12-10" (done in Wave 0) to 02-data-model.md and 03-api-contract.md that
   records amendments A1-A12 from 08-resume-brief.md, including the four new callables
   in A2 with full request/response types, retryOfAttempt in A3, and the internal
   fields in A11.
2. Create src/services/videoInterviewService.ts: every shared type, plus client
   wrappers (httpsCallable for staff endpoints, fetch with Authorization: Bearer for
   the three token endpoints, API base per A8). Kit CRUD (VideoKits) is plain
   Firestore in this file with logAudit on every write. Bodies for not-yet-existing
   endpoints may be thin wrappers; types are the deliverable.
3. Add the VideoKits and VideoInterviews blocks to firestore.rules exactly as in
   02-data-model.md section 3, and the four indexes to firestore.indexes.json.
4. Apply A6 only: add 'async-video' to the Interview mode union, add optional
   videoInterviewId, and add the 'async-video' key to the two (or three) mode label
   maps. No other edits to those files.

Follow 08-resume-brief.md section 2. Other sessions are editing this branch. Before
committing, run git status and stage only the files you created or changed, by
explicit path.

Gate G0: `npx tsc --noEmit -p tsconfig.app.json` exits 0. Commit as
"feat(vi): wave 0 types, rules, indexes".

Report: files changed, the tsc output, and the commit hash.
```

**Acceptance for Wave 0**
- [ ] tsc with `-p tsconfig.app.json` exits 0
- [ ] `VideoInterviews` has `allow write: if false`, and `VideoKits` delete is admin-only
- [ ] No `any` in `videoInterviewService.ts`
- [ ] The diff to the shared files contains only the A6 lines
- [ ] Both delta sections exist and list A1 to A12

### Wave 1 + 2: Backend and recorder, in parallel (vi-backend, vi-recorder)

```
Read CLAUDE.md, docs/video-interviews/00-orchestration-plan.md, 03-api-contract.md
(including "Delta 2026-12-10"), 04-recorder-spec.md and 08-resume-brief.md.
Section 3 of the brief overrides older docs.

Dispatch vi-backend and vi-recorder IN PARALLEL.

vi-backend:
- FIRST add `.secret.local` to functions/.gitignore and confirm with
  `git check-ignore functions/.secret.local`.
- Add @aws-sdk/client-s3 and @aws-sdk/s3-request-presigner to functions/package.json
  and run `npm install` inside functions/ so package-lock.json updates.
- Create functions/videoInterviews.js with every endpoint in the contract plus the A2
  callables, honouring A1 (email the link directly via mail.js sendMail, never put it
  in a Notifications doc), A3, A4, A5, A8, A9, A11. Region us-central1. Re-export
  from functions/index.js without changing existing exports.
- Rate limit, attempts, expiry and timing checks all live server-side inside Firestore
  transactions.

vi-recorder:
- Create src/lib/videoRecorder/{codec,constraints,uploadDriver,recorder,useRecorder,
  index}.ts per 04-recorder-spec.md, with the retryOfAttempt flow from A3 (an upload
  failure retries with retryOfAttempt, never a fresh attempt).
- Exhaustive RecorderState switch, no default branch.

Stage only your own paths by explicit name (brief section 2).

Gate G1:
- `npx tsc --noEmit -p tsconfig.app.json` exits 0
- `node --check functions/videoInterviews.js`, and
  `cd functions && node -e "require('./index.js')"` loads without throwing
- every endpoint name in 03-api-contract.md + delta exists in videoInterviews.js
- grep: no Firestore write in functions/ contains '/vi/'; no 'R2_' string under src/

Commit as two commits: "feat(vi): wave 1 functions" and "feat(vi): wave 2 recorder".
Report the G1 output and both hashes.
```

**Acceptance for Waves 1 and 2**
- [ ] `functions/.secret.local` is gitignored, and that was done **before** any secret existed
- [ ] The three token endpoints read the token only from the `Authorization` header, and CORS answers with a specific origin
- [ ] The presigned PUT binds `ContentType`, the mime allowlist is enforced, and the GET lasts 900 s or less
- [ ] Invite and reminder emails go through `sendMail` directly, and no `/vi/` link is written anywhere in Firestore
- [ ] Retrying a failed upload reuses the same attempt number and aborts the old upload
- [ ] The recorder uses `start(1000)`, waits for the final `dataavailable`, stops every track and closes the `AudioContext`

### Wave 3 + 4: Candidate and reviewer screens, in parallel

```
Read CLAUDE.md, docs/video-interviews/05-ui-spec.md, 06-acceptance-criteria.md and
08-resume-brief.md. Import every type from src/services/videoInterviewService.ts and
the recorder from src/lib/videoRecorder; do not redeclare either.

Dispatch vi-candidate-ui and vi-reviewer-ui IN PARALLEL.

vi-candidate-ui: src/pages/candidate/videoInterview/* — landing, device check,
practice, runner, completion — per 05-ui-spec.md section 1. 360px first.

vi-reviewer-ui: src/pages/recruiter/videoInterview/* (tracker, review player, compare
grid, InviteDialog.tsx) and src/pages/admin/VideoKitBuilder.tsx, per section 2.
Scoring goes through viSubmitScore; reminders through viSendReminder (brief A2).
Do NOT edit ApplicationsPage, ShortlistingPage, App.tsx or AppSidebar.tsx — Wave 5
wires them in.

Extend StatusBadge.tsx for the six video statuses (additive only).

Gate G2: `npx tsc --noEmit -p tsconfig.app.json` and `pnpm build` both exit 0, and
`grep -rnE '#[0-9a-fA-F]{3,8}\b' src/pages/candidate/videoInterview src/pages/recruiter/videoInterview src/lib/videoRecorder src/pages/admin/VideoKitBuilder.tsx`
returns nothing.

Commit as "feat(vi): wave 3 candidate flow" and "feat(vi): wave 4 reviewer screens",
staging explicit paths only. Report the gate output and hashes.
```

**Acceptance for Waves 3 and 4**
- [ ] The text of the next question isn't rendered before its think timer starts
- [ ] The review player has a playback speed control, keyboard shortcuts, blind mode, and hides other panellists' scores until you submit
- [ ] Every list has a skeleton loading state plus empty and error states
- [ ] The build passes, and the hex grep finds nothing

### Wave 5: Wiring it in (vi-integrator)

```
First re-install the subagents so vi-integrator is current:
  Copy-Item docs\video-interviews\agents\vi-*.md .claude\agents\ -Force

Read CLAUDE.md, 05-ui-spec.md, 08-resume-brief.md sections 2 and 3.

Run Wave 5 with vi-integrator. Re-read each shared file immediately before editing it;
other sessions are changing them. Additive edits only:
- src/App.tsx: /vi/:token OUTSIDE ProtectedRoute and DashboardLayout; staff routes
  /admin/video-kits, /recruiter/video-interviews, /recruiter/video-interviews/:id,
  /recruiter/video-interviews/compare inside the staff shell. Hiring-manager URL
  segment is `hiring` (CLAUDE.md).
- src/components/ats/AppSidebar.tsx (not Sidebar.tsx) nav entries behind a flag in
  src/config/features.ts.
- One "Video interview" button on ApplicationsPage and ShortlistingPage that opens the
  existing InviteDialog with the current multi-selection. Nothing else on those pages.
- CandidateDashboard card for pending video invites with "Resend my link"
  (viResendMyLink, brief A2) — no viResolveLink.
- .env.example and functions/.env.example: every new key with a comment, no values.
- README.md: R2 bucket setup, CORS JSON, secrets commands (copy from brief section 1).

Gate G3: tsc (-p tsconfig.app.json) and pnpm build exit 0; `pnpm preview`, then open
/vi/anything with no user signed in — it must render the invalid-link screen, not
redirect to /login.

Commit as "feat(vi): wave 5 integration", explicit paths only. Report the diff stat
for every shared file so I can check nothing unrelated moved.
```

**Acceptance for Wave 5**
- [ ] `/vi/:token` renders signed out
- [ ] Every shared file's diff is purely additive and confined to the video lines
- [ ] Both `.env.example` files list the new keys without values

### Wave 6: Verification (vi-verifier)

```
Read CLAUDE.md, docs/video-interviews/06-acceptance-criteria.md and
08-resume-brief.md section 3. Run vi-verifier over everything committed with
"feat(vi)" on this branch (git log --grep "feat(vi)").

Report findings ranked P0/P1/P2 with file:line. Do not fix anything in this session.
Also check each amendment A1-A12 explicitly and say pass/fail for each.
```

Paste that report into the thread. I'll turn the P0 and P1 items into one fix prompt,
routed by file owner, and loop until none are left.

---

## 5. Deploy, once Wave 6 is clean

```
cd functions && npm install && cd ..
firebase deploy --only firestore:rules,firestore:indexes
firebase deploy --only functions
```

On Vercel, nothing is needed unless you set `VITE_VI_API_BASE`, which is optional
under A8. Then work through the manual browser matrix in `04-recorder-spec.md` §7 on a
real iPhone and a real Android phone.

**Superseded by §6 D5:** deploy functions by name, never `--only functions` alone.

---

## 6. Changes since this brief (prompt 11, 2026-12-10)

Waves I2-I5 changed the interview model and the rules after this brief was
written. These six changes apply to every later wave. **Precedence: prompt 11
(this section) wins over §3 of this brief, and this brief wins over 00-07.**
The dated "Delta 2026-12-10" sections in `02-data-model.md` (DM-1..10) and
`03-api-contract.md` (AC-1..11) spell them out.

**D1. Branch and process.** Stay on the current branch. Wave I conventions
apply: tests titled by requirement ID with fixed seed ids (`VI-FLOW-*` for
flow tests); a positive control before every negative assertion; a
break-then-fix proof for every rule; `docs/STATUS.md` updated at the end of
the batch; `git add` by explicit path only.

**D2. Rules follow SEC-3, not `isStaff()`.** Using the existing helpers:
- `VideoKits`: read `isStaff()`; create and update `isRecruiterOrAdmin()`;
  delete `isAdmin()`.
- `VideoInterviews`: read `isRecruiterOrAdmin() || inScope(resource.data.jobId)`,
  or the candidate's own doc (`isActive() && resource.data.candidateId == request.auth.uid`);
  `allow write: if false`.
- Matrix rows M41-M50 in `docs/sec-3-permission-matrix.md` §3 (and F8-F17
  in §2.3) cover kit create/update/delete, client writes, invite, cancel and
  remind (recruiter and admin only, as M20/M23), score (recruiter, admin, or
  an HM in scope), playback URL (as read), and resend-my-link (candidate, own
  invite). The server-side rows are checked in the function.
- Wave 0 added `VideoInterviews/{id}/staff/review` (rubrics and scorecards,
  staff in scope only) so the candidate's own read returns nothing a
  reviewer wrote (their own blurEvents/uploadRetries stay visible to them; DM-2).

**D3. Linking to Interviews (replaces A5).** `Interviews/{videoInterviewId}`
with `mode: 'async-video'`, `status: 'completed'`, `scheduledAt` = submission
time (ISO), `durationMinutes` = sum of answers rounded up,
`candidateResponse: 'confirmed'`, `scheduledById/Name`, `panel` and `panelIds`
= the inviter. Questions to `Interviews/{id}/staff/details`, never the parent.
On a submitted scorecard: add the scorer to `panel`/`panelIds` if absent, then
write `scores/{uid}`. `result` stays with the complete-interview flow. Wave 0
documents this; Wave 1 implements it.

**D4. Mode union and labels (replaces A6).** `'async-video'` added to
`InterviewMode` (`src/lib/interviewScheduling.ts`) and to `Interview.mode`,
labelled "Video interview (recorded)" in `INTERVIEW_MODE_LABELS` and in the
literal map in `CandidateDashboard.tsx`. Not offered by the scheduler's mode
picker on `InterviewsPage`. `Interview.videoInterviewId?: string`. Those are
the only edits to those files.

**D5. Config (refines A8).** Invite links use `APP_BASE_URL` (the email
functions' variable); no `VI_APP_BASE_URL`. Non-secret keys: `R2_ACCOUNT_ID`,
`R2_BUCKET`, `VI_COMPANY_NAME`, `VI_ALLOWED_ORIGINS`. Secrets:
`R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`. Node 22, us-central1. Deploys name
each function (`--only functions:viSession,...`). §1 step 6 and A8 no longer
list `VI_APP_BASE_URL` (`APP_BASE_URL` is already set for email).

**D6. Status names.** The stored key `'applied'` remains, shown "New" via
`statusLabel`. Invite eligibility is any non-terminal status: not `hired`,
`regretted`, `rejected` or `withdrawn` (`VI_TERMINAL_APPLICATION_STATUSES` in
`src/lib/videoInterviewPolicy.ts`; there was no shared terminal list). Never
compare against label text.
