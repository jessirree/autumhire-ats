# Wave I: Client changes (Dec 2026) + open rows through Phase 5

Written 2026-12-07. Merges the client's 21 new change requests with the OPEN rows
in Phases 1 to 5 of `docs/traceability-v2.md` (explained in
`docs/open-rows-by-stage.md`). Where both ask for the same thing it is built once.
Video interviews are a separate thread and are out of scope here.

How to use: run the batches in order. Each batch has a paste-ready prompt for a
fresh Claude Code session in `C:\Users\MC\ats\autumhire-ats`. Paste the shared
header (section 1) at the top of every batch prompt. Post Claude Code's final
report back in the project thread and it gets checked against the acceptance list.

---

## 0. Overlap map

| Client request | Open row | Batch |
|---|---|---|
| C1 Close job button is invisible | JA-4 (Cancelled never written) | I1 |
| C2 Location dropdown like the original website | — | I4 (needs the list from the client) |
| C3 Link in the job alert email | 4.10 job alerts | I4 |
| C4 Date option in pre-screening questions | — | I1 |
| C5 Candidate name clickable to details | — | I1 |
| C6 Staff see job details in Job Adverts, longlist/shortlist from there | LL-3 | I4 |
| C7 "Applied" becomes "New" | — | I1 |
| C8 Bulk actions for status New | 5.7 | I1 |
| C9 Share profile, questionnaire, CV, cover letter (documents don't show) | LL-9 | I4 |
| C10 Bulk CV names: candidate name + document type, no job code | LL-10 | I1 |
| C11 Add/remove panel member at any stage, scores kept | INT-3 | I3 |
| C12 Average panel member scoring | INT-3, REL-1 | I3 |
| C13 Panel comments in the job report export | 7.4 | I3 |
| C14 Export candidates by status | — | I4 |
| C15 + C19b Schedule interviews per job: pick job, then its candidates | — | I2 |
| C16 Hired jobs drop out of that job list | — | I2 |
| C17 Shortlisted candidates missing from the scheduling list | — | I2 |
| C18 Email invites to candidate and panel | INT-1 | I2 |
| C19 Candidate confirms/declines the interview | INT-1 | I2 |
| C20 Bulk interview invite | — | I2 |
| — | SEC-3 role permissions (top UAT risk) | I5 |
| — | APP-5, JE-2/JA-2, APP-3, SL-6, JA-11, JA-7, PR-3/JE-3 | I1 / I6 |

**Skipped, blocked on the client:** JA-3, JA-15, LL-6, account disable,
`everHired` retention. **Outside Phase 5, later wave:** REP-*, SEC-4, BAK-1, INTG-*,
REL-1 denominator, DTM-*, FLEX-1.

**Email: one thing to confirm before I2.** `change-requests-2026-09.md` §0.1 says
the Wave F0 SMTP sender shipped on 2026-10-07 and real emails arrived. The newer
note in this project said there are no SMTP credentials. I2 asks Claude Code to
check which is true first. If the sender works, invites go out by email. If not,
everything is built in-app with the email body ready and a `TODO(SMTP)` marker.

---

## 1. Shared header (paste at the top of every batch)

```
You are working in the Autumhire ATS repo (React + Vite + TypeScript + Firebase, pnpm).
Read CLAUDE.md first and follow it. Stay on the current branch; do not switch
branches, rebase, stash, reset or push. Do not deploy anything.

Another Claude session is building video interviews in this same folder (it touches
interviewService.ts, App.tsx, Sidebar.tsx, CandidateDashboard.tsx, firestore.rules,
functions/). Before each commit run `git status` and stage only the files you changed,
by explicit path. Never `git add -A`, `git add .` or `commit -a`. Don't revert or
reformat code you didn't write. If a file you need has someone else's uncommitted
edits, edit around them.

Process rules (from earlier waves; they have each gone wrong before):
1. Trace four layers: UI, service, Firestore write, and the security rule.
2. firestore.rules, firestore.indexes.json and storage.rules are separate deploy
   targets. If you change one, say so in your report so it can be deployed.
3. Before reporting an item done, re-read the file and confirm the change is there.
4. No new silent catch. Every new persistence path surfaces its error in the UI.
5. Anything touching firestore.rules extends the rules test suite, and the
   coverage sweep (every collection written in src/ has a match block) stays green.

Small commits, one per item. After each item run the type check and the relevant
tests; re-run only what failed while fixing. Update the matching row in
docs/traceability-v2.md (status + evidence file:line) with a minimal edit, in its
own commit. Don't restructure that file.

If something is ambiguous, pick the most reasonable reading, note it, keep going.

Final report: per item done / partly / blocked with file:line evidence, commit
hashes and messages, type check and test output, rules/indexes that need
deploying, and anything that needs a decision from Maina.
```

---

## 2. Batch I1: Quick fixes (about 1 day)

```
Batch I1. Do these in order.

I1.1 Close job button invisible (C1) + Cancel job (JA-4).
Find the Close job button (Job Adverts list and/or job detail). Fix why it's
invisible (likely a dead theme class or white-on-white variant); use the existing
Button variants. Add a "Cancel job" action next to it with a confirm dialog that
writes status Cancelled via updateJob. Cancelled jobs disappear from the public
board and are filterable in staff lists.
Accept: both buttons visible in light theme; cancelling a job shows it as Cancelled
in the staff filter and removes it from /jobs.

I1.2 "Applied" becomes "New" (C7).
Change the display label everywhere: StatusBadge, status filters, timelines, bulk
action menus, exports (xlsx/csv), reports and candidate-facing pages. Keep the stored
value 'applied' unless renaming it is clean and safe; if you rename it, the read
path must accept both values and no data migration is run. State which you chose.
Accept: grep for user-facing "Applied" strings returns none.

I1.3 Bulk actions for New (C8).
In ApplicationsPage (and any other bulk-select list), candidates in New status can
be selected and moved (longlist, shortlist, reject, etc.). Find why they're
excluded now and fix the cause, not the symptom.
Accept: select 3 New candidates, bulk-longlist, all 3 move and each has a
statusHistory entry.

I1.4 Candidate name clickable (C5).
Everywhere a candidate name appears in a staff list (applications, candidates,
screening, shortlisting, interviews, offers, reports tables), the name links to the
candidate detail route for that application. Use one small shared component.
Accept: clicking a name on each of those screens opens the right candidate.

I1.5 Bulk CV file names (C10, LL-10).
In src/lib/downloadJobCvs.ts, zip entries become "{Candidate Name} - CV.pdf",
"{Candidate Name} - Cover Letter.pdf", "{Candidate Name} - Document {n}.pdf". No job
code. Sanitize for Windows-illegal characters; on duplicate names append " (2)".
Keep the zip file name itself as is. Also route the single-document download on
CandidateDetail through src/lib/downloadBlob.ts with the same naming (LL-10's
remaining gap).
Accept: zip for a job with two candidates sharing a name has distinct, correct
names; a single CV download saves as "Jane Doe - CV.pdf". Update tests for
downloadJobCvs if they assert the old pattern.

I1.6 Date question type in pre-screening (C4).
Add 'date' to the question type union next to short text etc. PrescreeningBuilder
offers it (and the question bank if it has its own type list). ApplicationForm
renders a date input with required validation. Answers display formatted on
CandidateDetail and ShortlistingPage and export as a real date in
exportApplicationsXlsx. Date questions are not scored unless the existing scoring
model makes that trivial.
Accept: author a date question, apply with a date, see it on candidate detail and in
the xlsx.

I1.7 APP-5: verify the closed-job /apply route shows "no longer available"
(App.tsx ApplicationFormWrapper, G3) and close the row with evidence. Docs only.
```

---

## 3. Batch I2: Interviews per job, invites, candidate response (about 2 to 3 days)

```
Batch I2. Interview scheduling rework. Coordinate with the video-interview code:
don't rename or restructure what it added to interviewService.ts or the Interview
type; add fields alongside.

I2.0 Email check (do first, report it). Look in functions/ and mailService.ts /
notificationService.ts for the Wave F0 SMTP sender. Report whether it is wired and
whether the SMTP secret is configured (firebase functions:secrets:access is NOT to
be run; just check config/code and ask in the report if unsure). If the sender
works, I2.4 emails go through notify(). If not, build everything except the send
and mark it TODO(SMTP).

I2.1 Root cause of shortlisted candidates missing (C17). Before changing the flow,
find why some shortlisted candidates don't appear in the schedule list (status
value mismatch, query limit, missing index, filter on a field older docs lack,
already-has-interview filter, etc.). Write the cause in the report with file:line.
Fix it in the new flow.

I2.2 Schedule by job (C15, C16, C19b). The schedule dialog on
pages/recruiter/InterviewsPage.tsx starts with a job picker. It lists only jobs
that are not Hired/Filled/Closed/Cancelled (C16). Picking a job lists that job's
candidates eligible for interview (shortlisted, plus anyone the existing rules
treat as eligible) with search. Store jobId on each Interview if it isn't already.
The interviews list can be filtered by job.

I2.3 Bulk invite (C20). In that dialog, multi-select candidates. Shared fields
(date, mode, location/link, duration, panel, instructions, questions) are set once;
time can be one shared slot or auto-staggered by duration (a toggle). One Interview
per candidate, created in a batch. Also apply the Interview template picker (G7 /
INT-1) to fill the questions if it isn't already there.

I2.4 Invitations (C18, INT-1). On create, the candidate and every panel member get
an in-app notification with date, time, mode, location/link. Build email templates
(subject + body) for candidate invite and panel invite, with a link to the
candidate's dashboard / the staff interview page. Send via the F0 path if I2.0
says it works; otherwise TODO(SMTP).

I2.5 Candidate confirm/decline (C19). CandidateDashboard shows each upcoming
interview (date, time, mode, location/link, instructions; never panel names,
scores or comments) with Confirm and Decline (decline takes an optional reason).
Store candidateResponse: 'pending'|'confirmed'|'declined', respondedAt,
declineReason. firestore.rules: a candidate may update only those three fields on
their own Interview, and only while the interview is upcoming. Recruiter sees the
response as a badge on the interviews list and gets an in-app notification. Rules
tests: candidate can set their own response; cannot touch other fields; cannot
respond on someone else's interview.

Acceptance for I2:
- Scheduling starts from a job; a hired job is not offered.
- Every shortlisted candidate of the chosen job appears; the C17 cause is named.
- Bulk-invite 3 candidates in one action: 3 Interviews, 3 candidate notifications,
  panel notifications.
- Candidate confirms in one browser profile; recruiter sees "Confirmed" after reload.
- Candidate DOM contains no panel score or comment.
- Rules tests pass.
```

---

## 4. Batch I3: Panel members and scoring (about 2 days)

```
Batch I3. Panel scoring. Read open-rows-by-stage.md INT-3 and
wave-g-phase-3-4-closeout G6 if present in docs/.

I3.1 Per-panelist score documents (INT-3). Replace the shared scores array that
recordPanelScore rewrites with Interviews/{id}/scores/{panelistUid}, doc id bound
to the writer's uid by rule (same pattern as Applications/{id}/ratings). Read path
still reads the legacy array for old interviews (no migration). logAudit on score
create/update. Rules tests: panelist cannot write another uid's doc; a removed
panelist cannot write new scores.

I3.2 Edit panel at any stage (C11). Add and remove panel members on a job's
interviews at any job stage, including after scores exist. Removal only takes the
uid off the active panel list; their score doc stays. Reports and score views show
them as "former panel member". A re-added member sees their old score.

I3.3 Average scoring (C12). For each candidate show the average across all
submitted panel scores (active and former), per criterion if the score has
criteria, with the count of scorers ("3.4 from 4 panelists"). Unscored = null, not
0 and not NaN. Show it on the interview view, ShortlistingPage where interviews are
listed, and the interview report. Sort by average works.

I3.4 Panel comments in the job report (C13). Add panel comments (author, date,
comment, former-member flag) to the job report export: printInterviewReport and the
job's xlsx/csv report, as a column per candidate or a separate sheet, whichever the
current export shape suits.

Acceptance: two browser profiles save scores within seconds, both survive and the
average reflects both; remove one panelist, their score and comment still appear
(as former) in the view and the export; rules tests pass.
```

---

## 5. Batch I4: Staff job view, sharing and exports (about 2 days)

```
Batch I4.

I4.1 Staff job detail view (C6, LL-3). From Job Adverts, staff roles (admin,
recruiter, hiring manager, panel if it exists as a role) open a read-only job page:
JD, requirements, screening questions with their scoring, status, dates, number of
applicants by status, and the applicant list with the existing longlist/shortlist
actions (reuse the components from ApplicationsPage/ShortlistingPage, don't fork
them). The "job spec" button on candidate detail opens this page instead of the
editor. Fix the route guard so HMs aren't bounced. Hide actions a role can't
perform.

I4.2 Export by status (C14). Add a status filter (multi-select, default all) to the
applications export (exportApplicationsXlsx and the CSV path), so you can export
only Shortlisted, only Longlisted, etc. File name includes the status.

I4.3 Share profiles with documents (C9, LL-9). Find why CV and cover letter don't
show in shareCandidateProfile.ts and fix that cause. The shared message includes,
per candidate: profile summary, questionnaire Q&A, and working download links for
CV, cover letter and other documents. Support multiple selected candidates in one
share. mailto: cannot attach files, so use links; check the links work for a
recipient who isn't signed in, and if Storage rules block that, report it (don't
loosen storage.rules to public). If the F0 sender works, add a "Send via
Autumhire" option through a callable Cloud Function that attaches the files;
otherwise leave LL-9 PARTIAL with TODO(SMTP).

I4.4 Job alert link (C3). The job alert notification/email content in
jobAlertService (and the function that sends alerts, if any) includes the job
title and a direct link to the public job page. Use one app base URL constant.

I4.5 Location dropdown (C2). Replace the free-text location in CreateJob with a
select fed from src/config/locations.ts. LIST: [Maina to paste the list from the
client's old website here]. Keep the job board's location filter on the same list.
Existing jobs with free-text locations still display and stay editable (show the
old value as an extra option).

Acceptance: an HM opens a job from Job Adverts, sees JD + questions + counts and
shortlists a candidate there; exporting Shortlisted only yields only shortlisted
rows; a shared profile email shows working CV and cover letter links; the job
alert body contains the job URL; location is a dropdown.
```

---

## 6. Batch I5: SEC-3 role permissions (about 1.5 to 2 days, two stops)

```
Batch I5. SEC-3: recruiters and hiring managers have identical write rights in
firestore.rules for Requisitions, Jobs, Applications and Offers; the UI only
separates them cosmetically (DutyBanner).

Stage A (stop after this). Trace every write each role performs today: grep the
services and pages for each collection, list the call site, which role reaches it
in the UI, and which fields it writes (including the new I2/I3 paths). Produce
docs/sec-3-permission-matrix.md: rows = collection + operation (+ field group
where it matters, e.g. Applications status vs ratings), columns = candidate,
recruiter, hiring manager, panel, admin. Flag every HM write that would break
under a stricter rule. Do not change firestore.rules yet. Report and stop.

Stage B (after Maina approves the matrix). Implement the matrix in
firestore.rules with helper functions (isRecruiter(), isHiringManager(),
changedOnly([...])). Rules tests for each allowed and each denied cell.
Run the full rules suite and the coverage sweep. Then walk the app as an HM and as
a recruiter through: raise/approve requisition, create/publish job, longlist,
shortlist, rate, schedule interview, score, offer approval. Report anything that
now fails.

Acceptance: every cell of the matrix has a passing allow or deny test; the HM and
recruiter walkthroughs complete; SEC-3 row updated.
```

Why I5 comes after I2 to I4 rather than first: those batches add new write paths
(interview responses, score docs, panel edits). Locking roles down first means
redoing the matrix. If you'd rather do SEC-3 first for UAT, run Stage A now (it's
read-only) and Stage B last.

---

## 7. Batch I6: Remaining small Phase 1 to 5 rows (about 1.5 days)

```
Batch I6. Each is small; one commit each.

I6.1 JE-2 + JA-2: add `grade` to Job, a field in CreateJob, block publish without
it (same shape as the title/location/description checks), show it on the staff
job view from I4.1. Existing jobs without a grade still load.
I6.2 APP-3: per-job toggle "Allow other supporting documents" in CreateJob; multi
PDF input in ApplicationForm (max 5, 10 MB each, check storage.rules covers the
path); pass to applyToJob's otherFiles; list on CandidateDetail with downloads.
I6.3 SL-6: bio-data status read for a not-yet-created doc is denied and the error
swallowed. Fix the read (rule allows the candidate to read their own non-existent
path / use a query the rule permits) and surface errors.
I6.4 JA-11: per-answer re-scoring control (already on CandidateDetail) also on the
long-listing screen; reuse the component.
I6.5 JA-7: the auto-close write's error is swallowed; log it and show it to staff.
Write (don't deploy) a scheduled Cloud Function that closes jobs past their closing
date, and note it in the report as needing deploy.
I6.6 PR-3 + JE-3: a recruiter-raised requisition must name the hiring manager;
confirmation and grade-approval notices go to that HM; the HM queue shows
requisitions where hiringManagerId == me. Check what Wave B (ecb23ad) already did
and only fill the gap.

Acceptance per item as in docs/open-rows-by-stage.md; each row updated in
traceability-v2.md.
```

---

## 8. What waits on whom

| Item | Waiting on |
|---|---|
| I4.5 location list | Maina: the list (or URL) from the client's old website |
| I2.4, I4.3, I4.4 sending | Confirmation that the F0 SMTP sender is live (I2.0 reports it) |
| I5 Stage B | Maina approves the permission matrix |
| JA-3, JA-15, LL-6 | Client decisions (unchanged) |
| Any rules/indexes/functions change | A deploy by Maina after each batch |
