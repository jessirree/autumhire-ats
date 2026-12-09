# Autumhire ATS: project status

Single source for "where are we". Every Claude Code session updates this file at the end of its batch. Detail lives in the linked docs; keep this file under 150 lines.

**Last updated:** 2026-12-09 by Wave I batch I1
**Branch:** feat/change-requests-wave-a-d
**Last commit:** 588e313 docs: JA-4 row states which statuses each test covers (audit) (before this update)

## 1. Requirements scorecard (110 rows)

Detail: `docs/traceability-v2.md` (recounted from its tables 2026-12-09, after I1 closed JA-4 and LL-10). Open-row notes: `docs/open-rows-by-stage.md`.

| Verdict | Rows |
|---|---|
| VERIFIED (incl. by architecture) | 31 (28 + 3) |
| BUILT UNVERIFIED | 29 |
| OPEN | 36 |
| DEFERRED | 2 |
| NOT A FEATURE | 12 |

## 1b. Test suites (baseline before each batch)

| Suite | Command | Last run | Result |
|---|---|---|---|
| Type check | `npx tsc --noEmit -p tsconfig.app.json` | 2026-12-09 | Pass, 0 errors |
| Firestore rules | `pnpm test:rules` | 2026-12-09 | 76/76 pass |
| Unit (vitest) | `pnpm test:unit` | 2026-12-09 | 28/28 pass (file naming, date answers, score breakdown) |
| Playwright flows | `pnpm test:flows` | 2026-12-09 | 26/26 pass (18 existing + 8 from I1); includes `pnpm build` |

## 2. Work tracks

| Track | Brief | Status | Next step |
|---|---|---|---|
| Wave I: client changes Dec 2026 + Phase 1-5 open rows | `docs/wave-i-brief.md` | I1 done | Batch I2 |
| Video interviews | `docs/video-interviews/08-resume-brief.md` | No code yet; R2 setup unconfirmed | Wave 0 after R2 is set up |
| UAT of BUILT UNVERIFIED rows | `docs/traceability-v2.md` §4, `Claude outputs/post-merge-clickthrough.md` | Not run | Clickthrough on deployed site |
| Reports / admin rows (REP, SEC-4, DTM, FLEX, BAK, INTG) | `docs/open-rows-by-stage.md` | Not started | After Wave I |

## 3. Wave I batches

| Batch | Scope | Status | Commit | Auditor run |
|---|---|---|---|---|
| I1 | Quick fixes: close/cancel job, Applied→New, bulk New, clickable names, CV names, date question | Done (C8 cause unconfirmed, see §4) | ec9625e..588e313 (16 commits) | wave-auditor 2026-12-09: 0 P0, 2 P1, 14 P2. In-scope fixes: 7e1bd9f, 5ad0d44, c301d90, 99adda1, 19b3e0b, e7f3754, 588e313. Out of scope, untouched: HM Confirm button invisible, dead `autumn-*` colour classes, hover-only actions elsewhere |
| I2 | Interviews per job, invites, candidate confirm/decline | Not started | | |
| I3 | Panel members and scoring | Not started | | |
| I4 | Staff job view, sharing, exports, location list, alert link | Not started | | |
| I5 | SEC-3 role permissions (two stops) | Not started | | |
| I6 | Remaining small Phase 1-5 rows | Not started | | |

## 4. Waiting on

| Item | Waiting on |
|---|---|
| C8 (bulk New) | Maina: which screen and role the client was on; no New-specific block exists on Applications |
| C5 for admin | Maina: admins have no candidate-detail route, so names stay plain text |
| HM Confirm button / dead `autumn-green/red/orange/yellow` classes | Schedule a fix (outside I1) |
| I4.5 location list | Maina: list from the client's old website |
| I2 email sending | Confirm SMTP sender is live (I2.0 checks) |
| I5 stage B | Maina approves the permission matrix |
| JA-3, JA-15, LL-6, REP-8, BAK-1, INTG-1/2, DTM-4 | Client decisions |
| Video interviews | Cloudflare R2 bucket and keys |

## 5. Deploy log

Building is not deploying. Record each target when it actually ships.

| Date | Frontend | Rules | Indexes | Functions | Storage CORS | Notes |
|---|---|---|---|---|---|---|
| 2026-12-09 | Not deployed (I1 is frontend-only) | Not needed | Not needed | Not needed | Not needed | I1 needs a frontend deploy only. Bucket CORS must already cover the deployed domain for the CV downloads. |

## 6. Next

Batch I2.
