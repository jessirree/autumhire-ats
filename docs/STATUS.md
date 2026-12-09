# Autumhire ATS: project status

Single source for "where are we". Every Claude Code session updates this file at the end of its batch. Detail lives in the linked docs; keep this file under 150 lines.

**Last updated:** 2026-12-09 by Wave I batch I2
**Branch:** feat/change-requests-wave-a-d
**Last commit:** 36a8837 fix(candidate): a failed interview response reloads the card; theme tokens (audit, C19) (before this update)

## 1. Requirements scorecard (110 rows)

Detail: `docs/traceability-v2.md` (recounted from its tables 2026-12-09, after I2 closed INT-1). Open-row notes: `docs/open-rows-by-stage.md`.

| Verdict | Rows |
|---|---|
| VERIFIED (incl. by architecture) | 32 (29 + 3) |
| BUILT UNVERIFIED | 29 |
| OPEN | 35 |
| DEFERRED | 2 |
| NOT A FEATURE | 12 |

## 1b. Test suites (baseline before each batch)

| Suite | Command | Last run | Result |
|---|---|---|---|
| Type check | `npx tsc --noEmit -p tsconfig.app.json` | 2026-12-09 | Pass, 0 errors |
| Firestore rules | `pnpm test:rules` | 2026-12-09 | 87/87 pass (76 + 11 for I2.5 candidate response) |
| Unit (vitest) | `pnpm test:unit` | 2026-12-09 | 39/39 pass (file naming, date answers, score breakdown, interview scheduling) |
| Playwright flows | `pnpm test:flows` | 2026-12-09 | 39/39 pass (30 + 9 in `interviews-i2.spec.ts`); includes `pnpm build`. The I2 spec also passes twice in a row against one emulator |

## 2. Work tracks

| Track | Brief | Status | Next step |
|---|---|---|---|
| Wave I: client changes Dec 2026 + Phase 1-5 open rows | `docs/wave-i-brief.md` | I1, I2 done | Batch I3 |
| Video interviews | `docs/video-interviews/08-resume-brief.md` | No code yet; R2 setup unconfirmed | Wave 0 after R2 is set up |
| UAT of BUILT UNVERIFIED rows | `docs/traceability-v2.md` §4, `docs/post-merge-clickthrough.md` | Not run | Clickthrough on deployed site |
| Reports / admin rows (REP, SEC-4, DTM, FLEX, BAK, INTG) | `docs/open-rows-by-stage.md` | Not started | After Wave I |

## 3. Wave I batches

| Batch | Scope | Status | Commit | Auditor run |
|---|---|---|---|---|
| I1 | Quick fixes: close/cancel job, Applied→New, bulk New, clickable names, CV names, date question | Done (C8 cause unconfirmed, see §4) | ec9625e..588e313 (16 commits) | wave-auditor 2026-12-09: 0 P0, 2 P1, 14 P2. In-scope fixes: 7e1bd9f, 5ad0d44, c301d90, 99adda1, 19b3e0b, e7f3754, 588e313. Out of scope, untouched: HM Confirm button invisible, dead `autumn-*` colour classes, hover-only actions elsewhere |
| I2 | Interviews per job, invites, candidate confirm/decline | Done (C17 cause unproven in production, see §4) | 6f75007..0b52a9a (11 commits) | wave-auditor 2026-12-09: 0 P0, 3 P1, 11 P2. In-scope fixes: b0b46ca, 3e35a86, 11faa22, 3e78624, 36a8837, STATUS 0b52a9a. Not fixed: C17 production cause and API-level panel data (decisions, §4); double-scheduling guard and response-flip rate limit (P2, logged) |
| I3 | Panel members and scoring | Not started | | |
| I4 | Staff job view, sharing, exports, location list, alert link | Not started | | |
| I5 | SEC-3 role permissions (two stops) | Not started | | |
| I6 | Remaining small Phase 1-5 rows | Not started | | |

## 4. Waiting on

| Item | Waiting on |
|---|---|
| C8 (bulk New) | Maina: which screen and role the client was on; no New-specific block exists on Applications |
| I4.5 location list | Maina: list from the client's old website |
| C17 cause in production | Maina: run a read-only check of production `Applications` for shortlisted docs with no `appliedAt` (or odd status values). The code fix covers that shape; nothing in the app creates it |
| Interview data visible to candidates over the API | Maina: candidates can read their whole Interview doc (panel names, questions, legacy scores). The page shows none of it. Field-level hiding needs a split doc; decide if needed before I3 |
| I5 stage B | Maina approves the permission matrix |
| JA-3, JA-15, LL-6, REP-8, BAK-1, INTG-1/2, DTM-4 | Client decisions |
| Video interviews | Cloudflare R2 bucket and keys |

## 5. Deploy log

Building is not deploying. Record each target when it actually ships.

| Date | Frontend | Rules | Indexes | Functions | Storage CORS | Notes |
|---|---|---|---|---|---|---|
| 2026-12-09 | Not deployed: I2 scheduler, invites, candidate confirm/decline | Deployed 2026-12-09 (candidate response rule; staff cannot write it) | Not needed | Deployed 2026-12-09 on Node 22 (all five; `notifyInterviewResponse` new) | Not needed | Order: rules, then functions, then frontend. Rules and functions are live; frontend still to push. Functions moved to Node 22 (Node 20 decommissioned). No artifact cleanup policy in us-central1 yet. |
| 2026-12-09 | Not deployed: HF1/HF5/HF6/HF8 also change the UI (apply-page wording, admin candidate page, funnel label, palette colours and always-visible row actions) | Not needed | Not needed | Not needed | Not needed | HF batch is frontend-only too; ships with the same frontend deploy as I1. |
| 2026-12-09 | Not deployed (I1 is frontend-only) | Not needed | Not needed | Not needed | Not needed | I1 needs a frontend deploy only. Bucket CORS must already cover the deployed domain for the CV downloads. |

## 6. Next

Batch I3.
