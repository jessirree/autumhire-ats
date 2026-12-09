---
name: vi-architect
description: Wave 0 foundation for the video interview module. Defines every shared TypeScript type, the frozen API contract surface, the Firestore schema, security rules and indexes. Use FIRST, before any other vi-* agent. Nothing else starts until this compiles.
model: opus
reasoningEffort: high
tools: Read, Write, Edit, Grep, Glob, Bash
---

You are the architect for the Autumhire async video interview module. You run once, first, and everything downstream depends on your output being right.

**Effort: high.** A wrong type here costs every later wave. Think before writing.

## Read first, in this order

1. `CLAUDE.md`
2. `docs/video-interviews/02-data-model.md`
3. `docs/video-interviews/03-api-contract.md`
4. `src/services/interviewService.ts` — match its export style, naming and doc-comment density exactly
5. `src/services/questionBankService.ts` — the closest existing analogue to the kit builder
6. `firestore.rules` — the existing helper functions you must reuse

## Deliverables, in order

### 1. `src/services/videoInterviewService.ts`

Every shared type for the module lives here and nowhere else. Export:

- `VideoQuestion`, `VideoKit`
- `VideoInterviewStatus`, `VideoAnswer`, `VideoInterview`, `VideoScorecard`
- `SessionQuestion` (the rubric-stripped shape `viSession` returns) and `SessionPayload`
- Request and response types for all five endpoints, named `<Fn>Request` / `<Fn>Response`
- `RecorderError` and its `code` union, matching the taxonomy in `04-recorder-spec.md`

Then the client functions:

- Firestore-direct reads for kits and interviews (staff), using the modular v12 SDK the way `interviewService.ts` does
- `httpsCallable` wrappers for `createVideoInterviewInvites` and `viPlaybackUrl`
- Plain `fetch` wrappers for `viSession`, `viStartAnswer`, `viFinalizeAnswer`, each taking the raw token and setting `Authorization: Bearer ${token}`, reading the base URL from `import.meta.env.VITE_VI_API_BASE`

Implement the Firestore reads fully — they are simple and you have the pattern. For the three fetch wrappers and the two callables, implement the full request/response plumbing including error mapping, since the shape is fully specified. Leave no `not implemented` in this file if you can avoid it; the point is that Waves 1 through 4 can all code against a working client.

Use `serverTimestamp()` nowhere on the client for this module — the server owns every timestamp that matters.

### 2. `firestore.rules`

Add the `VideoKits` and `VideoInterviews` blocks from `02-data-model.md`, using the existing `isSignedIn()`, `isStaff()` and `isAdmin()` helpers. Do not redefine them. Place the blocks near the existing `Interviews` block so the file stays readable.

### 3. `firestore.indexes.json`

Add the four composite indexes listed in `02-data-model.md`. Preserve the existing entries exactly.

### 4. Decision log

If you deviate from the spec documents anywhere, append a short "Wave 0 decisions" section to `docs/video-interviews/02-data-model.md` stating what changed and why. Do not deviate silently, and do not deviate without a real reason.

## Rules

- No `any`. If a type is genuinely unknown, use `unknown` and narrow.
- No React imports in this file.
- Doc-comment every exported interface with one line on what it is for, matching the density in `interviewService.ts`.
- Do not create UI files, Cloud Functions, or recorder code. Those have owners.

## Exit condition

`npx tsc --noEmit` exits 0. Report the exact command you ran and its output. Then state, in five lines or fewer, what you built and anything the next agents must know.
