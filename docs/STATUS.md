# Autumhire ATS: project status

Single source for "where are we". Every Claude Code session updates this file at the end of its batch. Detail lives in the linked docs; keep this file under 150 lines.

**Last updated:** 2026-12-10 by Wave I batch I4
**Branch:** feat/change-requests-wave-a-d
**Last commit:** 548f395 docs(traceability): LL-3 and LL-9 VERIFIED after Wave I I4; recount (before this update)

## 1. Requirements scorecard (110 rows)

Detail: `docs/traceability-v2.md` (recounted from its tables 2026-12-10, after I4 closed LL-3 and LL-9). Open-row notes: `docs/open-rows-by-stage.md`.

| Verdict | Rows |
|---|---|
| VERIFIED (incl. by architecture) | 36 (33 + 3) |
| BUILT UNVERIFIED | 28 |
| OPEN | 32 |
| DEFERRED | 2 |
| NOT A FEATURE | 12 |

## 1b. Test suites (baseline before each batch)

| Suite | Command | Last run | Result |
|---|---|---|---|
| Type check | `npx tsc --noEmit -p tsconfig.app.json` | 2026-12-10 | Pass, 0 errors |
| Firestore rules | `pnpm test:rules` | 2026-12-10 | 111/111 pass (108 + 3 for I4: ProfileShares staff read, candidate denied, no client write) |
| Unit (vitest) | `pnpm test:unit` | 2026-12-10 | 107/107 pass, 12 files (I4 adds export by status, share email builder, location matcher, interview list reads, job alert eligibility) |
| Admin scripts | `pnpm test:scripts` | 2026-12-09 | 4/4 pass (new in I3: migration dry run and apply, C17 check script, on the emulator) |
| Playwright flows | `pnpm test:flows` | 2026-12-10 | **Full run incomplete**: stopped by Claude Code for low machine memory after 29 tests, all passed (applications-page, archiving, client-changes-i1, and all 19 of `client-changes-i4.spec.ts`); the rest crashed with the browser ("Target crashed", 0 ms), not test failures. Earlier the same day on one emulator: I2 + I3 specs 17/17, and every I4 describe passed, C2 twice. Last complete run: 47/47 on 2026-12-09. Re-run in two halves on a freer machine |

## 2. Work tracks

| Track | Brief | Status | Next step |
|---|---|---|---|
| Wave I: client changes Dec 2026 + Phase 1-5 open rows | `docs/wave-i-brief.md` | I1-I4 done (I4 not deployed) | Batch I5 stage A |
| Video interviews | `docs/video-interviews/08-resume-brief.md` | No code yet; R2 setup unconfirmed | Wave 0 after R2 is set up |
| UAT of BUILT UNVERIFIED rows | `docs/traceability-v2.md` §4, `docs/post-merge-clickthrough.md` | Not run | Clickthrough on deployed site |
| Reports / admin rows (REP, SEC-4, DTM, FLEX, BAK, INTG) | `docs/open-rows-by-stage.md` | Not started | After Wave I |

## 3. Wave I batches

| Batch | Scope | Status | Commit | Auditor run |
|---|---|---|---|---|
| I1 | Quick fixes: close/cancel job, Applied→New, bulk New, clickable names, CV names, date question | Done (C8 cause unconfirmed, see §4) | ec9625e..588e313 (16 commits) | wave-auditor 2026-12-09: 0 P0, 2 P1, 14 P2. In-scope fixes: 7e1bd9f, 5ad0d44, c301d90, 99adda1, 19b3e0b, e7f3754, 588e313. Out of scope, untouched: HM Confirm button invisible, dead `autumn-*` colour classes, hover-only actions elsewhere |
| I2 | Interviews per job, invites, candidate confirm/decline | Done (C17 cause unproven in production, see §4) | 6f75007..0b52a9a (11 commits) | wave-auditor 2026-12-09: 0 P0, 3 P1, 11 P2. In-scope fixes: b0b46ca, 3e35a86, 11faa22, 3e78624, 36a8837, STATUS 0b52a9a. Not fixed: C17 production cause and API-level panel data (decisions, §4); double-scheduling guard and response-flip rate limit (P2, logged) |
| I3 | Panel members and scoring; interview staff fields split | Done; rules deployed and production migrated 2026-12-09 | 21689aa..this update (21 commits) | wave-auditor 2026-12-09: 0 P0, 4 P1, 9 P2. Fixed (#1-#11): 94af1cd, 0e72c1b, 04e50f2, b859cd2, 1feffb4, 939c283, 8784114, 10d7639, 661a340, 18fb9cf, 61645bc. Not fixed: #12 (this update), #13 (moved to I4) |
| I4 | Staff job page (C6, LL-3), export by status (C14), Send via Autumhire with attachments (C9, LL-9), job alert link (C3), location type-ahead (C2), light interview list reads (audit I3 #13) | Done, not deployed; full flow run incomplete (memory, see 1b) | db3e65f..this update (16 commits) | wave-auditor 2026-12-10: 0 P0, 3 P1, 10 P2. Fixed: #1 0ed8b94 (+29fa8b6), #2 84694dc, #3/#4 d859200, #6 33f0b0a, #8 2438e93, #9 c593ab4, #11 66b24b8, #13 (this update). Not fixed: #5 HM has no job list (I5), #7 country filter vs city-only old locations, #10 20 MB cap vs ~27 MB encoded (decision), #12 new buttons copy neighbours' gray classes |
| I5 | SEC-3 role permissions (two stops). Interim rule from I3 to revisit: any staff member may add or remove someone else on a panel, never themselves; decide which roles may edit panels | Not started | | |
| I6 | Remaining small Phase 1-5 rows | Not started | | |

## 4. Waiting on

| Item | Waiting on |
|---|---|
| C8 (bulk New) | Maina: which screen and role the client was on; no New-specific block exists on Applications |
| C17 cause in production | Client: retry scheduling on the deployed scheduler and report any shortlisted candidate still missing (job + name). Production check 2026-12-09 found no Application without `appliedAt` and no odd status in 19 docs, so neither suspected shape is present now: `docs/c17-production-check-2026-12-09.md` |
| I5 stage B | Maina approves the permission matrix |
| I4 share cap | Maina: keep 20 MB of attachments (about 27 MB once encoded, over many 25 MB inbox limits) or lower to 15 MB |
| I4 live send | First real Send via Autumhire on the deployed site, to a Gmail and an Outlook address: attachments arrive, alert link clickable |
| JA-3, JA-15, LL-6, REP-8, BAK-1, INTG-1/2, DTM-4 | Client decisions |
| Video interviews | Cloudflare R2 bucket and keys |

## 5. Deploy log

Building is not deploying. Record each target when it actually ships.

| Date | Frontend | Rules | Indexes | Functions | Storage CORS | Notes |
|---|---|---|---|---|---|---|
| 2026-12-10 | **Not deployed yet**: I4 staff job page, exports, Send via Autumhire, alert link, location type-ahead | Deployed 2026-12-10 (ProfileShares block; file as of 8c0f84b, no uncommitted edits) | Not needed | Deployed 2026-12-10: `shareCandidateProfiles` only (new callable, Node 22, us-central1; SMTP_PASSWORD access granted to the compute service account) | Not needed | Order: rules (done), then functions (done; only `functions:shareCandidateProfiles`, so nothing uncommitted from the video-interview session ships; still no artifact cleanup policy in us-central1, the deploy's closing error), then frontend. Functions before frontend: the new Send button calls the function. |
| 2026-12-09 | Deployed 2026-12-09 (merged by Maina): I3 panel edits, panel average, staff/details, Panel comments sheet | Deployed 2026-12-09 (staff/details, active-panel scoring, panel edits, staff-only fields refused on the parent) | Not needed | Not needed (none changed) | Not needed | Order: rules, then frontend (same push as I1/I2/HF), then the migration script. Rules are live. Migration applied 2026-12-09: 3 interviews migrated, 0 failed (staff fields moved to staff/details, empty legacy scores arrays deleted, panelIds added). Frontend merged and deployed 2026-12-09 (branch at 9194acd). Rules first: the I3 frontend writes staff/details, which the old rules refuse. Until old tabs reload, they cannot schedule or complete interviews (fails loudly, leaks nothing). |
| 2026-12-09 | Deployed 2026-12-09 with I3: I2 scheduler, invites, candidate confirm/decline | Deployed 2026-12-09 (candidate response rule; staff cannot write it) | Not needed | Deployed 2026-12-09 on Node 22 (all five; `notifyInterviewResponse` new) | Not needed | Order: rules, then functions, then frontend. Rules, functions and frontend are live. Functions moved to Node 22 (Node 20 decommissioned). No artifact cleanup policy in us-central1 yet. |
| 2026-12-09 | Deployed 2026-12-09 with I3: HF1/HF5/HF6/HF8 also change the UI (apply-page wording, admin candidate page, funnel label, palette colours and always-visible row actions) | Not needed | Not needed | Not needed | Not needed | HF batch is frontend-only too; ships with the same frontend deploy as I1. |
| 2026-12-09 | Deployed 2026-12-09 with I3 (I1 is frontend-only) | Not needed | Not needed | Not needed | Not needed | I1 needs a frontend deploy only. Bucket CORS must already cover the deployed domain for the CV downloads. |

## 6. Next

Batch I5 stage A.
