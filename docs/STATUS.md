# Autumhire ATS: project status

Single source for "where are we". Every Claude Code session updates this file at the end of its batch. Detail lives in the linked docs; keep this file under 150 lines.

**Last updated:** 2026-12-10, I5 deploy recorded
**Branch:** feat/change-requests-wave-a-d
**Last commit:** 534f185 docs(status): I5 stage B done (before this update)

## 1. Requirements scorecard (110 rows)

Detail: `docs/traceability-v2.md` (recounted from its tables 2026-12-10, after I5 stage B closed SEC-3, PR-3, JE-3 and SL-7). Open-row notes: `docs/open-rows-by-stage.md`.

| Verdict | Rows |
|---|---|
| VERIFIED (incl. by architecture) | 40 (37 + 3) |
| BUILT UNVERIFIED | 27 |
| OPEN | 29 |
| DEFERRED | 2 |
| NOT A FEATURE | 12 |

## 1b. Test suites (baseline before each batch)

| Suite | Command | Last run | Result |
|---|---|---|---|
| Type check | `npx tsc --noEmit -p tsconfig.app.json` | 2026-12-10 | Pass, 0 errors |
| Firestore + Storage rules | `pnpm test:rules` | 2026-12-10 | 229/229 pass, 3 files: `firestore-rules`, `sec3-rules` (one allow + one deny per matrix cell), `storage-rules` (new; the script now starts the Storage emulator too) |
| Unit (vitest) | `pnpm test:unit` | 2026-12-10 | 132/132 pass, 15 files (I5 adds `permissions`, 7, and `shareScope`, 4) |
| Admin scripts | `pnpm test:scripts` | 2026-12-10 | 6/6 pass (I5 adds the `hiringTeamIds` backfill: dry run writes nothing; apply, then a re-run finds nothing to do) |
| Playwright flows | `pnpm test:flows` | 2026-12-10 | **84/84 pass, twice**, full suite in two halves (30 + 54) on one emulator, after the I5 auditor fixes; new `sec-3-roles.spec.ts` 12/12. Existing specs reseeded for the SEC-3 rules (Applications/Offers seeded past the rules, HMs put on the jobs they act on, unique upload names) |

## 2. Work tracks

| Track | Brief | Status | Next step |
|---|---|---|---|
| Wave I: client changes Dec 2026 + Phase 1-5 open rows | `docs/wave-i-brief.md` | I1-I5 done and deployed (I4, C8b, I5 frontend via PR #27) | I6 |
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
| I6 | Remaining small Phase 1-5 rows | Not started | | |

## 4. Waiting on

| Item | Waiting on |
|---|---|
| C8 (bulk New) | Client: retry on the deployed C8b build. Likely cause: their build predated I1 (2026-12-09), where Apply with no action chosen did nothing and success showed no toast. Now every bulk move confirms, greys out what can't apply and reports moved/skipped |
| C17 cause in production | Client: retry scheduling on the deployed scheduler and report any shortlisted candidate still missing (job + name). Production check 2026-12-09 found no Application without `appliedAt` and no odd status in 19 docs, so neither suspected shape is present now: `docs/c17-production-check-2026-12-09.md` |
| SEC-3 Q6: mandatory offer approval | Client: must every offer be approved by an HM? Approval stays optional; mandatory is `OFFER_APPROVAL_REQUIRED` in `src/lib/permissions.ts` plus `offerApprovalRequired()` in `firestore.rules` |
| SEC-3 later read scoping | Next batch: Interviews, Offers, BioData, ProfileShares and ReferenceChecks reads are still staff-wide. Maina to decide (audit P2-3): Applications `comments`/`ratings` reads are staff-wide too, so an HM off a job can read its shortlisting rationale via an Interview's `applicationId`. Users docs (PII) readable by staff, flagged in the matrix |
| SEC-3 panel/approver outside the team | Maina to decide (audit P2-6): an HM put on a panel or named offer approver but not on the job's hiring team cannot open that candidate. Either limit the panel picker and approver list to the hiring team, or add panel members and approvers to `hiringTeamIds` |
| SEC-3 production checks | Rules live 2026-12-10. As an HM: load Shortlisting and My Jobs (the per-job `get()` list rule passed on the emulator only), and bulk-reject more than 25 on one job (100-write chunks; the emulator test covers 25). Retry a candidate apply after a mid-way failure (S1: overwrite refused) |
| I4 live send | First real Send via Autumhire on the deployed site, to a Gmail and an Outlook address: attachments arrive, alert link clickable. Then revisit the 15 MB cap (about 20.4 MB encoded; 12 MB if a 20 MB inbox bounces it) |
| JA-3, JA-15, LL-6, REP-8, BAK-1, INTG-1/2, DTM-4 | Client decisions |
| Video interviews | Cloudflare R2 bucket and keys |

## 5. Deploy log

Building is not deploying. Record each target when it actually ships.

| Date | Frontend | Rules | Indexes | Functions | Storage CORS | Notes |
|---|---|---|---|---|---|---|
| 2026-12-10 (I5 stage B) | Merged to main 2026-12-10 (PR #27, 1f6d8cc, same content as 534f185): `hiringTeamIds` on save, /hiring/jobs, role-gated UI, per-job HM reads, unique upload names, publish scopes the requisition HM | Deployed 2026-12-10: Firestore (SEC-3 matrix) and Storage (S1 create-only, S4); both files as of afdbe21, no uncommitted edits | Not needed | Deployed 2026-12-10: `shareCandidateProfiles` only (F6 scope check; exit 1 was only the missing artifact cleanup policy, set afterwards 2026-12-10: us-central1 `gcf-artifacts` deletes images older than 1 day) | Not needed | **Done in order** (Maina): frontend merge, backfill (dry run, then `--apply`: 25 jobs scanned, 25 written, 0 failed; 8 jobs with nobody in scope: JOB-2026-0001..0004, 0008, 0009, 0024, 0025; 6 "requisition not found" were legacy jobs whose `requisitionId` is their own job id; 4 HMs from the legacy requisition creator), Firestore rules, Storage rules, function. Planned **order:** 1. Frontend (works under the old and the new rules). 2. `node scripts/backfill-hiring-team-ids.cjs <key>` dry run, read its lists, then `--apply` (Maina). 3. `firebase deploy --only firestore:rules`, then `--only storage`. 4. `firebase deploy --only functions:shareCandidateProfiles`. Then the production checks in §4. **Can go alone first:** the self-reactivation fix (fec8782) is rules only, and the rules at fec8782 are the live rules (8c0f84b) plus M2 alone: `git show fec8782:firestore.rules > firestore.rules`, deploy firestore:rules, `git checkout firestore.rules` (check nobody has uncommitted rules edits first). Skipping the backfill before the rules leaves HMs without candidates on older jobs (the app names the job, nothing leaks). |
| 2026-12-10 (C8b) | Merged to main 2026-12-10 (PR #27): bulk move-back, confirm and greyed actions, location Enter fix, 15 MB share texts | Not needed (no rules change) | Not needed | Deployed 2026-12-10: `shareCandidateProfiles` only (15 MB cap; functions/ as of 76357a3, no uncommitted edits; exit 1 was only the missing artifact cleanup policy) | Not needed | Order: function (done), then frontend, so the dialog's 15 MB matches what the function sends. Bulk enforcement is in the client service; rules still allow any staff status write (I5). |
| 2026-12-10 | Merged to main 2026-12-10 (PR #27): I4 staff job page, exports, Send via Autumhire, alert link, location type-ahead | Deployed 2026-12-10 (ProfileShares block; file as of 8c0f84b, no uncommitted edits) | Not needed | Deployed 2026-12-10: `shareCandidateProfiles` only (new callable, Node 22, us-central1; SMTP_PASSWORD access granted to the compute service account) | Not needed | Order: rules (done), then functions (done; only `functions:shareCandidateProfiles`, so nothing uncommitted from the video-interview session ships; still no artifact cleanup policy in us-central1, the deploy's closing error), then frontend. Functions before frontend: the new Send button calls the function. |
| 2026-12-09 | Deployed 2026-12-09 (merged by Maina): I3 panel edits, panel average, staff/details, Panel comments sheet | Deployed 2026-12-09 (staff/details, active-panel scoring, panel edits, staff-only fields refused on the parent) | Not needed | Not needed (none changed) | Not needed | Order: rules, then frontend (same push as I1/I2/HF), then the migration script. Rules are live. Migration applied 2026-12-09: 3 interviews migrated, 0 failed (staff fields moved to staff/details, empty legacy scores arrays deleted, panelIds added). Frontend merged and deployed 2026-12-09 (branch at 9194acd). Rules first: the I3 frontend writes staff/details, which the old rules refuse. Until old tabs reload, they cannot schedule or complete interviews (fails loudly, leaks nothing). |
| 2026-12-09 | Deployed 2026-12-09 with I3: I2 scheduler, invites, candidate confirm/decline | Deployed 2026-12-09 (candidate response rule; staff cannot write it) | Not needed | Deployed 2026-12-09 on Node 22 (all five; `notifyInterviewResponse` new) | Not needed | Order: rules, then functions, then frontend. Rules, functions and frontend are live. Functions moved to Node 22 (Node 20 decommissioned). No artifact cleanup policy in us-central1 yet. |
| 2026-12-09 | Deployed 2026-12-09 with I3: HF1/HF5/HF6/HF8 also change the UI (apply-page wording, admin candidate page, funnel label, palette colours and always-visible row actions) | Not needed | Not needed | Not needed | Not needed | HF batch is frontend-only too; ships with the same frontend deploy as I1. |
| 2026-12-09 | Deployed 2026-12-09 with I3 (I1 is frontend-only) | Not needed | Not needed | Not needed | Not needed | I1 needs a frontend deploy only. Bucket CORS must already cover the deployed domain for the CV downloads. |

## 6. Next

Batch I6. Nothing pending deploy. Run the SEC-3 production checks in §4; give the 8 jobs with nobody in scope a hiring team where an HM needs access.
