# Video interviews: production deploy runbook

For Maina, by hand, in order. Every command is exactly what you type. Shell:
Windows PowerShell in the repo folder (`C:\Users\MC\ats\autumhire-ats`)
unless a step says otherwise.

**Type `firebase.cmd`, `npx.cmd` and `pnpm.cmd`, never plain `firebase`,
`npx` or `pnpm`, in PowerShell.** On this machine the plain names resolve
to the npm `.ps1` shims, which PowerShell's default execution policy blocks
("running scripts is disabled on this system"); and if scripts are allowed,
that shim joins a comma list into one space-separated argument, so
`--only functions:a,functions:b` deploys nothing. The `.cmd` shims pass the
list through intact (checked 2026-12-11). The `--only` values are quoted
as well, which is harmless either way. Project: `autumhire2-4a087`. Production site:
`https://autumhire-ats.vercel.app`. Written 2026-12-11 (Wave 6, prompt 16).

Order matters: rules and indexes, then secrets, then functions, then a smoke
test on production, and only then the frontend. The frontend flag is on
(`VIDEO_INTERVIEWS_ENABLED = true`), so the moment the frontend ships, staff
see the Video interviews screens; everything they call must already be live.

Tick each box as you go. If any step's result differs from what is written
here, stop and do not go on to the next step.

---

## 0. Before you start

- [ ] **Clean tree, right branch, right commit.**
  ```
  git status --short
  git rev-parse --abbrev-ref HEAD
  git log --oneline -1
  ```
  Expected: `git status --short` lists nothing except untracked `docs/*.md`
  files (`??` lines) — no `M` lines, and nothing under `functions/`,
  `src/`, `firestore.rules` or `firestore.indexes.json`. The branch is
  `feat/change-requests-wave-a-d`. The commit is the one in
  `docs/STATUS.md` under **Last commit** (or the STATUS commit right after it).

- [ ] **No other session's edits in `functions/`.** The deploy uploads the
  folder as it is on disk, committed or not.
  ```
  git status --short functions/ firestore.rules firestore.indexes.json
  git diff --stat HEAD -- functions/ firestore.rules firestore.indexes.json
  ```
  Expected: both print nothing. If either prints anything, stop: another
  session has uncommitted work there.

- [ ] **Local-only files stay out of the upload.** A functions deploy
  uploads `functions/` minus `firebase.json`'s ignore list (it does not
  read `.gitignore`); `functions/.secret.local` holds the emulator's R2 keys.
  ```
  Select-String -Path firebase.json -Pattern '"\.secret\.local"|"\.env\.local"'
  ```
  Expected: two lines, one naming `.secret.local` and one `.env.local`. If
  not, stop: the R2 keys would be uploaded with the code.

- [ ] **Firebase project.**
  ```
  firebase.cmd use
  ```
  Expected: `Active Project: default (autumhire2-4a087)` (or just
  `autumhire2-4a087`). If not: `firebase.cmd use autumhire2-4a087`.

- [ ] **Functions config for production.**
  ```
  Select-String -Path functions\.env.autumhire2-4a087 -Pattern '^(APP_BASE_URL|R2_BUCKET|VI_ALLOWED_ORIGINS|R2_ACCOUNT_ID|MAIL_ENABLED)='
  ```
  Expected: five lines, each `functions\.env.autumhire2-4a087:<line>:` then
  the setting. After the second colon they must read exactly (in this
  order, no trailing slash, no spaces):
  ```
  APP_BASE_URL=https://autumhire-ats.vercel.app
  MAIL_ENABLED=true
  R2_ACCOUNT_ID=447923646e85aa6101e742721845f82b
  R2_BUCKET=autumhire-v1
  VI_ALLOWED_ORIGINS=https://autumhire-ats.vercel.app
  ```
  `R2_BUCKET` must be `autumhire-v1` (production), never `autumhire-v1-dev`.
  This file is not in git; it is only on this machine.

- [ ] **The two R2 secrets exist in Secret Manager.** This prints metadata
  only, never the value:
  ```
  firebase.cmd functions:secrets:get R2_ACCESS_KEY_ID
  firebase.cmd functions:secrets:get R2_SECRET_ACCESS_KEY
  ```
  Expected: a table with at least one version in state `ENABLED` for each.
  If either says it does not exist, create it (the CLI prompts for the
  value; paste the **production** R2 token's key, Object Read & Write on
  `autumhire-v1`):
  ```
  firebase.cmd functions:secrets:set R2_ACCESS_KEY_ID
  firebase.cmd functions:secrets:set R2_SECRET_ACCESS_KEY
  ```
  Never use `functions:secrets:access`; it prints the secret.

- [ ] **R2 bucket CORS on `autumhire-v1`** (Cloudflare dashboard › R2 ›
  `autumhire-v1` › Settings › CORS policy). It must list
  `https://autumhire-ats.vercel.app` in `AllowedOrigins`, `PUT` in
  `AllowedMethods`, `content-type` in `AllowedHeaders` and `ETag` in
  `ExposeHeaders` (README "Video interviews" has the full JSON). Without
  `ETag` exposed, every multipart upload fails.

---

## 1. Firestore rules and indexes

- [ ] Deploy both:
  ```
  firebase.cmd deploy --only 'firestore:rules,firestore:indexes'
  ```
  Expected ending: `+  Deploy complete!`. The rules line says
  `released rules firestore.rules to cloud.firestore`.

  If it asks whether to delete indexes that are in the console but not in
  `firestore.indexes.json`, answer **No** (`N`).

- [ ] Wait until every index is built. Open
  <https://console.firebase.google.com/project/autumhire2-4a087/firestore/indexes>
  and check the **Composite** tab. The five video indexes (four on
  `VideoInterviews`, one on `VideoKits`) must all say **Enabled**, not
  **Building**. With few documents this takes a few minutes. Do not go on
  while any says Building: the tracker and the hourly sweeper query them.

---

## 2. Secret access for the functions' service account

The functions run as `860085834615-compute@developer.gserviceaccount.com`.
It needs **Secret Manager Secret Accessor** on both R2 secrets (it already
has it on `SMTP_PASSWORD`).

- [ ] In the Google Cloud console:
  1. Open <https://console.cloud.google.com/security/secret-manager?project=autumhire2-4a087>.
  2. Click **R2_ACCESS_KEY_ID**.
  3. Open the **Permissions** tab, then **Grant access**.
  4. **New principals:** `860085834615-compute@developer.gserviceaccount.com`
  5. **Role:** Secret Manager › **Secret Manager Secret Accessor**.
  6. **Save**.
  7. Back to the list, click **R2_SECRET_ACCESS_KEY**, and repeat 3 to 6.

- [ ] Check: on each secret's **Permissions** tab, that account is listed
  with the role "Secret Manager Secret Accessor".

The Firebase CLI may also do this for you during step 3: before it uploads
functions that declare secrets, it checks the runtime service account's
access and grants the role if it is missing. You can tell whether it did by
the deploy output (a `secretmanager` / secret access line naming
`R2_ACCESS_KEY_ID` or `R2_SECRET_ACCESS_KEY` and the service account) and,
more reliably, by the **Permissions** tab afterwards. If you did it by hand
first, the CLI finds the role already there and says nothing about it.
Either way the tab must show the account before you test.

---

## 3. Cloud Functions (all 11, by name)

- [ ] Deploy exactly these, never the whole codebase:
  ```
  firebase.cmd deploy --only 'functions:createVideoInterviewInvites,functions:viSession,functions:viStartAnswer,functions:viFinalizeAnswer,functions:viSkipQuestion,functions:viPlaybackUrl,functions:viSubmitScore,functions:viCancelInvite,functions:viSendReminder,functions:viResendMyLink,functions:viSweepExpired'
  ```
  It takes 3 to 8 minutes. The list is unchanged by the VER-1 follow-up
  (prompt 17, Delta 2026-12-11b): it changes `viStartAnswer` and
  `viFinalizeAnswer` only, and adds no function.

**Reading the output.** For each of the 11 you want one line like:
```
+  functions[viSession(us-central1)] Successful create operation.
```
(`create` the first time, `update` after.) Count them: 11.

**Harmless:** an error at the very end about the **artifact cleanup policy**,
for example `Error: Functions successfully deployed but could not set up
cleanup policy in location us-central1 ...`, and the command exiting with
code 1. This happened on the 2026-12-10 deploys; the policy was set
afterwards (us-central1 `gcf-artifacts` deletes images older than 1 day), so
you may not see it at all. The words **"Functions successfully deployed"**
are the tell: the functions are live.

**A real failure** looks different: one or more lines like
```
!  functions[viStartAnswer(us-central1)] Failed to create function ...
```
and a closing `Functions deploy had errors with the following functions:`
followed by names. Then stop, copy the whole output, and do not deploy the
frontend. A secret access problem shows up as a failure naming
`secretmanager` or `Permission denied on secret`: go back to step 2.

- [ ] Confirm all 11 exist:
  ```
  firebase.cmd functions:list
  ```
  Expected: the 11 names, each `v2`, location `us-central1`, runtime
  `nodejs22`. `viSession`, `viStartAnswer`, `viFinalizeAnswer`,
  `viSkipQuestion` are `https`; `viSweepExpired` is `scheduled`; the other
  six are `callable`.

---

## 4. Smoke test on production (before any frontend change)

Paste this whole block into **Windows PowerShell** (`powershell.exe`, 5.1;
PowerShell 7 reads error-response headers differently). It calls
`viSession` twice with a made-up token: once from the real site's origin,
once from a stranger's. (Tested 2026-12-11 against the emulator's
`viSession`: 401 with the allowed origin echoed, 403 with none.)

```
$url = 'https://us-central1-autumhire2-4a087.cloudfunctions.net/viSession'
function Test-ViOrigin([string]$origin) {
  try {
    $r = Invoke-WebRequest -Uri $url -Method Get -UseBasicParsing -Headers @{ Authorization = 'Bearer x'; Origin = $origin }
    $code = [int]$r.StatusCode; $acao = $r.Headers['Access-Control-Allow-Origin']
  } catch {
    $resp = $_.Exception.Response
    if ($null -eq $resp) { Write-Output "Origin $origin -> no response: $($_.Exception.Message)"; return }
    $code = [int]$resp.StatusCode; $acao = $resp.Headers['Access-Control-Allow-Origin']
  }
  Write-Output "Origin $origin -> HTTP $code, access-control-allow-origin: [$acao]"
}
Test-ViOrigin 'https://autumhire-ats.vercel.app'
Test-ViOrigin 'https://evil.example'
```

- [ ] Expected, exactly:
  ```
  Origin https://autumhire-ats.vercel.app -> HTTP 401, access-control-allow-origin: [https://autumhire-ats.vercel.app]
  Origin https://evil.example -> HTTP 403, access-control-allow-origin: []
  ```
  - First line: 401 means the function ran, found no invite for the token
    and said so with no detail; the header names the Vercel domain.
  - Second line: a page on any other site is refused (403) and its origin
    is **not** echoed back (empty brackets). If you see `evil.example` or
    `*` inside the brackets, stop: `VI_ALLOWED_ORIGINS` is wrong.
  - `HTTP 500`: the function cannot read its config or secrets (check step
    2 and the function's log in the console). `HTTP 404`: the function is
    not deployed.

---

## 5. Frontend: PR and merge

Production deploys from `main` (PR #27 and #28 are the precedent). Pushing
the feature branch alone only makes a Vercel **preview**, not production.

- [ ] Push the branch:
  ```
  git push origin feat/change-requests-wave-a-d
  ```
- [ ] Open the PR on GitHub: <https://github.com/jessirree/autumhire-ats/compare/main...feat/change-requests-wave-a-d>
  — title `Video interviews (Waves 0-6)`, base `main`. It carries
  everything on the branch after `0f82f9a` (merged by PR #28): the video
  interview waves and their docs, plus a few I6 STATUS commits. That is
  expected.
- [ ] Wait for the Vercel preview check on the PR to go green, then
  **Merge pull request**.
- [ ] Wait for the production deployment to finish (Vercel dashboard ›
  autumhire-ats › Deployments: the newest **Production** deployment from
  `main` shows **Ready**).
- [ ] Check the Referrer-Policy header on a `/vi/` page:
  ```
  (Invoke-WebRequest -Uri 'https://autumhire-ats.vercel.app/vi/x' -Method Head -UseBasicParsing).Headers['Referrer-Policy']
  ```
  Expected: `no-referrer`. If it prints nothing, `vercel.json` did not ship;
  the recording page still works, but stop and tell the next session.

---

## 6. End-to-end check on production (about 20 minutes)

Use a throwaway job and your **second email address** as the candidate.
Write down every id you see (job id, application id, the two video interview
ids) as you go: §8 deletes by id.

- [ ] **Throwaway job, without a job-alert email.** As a recruiter or admin:
  Jobs › Create job, title `TEST video interview - delete`, and tick
  **Confidential** before you post it. Post (publish) it. (A first publish of a
  public job emails every job-alert subscriber; a confidential one is never
  announced.) Then **Edit** the job, untick Confidential, save. An edit to a
  live job is never announced, and now candidates can open it. Note the job
  id from the URL. **While it is public, anyone can see it** on the career
  site and in the RSS feed (every save of an Active job refreshes the feed),
  and apply. Keep the window to the two minutes the next step takes.
- [ ] **Candidate applies.** In a private browser window, sign up with your
  second email address as a candidate, open
  `https://autumhire-ats.vercel.app/jobs/<jobId>/apply` and apply.
- [ ] **Close the public window on the job.** As staff, edit the job again
  and tick Confidential back on (it stops showing on the career site; the
  application stays).
- [ ] **Create a 2-question kit.** Sidebar › **Video kits** › **New kit**,
  title `TEST kit - delete`, two short questions (for example 30 s answer,
  2 attempts each), **Save kit**.
- [ ] **Invite the candidate (invite 1).** Open the job (or Applications),
  select the candidate, **Video interview**, pick the TEST kit, send.
  Expected: the toast "1 video invite sent." and the result panel
  "Invited (1)", "Skipped (0)".
- [ ] **The email arrives** at your second address. Its link starts with
  `https://autumhire-ats.vercel.app/vi/`. (Not `localhost`, not a
  `vercel.app` preview domain.) In the app, the candidate's dashboard shows
  the video interview card, and its in-app notification has no link.
- [ ] **Cancel this test invite.** Sidebar › **Video interviews**, on
  invite 1's row click **Cancel**, then **Cancel invite** in the dialog.
  The row shows **Cancelled**. Open its emailed link: "This interview was cancelled". (The cancel test comes
  before the recording, not after the report: once the candidate has a
  submitted interview for this job, a second invite for the same job is
  refused as already invited. A cancelled one is not.)
- [ ] **Invite again (invite 2).** Same candidate, same kit. A second email
  arrives with a new link. Use this one from here on.
- [ ] **Record on a real phone.** Open the link on your phone (any browser),
  do the device check, answer both questions, submit. Expected: the
  completion screen. Reopen the same link: the completion screen again, not
  an error.
- [ ] **Tracker.** As staff: sidebar › **Video interviews**. The row shows
  **Submitted**.
- [ ] **Review at 1.5x and score.** Open it, set speed **1.5x**, play both
  answers (you hear sound, the picture plays), go to the next question and
  check the speed stayed 1.5x. Score both questions, choose a
  recommendation, **Submit** the scorecard.
- [ ] **Linked interview shows the score.** Sidebar › **Interviews**: a
  "Video interview (recorded)" row for the candidate shows your score in
  the panel average.
- [ ] **Record the result.** On that row, Manage › **Record result**, pick
  one, save. The row shows the result.
- [ ] **Print the report.** **Export / Print Report**: it lists the video
  scorecard (per-question scores, overall /100, recommendation).

If any box fails, write down what you saw (screenshot plus the time) and
stop. Rollback is §9.

---

## 7. Device matrix (04-recorder-spec.md §7), before the cleanup

Do this before deleting anything; it needs its own invite. The §6 invite is
submitted, so the same candidate cannot be invited to that job again
(refused as already invited).

**Set-up (5 minutes):** a second throwaway job, `TEST device matrix -
delete`, with the same Confidential-first steps as §6, and the same test
candidate applies. A kit `TEST device kit - delete` with **7 questions**
named after the rows below ("1 Chrome desktop", "2 Firefox desktop", ...),
30 s answers, 2 attempts each, **Allow audio only** ticked. Invite the
candidate. The emailed link works on any device: open it on device 1 and
answer question 1, then open the **same link** on device 2 (it carries on
at question 2), and so on down the table. Then, as a reviewer, play every
answer (row 3: in Safari desktop).

Each row needs both the recording and the reviewer's playback.

| Done | Browser | Expected mime | Check |
|---|---|---|---|
| [ ] | Chrome desktop | `video/webm;codecs=vp9,opus` | multipart upload, a retake, blur count shows when you switch tabs |
| [ ] | Firefox desktop | `video/webm;codecs=vp8,opus` or vp9 | multipart upload completes (etag readable) |
| [ ] | Safari desktop 17+ | `video/mp4;codecs=avc1...` | mp4 path; plays in the reviewer |
| [ ] | iPhone Safari | `video/mp4` | preview stays inline (no fullscreen), portrait layout fits, camera light goes off after the last answer and after leaving mid-question |
| [ ] | Android Chrome | `video/webm;codecs=vp9,opus` | low-bandwidth mode offered on a slow network; switch apps mid-recording and come back |
| [ ] | Slow 3G (Chrome DevTools › Network › Slow 3G) | either | low-bandwidth mode, upload retries visible, the answer arrives complete |
| [ ] | Audio only (a kit with "allow audio only") | `audio/webm;codecs=opus` or `audio/mp4` | the reviewer shows an audio player and you hear it |

**Also on a device** (the NEEDS-DEVICE lines of `09-verification-2026-12.md`
§5 that the table above does not cover). Use any question of the same
invite, or a retake:

| Done | Line | Check |
|---|---|---|
| [ ] | C7 | let one answer run to the end: recording stops by itself within a second of the timer reaching 0 |
| [ ] | C10 | turn Wi-Fi off while an answer uploads, on again: the answer still arrives (the reviewer can play it) |
| [ ] | VER-1 | on a phone, start recording an answer and close the tab within 3 seconds; reopen the link and record that answer: it still says the same take (no take used), and its review page shows "Answer re-sent or restarted 1 time before submitting" |
| [ ] | C12 | Chrome desktop: open the link and do the device check's test recording 10 times (Record again); DevTools Console shows no "AudioContext" warning |
| [ ] | D3 | in a fresh browser, deny the camera prompt: the page shows instructions for that browser, not a raw error |
| [ ] | D9 | phone held upright (about 360 px wide): no sideways scrolling, every button reachable with one thumb |
| [ ] | F7 | the Video interviews tracker next to the Interviews page: same font, spacing and corner radius |
| [ ] | G9 | DevTools Console open, first load of `/vi/<link>`, the tracker, a review page and Video kits: no red errors |

---

## 8. Delete the test data

Firestore (console:
<https://console.firebase.google.com/project/autumhire2-4a087/firestore/databases/-default-/data>).
Deleting a document in the console does **not** delete its subcollections:
open each subcollection and delete its documents first.

| Where | What to delete |
|---|---|
| `VideoInterviews/<id>` (all three test invites: §6's cancelled and submitted ones, §7's device-matrix one) | first the subcollection `staff/review`, then the document |
| `Interviews/<same id as each submitted video interview>` | first `staff/details` and every doc in `scores/`, then the document |
| `VideoKits/<kit id>` | both TEST kits (or archive them instead; admins can delete) |
| `Applications/<application id>` (each test application) | its subcollections if any (`comments`, `ratings`), then the document |
| `Jobs/<job id>` (both throwaway jobs, §6 and §7) | the document (or Cancel it in the app if you prefer a trail) |
| `Notifications` | filter `userId == <test candidate uid>`: delete those; and the "Video interview submitted" notice to you for the test candidate |
| `Users/<test candidate uid>`, and `BioData/<application id>` for each test application if one exists | the candidate's profile docs |
| Firebase Storage (console › Storage) | the test candidate's CV and documents under `applications/<jobId>/<test candidate uid>/` for both jobs, and `profiles/<test candidate uid>/` if it exists |
| Firebase Authentication | the test candidate's user (console › Authentication › Users) |
| `AuditLog` | **keep.** It is the audit trail the requirements ask for; the entries name the test job and candidate, which is accurate |

Cloudflare R2 (dashboard › R2 › `autumhire-v1` › Objects): delete the
folder `vi/<videoInterviewId>/` for **each** of the three test invites (the
submitted ones have `q…/a1.webm`, `.mp4` or audio files; the cancelled one
may be empty). Nothing
else in the bucket is yours to delete.

---

## 9. Rollback (frontend only)

If the screens misbehave on production, hide them; leave rules and functions
as they are. Nothing calls the functions without the screens. The rules add
the video collections and, for M51, let a hiring manager on the panel of a
completed recorded interview write its result; with the screens off nobody
reaches that path.

- [ ] In `src/config/features.ts`, change
  ```
  export const VIDEO_INTERVIEWS_ENABLED = true;
  ```
  to
  ```
  export const VIDEO_INTERVIEWS_ENABLED = false;
  ```
  That removes `/vi/:token`, the staff video routes, both sidebar entries,
  the "Video interview" buttons and the candidate dashboard card.
- [ ] Check and commit only that file:
  ```
  npx.cmd tsc --noEmit -p tsconfig.app.json
  pnpm.cmd build
  git add src/config/features.ts
  git commit -m "chore(vi): turn video interviews off"
  git push origin feat/change-requests-wave-a-d
  ```
- [ ] PR to `main` and merge, as in step 5. Production follows `main`.

A candidate who opens a link while it is off is sent to the home page; their invite stays as it was, and the hourly sweeper still expires (or
submits as partial) open invites at their deadline.

---

## 10. After

Record each target that actually shipped, with the date, in
`docs/STATUS.md` §5 (deploy log): rules, indexes, functions (all 11), the
frontend merge commit, the smoke test result, and which device rows were
ticked.
