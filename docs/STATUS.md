# Autumhire ATS: project status

Single source for "where are we". Every Claude Code session updates this file at the end of its batch. Detail lives in the linked docs; keep this file under 150 lines.

**Last updated:** 2026-12-10, I6 functions deployed, backfill checked (nothing to add); frontend pending
**Branch:** feat/change-requests-wave-a-d
**Last commit:** 905f52d feat(scripts): I6 follow-up F3 (code; this update is the docs commit after it)

## 1. Requirements scorecard (110 rows)

Detail: `docs/traceability-v2.md` (recounted from its tables 2026-12-10, after I6 closed JE-2, JA-2, JA-7, JA-11, APP-3 and SL-6). Open-row notes: `docs/open-rows-by-stage.md`.

| Verdict | Rows |
|---|---|
| VERIFIED (incl. by architecture) | 46 (43 + 3) |
| BUILT UNVERIFIED | 27 |
| OPEN | 23 |
| DEFERRED | 2 |
| NOT A FEATURE | 12 |

## 1b. Test suites (baseline before each batch)

| Suite | Command | Last run | Result |
|---|---|---|---|
| Type check | `npx tsc --noEmit -p tsconfig.app.json` | 2026-12-10 | Pass, 0 errors |
| Firestore + Storage rules | `pnpm test:rules` | 2026-12-10 | 241/241 pass, 3 files: `firestore-rules`, `sec3-rules` (one allow + one deny per matrix cell; I6 adds M12h, SL-6, APP-3, M12i), `storage-rules` |
| Unit (vitest) | `pnpm test:unit` | 2026-12-10 | 167/167 pass, 20 files (I6 adds `advertCompleteness`, `supportingDocuments`, `jobAutoClose`; follow-up adds `hiringTeamMerge` 6, `offerRecipient` 16; needs no `functions/node_modules`) |
| Admin scripts | `pnpm test:scripts` | 2026-12-10 | 11/11 pass (I6 adds `jobAutoClose.emulator`, 3; follow-up F3 adds the backfill's panels-and-approvers dry run and --apply, 2) |
| Playwright flows | `pnpm test:flows` | 2026-12-10 | **99/99 pass, twice**, full suite in two halves (59 + 40) on one emulator, after the I6 follow-up; new `client-changes-i6f.spec.ts` 3/3 (stale edit, explicit removal, offer-notice recipient) |

## 2. Work tracks

| Track | Brief | Status | Next step |
|---|---|---|---|
| Wave I: client changes Dec 2026 + Phase 1-5 open rows | `docs/wave-i-brief.md` | I1-I6 done; I1-I5 deployed, I6 not deployed (§5) | Deploy I6; then read scoping (I5c) |
| Video interviews | `docs/video-interviews/08-resume-brief.md` | No code yet; R2 setup unconfirmed | Wave 0 after R2 is set up |
| UAT of BUILT UNVERIFIED rows | `docs/traceability-v2.md` §4, `docs/post-merge-clickthrough.md` | Not run | Clickthrough on deployed site |
| Reports / admin rows (REP, SEC-4, DTM, FLEX, BAK, INTG) | `docs/open-rows-by-stage.md` | Not started | After Wave I |

## 3. Wave I batches

| Batch | Scope | Status | Commit | Auditor run |
|---|---|---|---|---|
| I1 | Quick fixes: close/cancel job, Applied→New, bulk New, clickable names, CV names, date question | Done (C8 cause unconfirmed, see §4) | ec9625e..588e313 (16 commits) | wave-auditor 2026-12-09: 0 P0, 2 P1, 14 P2. In-scope fixes: 7e1bd9f, 5ad0d44, c301d90, 99adda1, 19b3e0b, e7f3754, 588e313. Out of scope, untouched: HM Confirm button invisible, dead `autumn-*` colour classes, hover-only actions elsewhere |
| I2 | Interviews per job, invites, candidate confirm/decline | Done (C17 cause unproven in production, see §4) | 6f75007..0b52a9a (11 commits) | wave-auditor 2026-12-09: 0 P0, 3 P1, 11 P2. In-scope fixes: b0b46ca, 3e35a86, 11faa22, 3e78624, 36a8837, STATUS 0b52a9a. Not fixed: C17 production cause and API-level panel data (decisions, §4); double-scheduling guard and response-flip rate limit (P2, logged) |
| I3 | Panel members and scoring; interview staff fields split | Done; rules deployed and production migrated 2026-12-09 | 21689aa..this update (21 commits) | wave-auditor 2026-12-09: 0 P0, 4 P1, 9 P2. Fixed (#1-#11): 94af1cd, 0e72c1b, 04e50f2, b859cd2, 1feffb4, 939c283, 8784114, 10d7639, 661a340, 18fb9cf, 61645bc. Not fixed: #12 (this update), #13 (moved to I4) |
| I4 | Staff job page (C6, LL-3), export by status (C14), Send via Autumhire with attachments (C9, LL-9), job alert link (C3), location type-ahead (C2), light interview list reads (audit I3 #13) | Done; deployed 2026-12-10 (frontend PR #27); full flow run incomplete (memory, see 1b) | db3e65f..this update (16 commits) | wave-auditor 2026-12-10: 0 P0, 3 P1, 10 P2. Fixed: #1 0ed8b94 (+29fa8b6), #2 84694dc, #3/#4 d859200, #6 33f0b0a, #8 2438e93, #9 c593ab4, #11 66b24b8, #13 (this update). Not fixed: #5 HM has no job list (I5), #7 country filter vs city-only old locations, #10 20 MB cap vs ~27 MB encoded (decision), #12 new buttons copy neighbours' gray classes |
| C8b | Bulk move-back (Return to New/Longlist/Shortlist), one enforced transition table, confirm + greyed actions + result toast; 15 MB share cap; C2 Enter race | Done; deployed 2026-12-10 (frontend PR #27) | 32793f2..this update (7 commits) | wave-auditor 2026-12-10: 0 P0, 2 P1, 10 P2. Fixed: #1 #3 #4 #5 #6 #8 #12 2259831, #10 952fccb, #11 2259831 + d4b517e, #2 this update. Not fixed, by decision (Maina, 2026-12-10): #7 Return to Shortlist keeps skipping any candidate with a scheduled interview, declined or past-dated included; the recruiter cancels the interview first. #9 the cap stays 15 MB for now; revisit after the first real send |
| I5 | SEC-3 role permissions. Stage A: `docs/sec-3-permission-matrix.md` (65 write paths, 8 questions). Stage B: the matrix in `firestore.rules` and `storage.rules` cell by cell (helpers `isRecruiter`/`isHiringManager`/`inScope`), HM scope by `Job.hiringTeamIds` + `/hiring/jobs`, backfill script, UI hides §4 bold rows, `shareCandidateProfiles` scope (F6), §6 holes M2/S1/M19c/M19a. Also PR-3 (HM dashboard), JE-3 (grade in the notice), SL-7 (job-page banner) | Stage B done; deployed 2026-12-10 (backfill, rules, storage, function, frontend PR #27) | fec8782..this update (23 commits) | wave-auditor 2026-12-10: 0 P0, 1 P1, 6 P2. Fixed: P1 (stale draft decided who was in scope at publish) c8ea74e + 1bda642, P2-1 (HM could rewind the jobs counter) afdbe21, P2-7 this update. Not fixed: P2-3 and P2-6 (decisions, §4); P2-4 an in-scope HM's status move may replace `statusHistory` wholesale (AuditLog intact); P2-5 `panelRatingAvg` is client-computed and unchecked (pre-existing; now in-scope HMs only) |
| I6 | Small Phase 1-5 rows: panel members and offer approvers join the hiring team (I5 P2-6, M12h); job grade (JE-2, JA-2); other documents (APP-3; already built, the OPEN note was stale); bio-data status read (SL-6); re-score on the long list (JA-11); scheduled auto-close (JA-7, `closeExpiredJobsDaily`) | Done; not deployed | b978b31..4d3c838 (13 commits) | wave-auditor 2026-12-10: 0 P0, 0 P1, 14 P2. Fixed: #4/#5/#9 876bc0a, #8 599d296, #6/#7/#12/#13 aebe674, #11 this update. #1-#3 fixed by the I6 follow-up (F1 6dd384d, F2 da7dadc, F3 905f52d). Not fixed: #10 JA-7 row already says the function is undeployed; #14 a failed fallback close is logged, not shown (the prompt asked for a log; the daily function is the real close) |

## 4. Waiting on

| Item | Waiting on |
|---|---|
| C8 (bulk New) | Client: retry on the deployed C8b build. Likely cause: their build predated I1 (2026-12-09), where Apply with no action chosen did nothing and success showed no toast. Now every bulk move confirms, greys out what can't apply and reports moved/skipped |
| C17 cause in production | Client: retry scheduling on the deployed scheduler and report any shortlisted candidate still missing (job + name). Production check 2026-12-09 found no Application without `appliedAt` and no odd status in 19 docs, so neither suspected shape is present now: `docs/c17-production-check-2026-12-09.md` |
| SEC-3 Q6: mandatory offer approval | Client: must every offer be approved by an HM? Approval stays optional; mandatory is `OFFER_APPROVAL_REQUIRED` in `src/lib/permissions.ts` plus `offerApprovalRequired()` in `firestore.rules` |
| SEC-3 later read scoping | Next batch: Interviews, Offers, BioData, ProfileShares and ReferenceChecks reads are still staff-wide. Maina to decide (audit P2-3): Applications `comments`/`ratings` reads are staff-wide too, so an HM off a job can read its shortlisting rationale via an Interview's `applicationId`. Users docs (PII) readable by staff, flagged in the matrix |
| I6.0 panel/approver joins the team | Placeholder (Maina keeps it), pending the client. Joining gives the HM the whole job's candidates; switch point `ensureOnHiringTeam` |
| JA-7 first scheduled run | After deploying `closeExpiredJobsDaily`: the 00:15 Nairobi run's log line (`closeExpiredJobs`) and AuditLog entries by `system:job-auto-close` |
| SEC-3 production checks | Rules live 2026-12-10. As an HM: load Shortlisting and My Jobs (the per-job `get()` list rule passed on the emulator only), and bulk-reject more than 25 on one job (100-write chunks; the emulator test covers 25). Retry a candidate apply after a mid-way failure (S1: overwrite refused) |
| I4 live send | First real Send via Autumhire on the deployed site, to a Gmail and an Outlook address: attachments arrive, alert link clickable. Then revisit the 15 MB cap (about 20.4 MB encoded; 12 MB if a 20 MB inbox bounces it) |
| JA-3, JA-15, LL-6, REP-8, BAK-1, INTG-1/2, DTM-4 | Client decisions |
| Video interviews | Cloudflare R2 bucket and keys |

## 5. Deploy log

Building is not deploying. Record each target when it actually ships.

| Date | Frontend | Rules | Indexes | Functions | Storage CORS | Notes |
|---|---|---|---|---|---|---|
| 2026-12-10 (I6 follow-up) | **Not deployed.** F1 team merge on save and explicit "remove from team"; F2 Offers-page notice recipient | Not needed (no rule change) | Not needed | Deployed 2026-12-10: `notifyOfferResponse` updated (africa-south1; F2 recipient order; functions/ as of 0f82f9a, no uncommitted edits) | Not needed | **Order:** 1. `firebase deploy --only functions:notifyOfferResponse` (done 2026-12-10; shared the command with I6's `closeExpiredJobsDaily`: `--only functions:notifyOfferResponse,functions:closeExpiredJobsDaily`; check `functions/` for the video session's uncommitted edits first). 2. Frontend (with I6). 3. `node scripts/backfill-hiring-team-ids.cjs <key>` dry run, read it, then `--apply` (Maina). **Dry run done 2026-12-10 on production:** 25 jobs scanned, 25 already complete, 0 to write; panel members/approvers to add 0 (3 skipped, all recruiters on panels of JOB-2026-0017 and -0038); the same 8 empty-scope jobs as I5. `--apply` not needed (would write nothing). Frontend before the backfill: the old frontend's job save overwrites the team, so it could drop what the backfill adds. |
| 2026-12-10 (I6) | **Not deployed.** Grade field and checks, other-document guard, bio-data states, long-list re-scoring, HM lists show expired jobs Closed, re-open with no date clears it | Deployed 2026-12-10 (file as of 876bc0a, no uncommitted edits). Firestore only: BioData read (own missing record via `get()` on the Application), Applications create (APP-3: `otherDocsUrls` at most 5, job toggle), Jobs comment. Storage unchanged | Not needed (the function's `status in` query is single-field) | Deployed 2026-12-10: `closeExpiredJobsDaily` created (us-central1, onSchedule 00:15 Africa/Nairobi; the deploy enabled the Cloud Scheduler API), with `notifyOfferResponse` in one command | Not needed | **Order:** 1. `firebase deploy --only firestore:rules` (done). 2. Frontend (push/merge). 3. `firebase deploy --only functions:closeExpiredJobsDaily` (done 2026-12-10; named, so the video session's uncommitted `functions/` edits do not ship). Rules first: the old frontend never writes more than 5 documents, so it works under the new rules. Then §4 JA-7 check. |
| 2026-12-10 (I5 stage B) | Merged to main 2026-12-10 (PR #27, 1f6d8cc, same content as 534f185): `hiringTeamIds` on save, /hiring/jobs, role-gated UI, per-job HM reads, unique upload names, publish scopes the requisition HM | Deployed 2026-12-10: Firestore (SEC-3 matrix) and Storage (S1 create-only, S4); both files as of afdbe21, no uncommitted edits | Not needed | Deployed 2026-12-10: `shareCandidateProfiles` only (F6 scope check; exit 1 was only the missing artifact cleanup policy, set afterwards 2026-12-10: us-central1 `gcf-artifacts` deletes images older than 1 day) | Not needed | **Done in order** (Maina): frontend merge, backfill (dry run, then `--apply`: 25 jobs scanned, 25 written, 0 failed; 8 jobs with nobody in scope: JOB-2026-0001..0004, 0008, 0009, 0024, 0025; 6 "requisition not found" were legacy jobs whose `requisitionId` is their own job id; 4 HMs from the legacy requisition creator), Firestore rules, Storage rules, function. Planned **order:** 1. Frontend (works under the old and the new rules). 2. `node scripts/backfill-hiring-team-ids.cjs <key>` dry run, read its lists, then `--apply` (Maina). 3. `firebase deploy --only firestore:rules`, then `--only storage`. 4. `firebase deploy --only functions:shareCandidateProfiles`. Then the production checks in §4. **Can go alone first:** the self-reactivation fix (fec8782) is rules only, and the rules at fec8782 are the live rules (8c0f84b) plus M2 alone: `git show fec8782:firestore.rules > firestore.rules`, deploy firestore:rules, `git checkout firestore.rules` (check nobody has uncommitted rules edits first). Skipping the backfill before the rules leaves HMs without candidates on older jobs (the app names the job, nothing leaks). |
| 2026-12-10 (C8b) | Merged to main 2026-12-10 (PR #27): bulk move-back, confirm and greyed actions, location Enter fix, 15 MB share texts | Not needed (no rules change) | Not needed | Deployed 2026-12-10: `shareCandidateProfiles` only (15 MB cap; functions/ as of 76357a3, no uncommitted edits; exit 1 was only the missing artifact cleanup policy) | Not needed | Order: function (done), then frontend, so the dialog's 15 MB matches what the function sends. Bulk enforcement is in the client service; rules still allow any staff status write (I5). |
| 2026-12-10 | Merged to main 2026-12-10 (PR #27): I4 staff job page, exports, Send via Autumhire, alert link, location type-ahead | Deployed 2026-12-10 (ProfileShares block; file as of 8c0f84b, no uncommitted edits) | Not needed | Deployed 2026-12-10: `shareCandidateProfiles` only (new callable, Node 22, us-central1; SMTP_PASSWORD access granted to the compute service account) | Not needed | Order: rules (done), then functions (done; only `functions:shareCandidateProfiles`, so nothing uncommitted from the video-interview session ships; still no artifact cleanup policy in us-central1, the deploy's closing error), then frontend. Functions before frontend: the new Send button calls the function. |
| 2026-12-09 | Deployed 2026-12-09 (merged by Maina): I3 panel edits, panel average, staff/details, Panel comments sheet | Deployed 2026-12-09 (staff/details, active-panel scoring, panel edits, staff-only fields refused on the parent) | Not needed | Not needed (none changed) | Not needed | Order: rules, then frontend (same push as I1/I2/HF), then the migration script. Rules are live. Migration applied 2026-12-09: 3 interviews migrated, 0 failed (staff fields moved to staff/details, empty legacy scores arrays deleted, panelIds added). Frontend merged and deployed 2026-12-09 (branch at 9194acd). Rules first: the I3 frontend writes staff/details, which the old rules refuse. Until old tabs reload, they cannot schedule or complete interviews (fails loudly, leaks nothing). |
| 2026-12-09 | Deployed 2026-12-09 with I3: I2 scheduler, invites, candidate confirm/decline | Deployed 2026-12-09 (candidate response rule; staff cannot write it) | Not needed | Deployed 2026-12-09 on Node 22 (all five; `notifyInterviewResponse` new) | Not needed | Order: rules, then functions, then frontend. Rules, functions and frontend are live. Functions moved to Node 22 (Node 20 decommissioned). No artifact cleanup policy in us-central1 yet. |
| 2026-12-09 | Deployed 2026-12-09 with I3: HF1/HF5/HF6/HF8 also change the UI (apply-page wording, admin candidate page, funnel label, palette colours and always-visible row actions) | Not needed | Not needed | Not needed | Not needed | HF batch is frontend-only too; ships with the same frontend deploy as I1. |
| 2026-12-09 | Deployed 2026-12-09 with I3 (I1 is frontend-only) | Not needed | Not needed | Not needed | Not needed | I1 needs a frontend deploy only. Bucket CORS must already cover the deployed domain for the CV downloads. |

## 6. Next

Read scoping (I5c), then Metrics and Reports. First finish the I6 deploy: the frontend (§5; functions done, backfill not needed).
