# Autumhire ATS: project status

Single source for "where are we". Every Claude Code session updates this file at the end of its batch. Detail lives in the linked docs; keep this file under 150 lines.

**Last updated:** 2026-12-09 by Wave I batch I3
**Branch:** feat/change-requests-wave-a-d
**Last commit:** b1fdd76 docs(traceability): INT-3 and INT-4 VERIFIED after Wave I I3; recount (before this update)

## 1. Requirements scorecard (110 rows)

Detail: `docs/traceability-v2.md` (recounted from its tables 2026-12-09, after I3 closed INT-3 and INT-4). Open-row notes: `docs/open-rows-by-stage.md`.

| Verdict | Rows |
|---|---|
| VERIFIED (incl. by architecture) | 34 (31 + 3) |
| BUILT UNVERIFIED | 28 |
| OPEN | 34 |
| DEFERRED | 2 |
| NOT A FEATURE | 12 |

## 1b. Test suites (baseline before each batch)

| Suite | Command | Last run | Result |
|---|---|---|---|
| Type check | `npx tsc --noEmit -p tsconfig.app.json` | 2026-12-09 | Pass, 0 errors |
| Firestore rules | `pnpm test:rules` | 2026-12-09 | 108/108 pass (87 + 21 for I3: active-panel scoring, panel edits, staff/details, staff-only fields refused on the parent) |
| Unit (vitest) | `pnpm test:unit` | 2026-12-09 | 63/63 pass (adds panel average and merge, panel comment rows, print report, xlsx sheet) |
| Admin scripts | `pnpm test:scripts` | 2026-12-09 | 4/4 pass (new in I3: migration dry run and apply, C17 check script, on the emulator) |
| Playwright flows | `pnpm test:flows` | 2026-12-09 | 47/47 pass in one full run (39 + 8 in `interviews-i3.spec.ts`); includes `pnpm build`. The I2 and I3 specs also pass twice in a row against one emulator |

## 2. Work tracks

| Track | Brief | Status | Next step |
|---|---|---|---|
| Wave I: client changes Dec 2026 + Phase 1-5 open rows | `docs/wave-i-brief.md` | I1, I2, I3 done | Batch I4 |
| Video interviews | `docs/video-interviews/08-resume-brief.md` | No code yet; R2 setup unconfirmed | Wave 0 after R2 is set up |
| UAT of BUILT UNVERIFIED rows | `docs/traceability-v2.md` §4, `docs/post-merge-clickthrough.md` | Not run | Clickthrough on deployed site |
| Reports / admin rows (REP, SEC-4, DTM, FLEX, BAK, INTG) | `docs/open-rows-by-stage.md` | Not started | After Wave I |

## 3. Wave I batches

| Batch | Scope | Status | Commit | Auditor run |
|---|---|---|---|---|
| I1 | Quick fixes: close/cancel job, Applied→New, bulk New, clickable names, CV names, date question | Done (C8 cause unconfirmed, see §4) | ec9625e..588e313 (16 commits) | wave-auditor 2026-12-09: 0 P0, 2 P1, 14 P2. In-scope fixes: 7e1bd9f, 5ad0d44, c301d90, 99adda1, 19b3e0b, e7f3754, 588e313. Out of scope, untouched: HM Confirm button invisible, dead `autumn-*` colour classes, hover-only actions elsewhere |
| I2 | Interviews per job, invites, candidate confirm/decline | Done (C17 cause unproven in production, see §4) | 6f75007..0b52a9a (11 commits) | wave-auditor 2026-12-09: 0 P0, 3 P1, 11 P2. In-scope fixes: b0b46ca, 3e35a86, 11faa22, 3e78624, 36a8837, STATUS 0b52a9a. Not fixed: C17 production cause and API-level panel data (decisions, §4); double-scheduling guard and response-flip rate limit (P2, logged) |
| I3 | Panel members and scoring; interview staff fields split | Done (production migration still to run, see §4) | 21689aa..this update (21 commits) | wave-auditor 2026-12-09: 0 P0, 4 P1, 9 P2. Fixed (#1-#11): 94af1cd, 0e72c1b, 04e50f2, b859cd2, 1feffb4, 939c283, 8784114, 10d7639, 661a340, 18fb9cf, 61645bc. Not fixed: #12 (this update), #13 (moved to I4) |
| I4 | Staff job view, sharing, exports, location list, alert link. Plus audit I3 #13: every `getInterviews()` caller now reads scores and staff/details per interview (2N+1 reads), including dashboards and ReportsPage that use neither; add a light read for those | Not started | | |
| I5 | SEC-3 role permissions (two stops). Interim rule from I3 to revisit: any staff member may add or remove someone else on a panel, never themselves; decide which roles may edit panels | Not started | | |
| I6 | Remaining small Phase 1-5 rows | Not started | | |

## 4. Waiting on

| Item | Waiting on |
|---|---|
| C8 (bulk New) | Maina: which screen and role the client was on; no New-specific block exists on Applications |
| I4.5 location list | Maina: list from the client's old website |
| C17 cause in production | Maina: run `node scripts/check-applications-shape.cjs serviceAccountKey.json` (read-only, any time) and share the output. It lists Applications with no `appliedAt`, statuses outside the union, and odd casing |
| Run the interview migration | Maina, after the I3 rules and frontend are live: `node scripts/migrate-interview-staff-fields.cjs serviceAccountKey.json` (dry run), read it, then add `--apply`. Moves questions/notes/result/scores off the candidate-readable Interview doc and adds `panelIds`. Panel names stay visible to the candidate by design |
| I5 stage B | Maina approves the permission matrix |
| JA-3, JA-15, LL-6, REP-8, BAK-1, INTG-1/2, DTM-4 | Client decisions |
| Video interviews | Cloudflare R2 bucket and keys |

## 5. Deploy log

Building is not deploying. Record each target when it actually ships.

| Date | Frontend | Rules | Indexes | Functions | Storage CORS | Notes |
|---|---|---|---|---|---|---|
| 2026-12-09 | Not deployed: I3 panel edits, panel average, staff/details, Panel comments sheet | Deployed 2026-12-09 (staff/details, active-panel scoring, panel edits, staff-only fields refused on the parent) | Not needed | Not needed (none changed) | Not needed | Order: rules, then frontend (same push as I1/I2/HF), then the migration script. Rules are live; until the frontend is pushed, the live (pre-I3) frontend cannot schedule or complete interviews. Rules first: the I3 frontend writes staff/details, which the old rules refuse. Until old tabs reload, they cannot schedule or complete interviews (fails loudly, leaks nothing). |
| 2026-12-09 | Not deployed: I2 scheduler, invites, candidate confirm/decline | Deployed 2026-12-09 (candidate response rule; staff cannot write it) | Not needed | Deployed 2026-12-09 on Node 22 (all five; `notifyInterviewResponse` new) | Not needed | Order: rules, then functions, then frontend. Rules and functions are live; frontend still to push. Functions moved to Node 22 (Node 20 decommissioned). No artifact cleanup policy in us-central1 yet. |
| 2026-12-09 | Not deployed: HF1/HF5/HF6/HF8 also change the UI (apply-page wording, admin candidate page, funnel label, palette colours and always-visible row actions) | Not needed | Not needed | Not needed | Not needed | HF batch is frontend-only too; ships with the same frontend deploy as I1. |
| 2026-12-09 | Not deployed (I1 is frontend-only) | Not needed | Not needed | Not needed | Not needed | I1 needs a frontend deploy only. Bucket CORS must already cover the deployed domain for the CV downloads. |

## 6. Next

Batch I4.
