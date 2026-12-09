# Video Interviews — Orchestration Plan

Target: ship the async (one-way) video interview module end to end in one working session, at the quality level of a commercial ATS, in the existing Autumhire theme.

Out of scope this session (deliberately deferred, but the data model must not block them): AI transcription, AI scoring, live two-way interviews, highlight reels.

---

## 1. Why this shape

An async video interview is **not** a WebRTC problem. There is no peer, no signalling, no SFU. It is: `getUserMedia` → `MediaRecorder` → presigned upload → signed playback. The hard parts, in order of risk:

1. **Codec fragmentation.** Safari/iOS emits `video/mp4` (H.264/AAC). Chrome/Firefox emit `video/webm` (VP8/VP9/Opus). A recorder that assumes one breaks half the candidates.
2. **Upload resilience on bad networks.** Primary market is Kenya and the wider region. Mobile data drops. A single blob upload at the end loses everything.
3. **Server-side integrity.** Timers, retake counts and expiry are worthless if enforced in React.
4. **Reviewer throughput.** The feature only sells if a recruiter can get through 60 candidates fast. That is a UI problem, not a video problem.

The wave order below front-loads 1 through 3 and treats 4 as parallelisable once the contract is frozen.

## 2. Agents

All defined in `.claude/agents/`. Effort is the reasoning budget; higher costs more and is reserved for correctness-critical or genuinely novel work.

| # | Agent | Model | Effort | Owns | Writes to |
|---|---|---|---|---|---|
| 0 | `vi-architect` | opus | high | Types, API contract, Firestore schema, security rules, R2 key layout | `src/services/videoInterviewService.ts` (types + client), `firestore.rules`, `docs/` deltas |
| 1 | `vi-backend` | opus | high | All Cloud Functions, R2 presigning, token minting/verification, rate limits | `functions/videoInterviews.js`, `functions/index.js`, `functions/package.json` |
| 2 | `vi-recorder` | opus | high | The capture engine: codec negotiation, constraints, chunking, upload driver, recovery | `src/lib/videoRecorder/*` |
| 3 | `vi-candidate-ui` | sonnet | medium | Public `/vi/:token` flow: landing, device check, practice, question runner, done | `src/pages/candidate/videoInterview/*` |
| 4 | `vi-reviewer-ui` | sonnet | medium | Kit builder, invite flow, review player, scorecard, blind mode, compare grid | `src/pages/recruiter/videoInterview/*`, `src/pages/admin/VideoKitBuilder.tsx` |
| 5 | `vi-integrator` | sonnet | medium | Routes, sidebar entries, notifications, `interviewService` extension, candidate dashboard card, env docs | `src/App.tsx`, `src/components/ats/Sidebar.tsx`, `src/services/interviewService.ts`, `.env.example`, `README.md` |
| 6 | `vi-verifier` | opus | xhigh | Adversarial review: security holes, codec matrix, race conditions, theme drift, typecheck, build | report only, then fix list |

Rationale for the model split: opus where a wrong decision is expensive and hard to detect later (schema, auth, browser media APIs, security review). Sonnet where the work is high-volume, pattern-following React against a frozen contract and an existing component library. No haiku — every task here touches either security or a large existing codebase, and cheap mistakes there cost more than the savings.

## 3. Waves

```
Wave 0   vi-architect                                  [blocking gate]
           |
         +-+-----------------------------+
         |                               |
Wave 1   vi-backend            Wave 2   vi-recorder     [parallel]
         |                               |
         +-+-----------------------------+
           |                             [gate: contract implemented both sides]
         +-+-----------------------------+
         |                               |
Wave 3   vi-candidate-ui       Wave 4   vi-reviewer-ui  [parallel]
         |                               |
         +-+-----------------------------+
           |
Wave 5   vi-integrator
           |
Wave 6   vi-verifier                                    [blocking gate]
           |
         fix pass (whichever agent owns the file)
```

### Wave 0 — Foundation (blocking)

`vi-architect` produces, in this order:

1. `src/services/videoInterviewService.ts` containing every exported interface (`VideoKit`, `VideoQuestion`, `VideoInterview`, `VideoAnswer`, `VideoInterviewStatus`, request/response types for all endpoints) and the client-side fetch wrappers. Function bodies may throw `new Error('not implemented')` — the **types** are the deliverable.
2. `firestore.rules` blocks for `VideoKits` and `VideoInterviews`.
3. A one-page delta appended to `02-data-model.md` if any decision here differs from the spec, with the reason.

**Gate:** `npx tsc --noEmit` passes. Nothing else starts until the types compile. Every later agent imports from this file and must not redefine these types.

### Wave 1 — Backend

`vi-backend` implements `03-api-contract.md` exactly. No contract changes without going back through `vi-architect`.

Deliverables: `functions/videoInterviews.js` with the five endpoints plus the expiry sweeper, `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner` added to `functions/package.json`, re-exported from `functions/index.js` without disturbing `syncUserRoleClaim`.

### Wave 2 — Recorder

`vi-recorder` implements `04-recorder-spec.md`. Pure TypeScript modules with **zero React imports** except the one `useRecorder` hook. This is the piece to get right first because everything visual depends on its state machine.

Deliverables: `src/lib/videoRecorder/` containing `codec.ts`, `constraints.ts`, `uploadDriver.ts`, `recorder.ts`, `useRecorder.ts`, `index.ts`.

### Wave 3 — Candidate UI

`vi-candidate-ui` builds the public flow. Consumes `useRecorder` and the service client. Must be usable one-handed on a 360px phone.

### Wave 4 — Reviewer UI

`vi-reviewer-ui` builds the staff side. The compare grid and blind review mode are the competitive differentiators — do not drop them to save time.

### Wave 5 — Integration

`vi-integrator` wires everything into the existing app: routes, navigation, notifications, `mode: 'async-video'` on the existing `Interview` type, the candidate dashboard entry point, and environment documentation.

### Wave 6 — Verification (blocking)

`vi-verifier` runs the full checklist in `06-acceptance-criteria.md` and reports findings ranked by severity. It does **not** fix; it reports. Fixes go back to the owning agent. Loop until the P0/P1 list is empty.

## 4. Gates

Work does not advance past a gate until all of these hold.

| Gate | Condition |
|---|---|
| G0 after Wave 0 | `npx tsc --noEmit` clean. All shared types exported from one module. Rules file parses. |
| G1 after Waves 1+2 | Backend endpoints match the contract signature-for-signature. Recorder compiles and its state machine is exhaustively typed (no default case falling through). |
| G2 after Waves 3+4 | `pnpm build` succeeds. Every new surface uses theme tokens, zero raw hex. |
| G3 after Wave 5 | Routes reachable, no console errors on first paint, `/vi/:token` renders with no authenticated user. |
| G4 after Wave 6 | No P0 or P1 findings outstanding. |

## 5. File ownership map

To avoid agents clobbering each other, each file has exactly one owner per wave.

| Path | Owner |
|---|---|
| `src/services/videoInterviewService.ts` | vi-architect (types), vi-backend may only fill client fetch bodies |
| `firestore.rules` | vi-architect |
| `functions/**` | vi-backend |
| `src/lib/videoRecorder/**` | vi-recorder |
| `src/pages/candidate/videoInterview/**` | vi-candidate-ui |
| `src/pages/recruiter/videoInterview/**` | vi-reviewer-ui |
| `src/pages/admin/VideoKitBuilder.tsx` | vi-reviewer-ui |
| `src/App.tsx`, `src/components/ats/AppSidebar.tsx` | vi-integrator |
| `src/services/interviewService.ts` | vi-integrator |
| `.env.example`, `README.md` | vi-integrator |

Anyone needing a change outside their column raises it rather than editing.

## 6. Cost and effort shape

Roughly where the session budget goes:

- Wave 0: small output, high reasoning. Worth it — a wrong schema costs every later wave.
- Waves 1 and 2: the two most expensive waves. Both opus/high. Run them in parallel.
- Waves 3 and 4: the most **tokens**, the least reasoning. Sonnet/medium, parallel.
- Wave 5: cheap.
- Wave 6: one expensive adversarial pass beats three cheap ones.

## 7. What "done" means this session

The module is done when a recruiter can create a kit, invite a shortlisted candidate, the candidate can record on a phone and a laptop, the recruiter can review and score, the score lands on the existing interview record, and `pnpm build` is clean. Polish items are listed at the end of `06-acceptance-criteria.md` under "Deferred" and are explicitly not this session's problem.
