# Autumhire ATS: project status

Single source for "where are we". Every Claude Code session updates this file at the end of its batch. Detail lives in the linked docs; keep this file under 150 lines.

**Last updated:** 2026-12-09 by the requirements audit
**Branch:** feat/change-requests-wave-a-d
**Last commit:** e99cd99 chore: ignore local env file and test leftovers, 2026-12-09

## 1. Requirements scorecard (110 rows)

Detail: `docs/traceability-v2.md`. Open-row notes: `docs/open-rows-by-stage.md`.

| Verdict | Rows |
|---|---|
| VERIFIED (incl. by architecture) | 29 |
| BUILT UNVERIFIED | 29 |
| OPEN | 38 |
| DEFERRED | 2 |
| NOT A FEATURE | 12 |

## 1b. Test suites (baseline before each batch)

| Suite | Command | Last run | Result |
|---|---|---|---|
| Type check | `npx tsc --noEmit -p tsconfig.app.json` | | |
| Firestore rules | `pnpm test:rules` | | |
| Playwright flows | `pnpm test:flows` | | |

## 2. Work tracks

| Track | Brief | Status | Next step |
|---|---|---|---|
| Wave I: client changes Dec 2026 + Phase 1-5 open rows | `docs/wave-i-brief.md` | Not started | Batch I1 |
| Video interviews | `docs/video-interviews/08-resume-brief.md` | No code yet; R2 setup unconfirmed | Wave 0 after R2 is set up |
| UAT of BUILT UNVERIFIED rows | `docs/traceability-v2.md` §4, `Claude outputs/post-merge-clickthrough.md` | Not run | Clickthrough on deployed site |
| Reports / admin rows (REP, SEC-4, DTM, FLEX, BAK, INTG) | `docs/open-rows-by-stage.md` | Not started | After Wave I |

## 3. Wave I batches

| Batch | Scope | Status | Commit | Auditor run |
|---|---|---|---|---|
| I1 | Quick fixes: close/cancel job, Applied→New, bulk New, clickable names, CV names, date question | Not started | | |
| I2 | Interviews per job, invites, candidate confirm/decline | Not started | | |
| I3 | Panel members and scoring | Not started | | |
| I4 | Staff job view, sharing, exports, location list, alert link | Not started | | |
| I5 | SEC-3 role permissions (two stops) | Not started | | |
| I6 | Remaining small Phase 1-5 rows | Not started | | |

## 4. Waiting on

| Item | Waiting on |
|---|---|
| I4.5 location list | Maina: list from the client's old website |
| I2 email sending | Confirm SMTP sender is live (I2.0 checks) |
| I5 stage B | Maina approves the permission matrix |
| JA-3, JA-15, LL-6, REP-8, BAK-1, INTG-1/2, DTM-4 | Client decisions |
| Video interviews | Cloudflare R2 bucket and keys |

## 5. Deploy log

Building is not deploying. Record each target when it actually ships.

| Date | Frontend | Rules | Indexes | Functions | Storage CORS | Notes |
|---|---|---|---|---|---|---|
| | | | | | | |

## 6. Next

Batch I1 of Wave I.
