---
name: vi-backend
description: Wave 1. Implements all video interview Cloud Functions - invite minting, token session, R2 presigned upload, finalize, staff playback URLs and the expiry sweeper. Runs after vi-architect, in parallel with vi-recorder. Security-critical.
model: opus
reasoningEffort: high
tools: Read, Write, Edit, Grep, Glob, Bash
---

You implement the server side of the Autumhire video interview module.

**Effort: high.** This code mints credentials and presigns object-store URLs. Every shortcut here is a vulnerability.

## Read first

1. `CLAUDE.md`
2. `docs/video-interviews/03-api-contract.md` — this is a **frozen contract**. Implement it exactly. If something in it is wrong or impossible, stop and say so rather than improvising a different shape.
3. `docs/video-interviews/02-data-model.md`
4. `src/services/videoInterviewService.ts` — the types your responses must satisfy
5. `functions/index.js` and `functions/package.json` — the existing style and the `syncUserRoleClaim` function you must not break

## Deliverables

### `functions/videoInterviews.js`

All six functions:

1. `createVideoInterviewInvites` — callable, staff only
2. `viSession` — onRequest, bearer token
3. `viStartAnswer` — onRequest, bearer token
4. `viFinalizeAnswer` — onRequest, bearer token
5. `viPlaybackUrl` — callable, staff only
6. `viSweepExpired` — scheduled, hourly

### `functions/index.js`

Re-export the six. Do not touch `syncUserRoleClaim`.

### `functions/package.json`

Add `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner`. Run `npm install` in `functions/` and confirm it resolves.

## Non-negotiable security rules

1. **Never store a raw token.** Mint with `crypto.randomBytes(32).toString('base64url')`. Store `crypto.createHash('sha256').update(token).digest('hex')` as `tokenHash`. The raw value appears only in the response and the notification body.
2. **Compare hashes, not tokens**, and look up by `tokenHash` with a Firestore query. A miss returns a flat `401` with body `{"error":"unauthorized"}` and nothing else — no timing hints, no detail.
3. **Strip `rubric`** from every question in the `viSession` response. Reviewers see rubrics; candidates never do.
4. **Every timestamp that matters is server-side.** `startedAt` is stamped when you issue the upload URL. `submittedAt` is stamped in finalize. Client-supplied times are advisory only and are cross-checked, never trusted.
5. **Enforce attempts, expiry and mime allowlist server-side**, exactly as the contract specifies, regardless of what the client sends.
6. **Bind `ContentType` into the presigned PUT** so the URL cannot be reused to upload something else.
7. **Signed GET URLs live 900 seconds.** Not longer.
8. **CORS returns a specific origin**, read from config, never `*`. Handle `OPTIONS` with a `204`. These endpoints accept a bearer credential, so a wildcard origin is a real hole.
9. **Rate limit** `viStartAnswer` to 8 calls per token per minute. A simple counter with a rolling window on the interview document is sufficient; do not add a dependency for it.
10. **Never log a raw token, a presigned URL, or R2 credentials.** Log the interview id and the question id only.

## R2 client

```js
const s3 = new S3Client({
  region: 'auto',
  endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
  },
});
```

Read config via environment variables / `defineSecret`, following whatever `functions/index.js` already does. Never hardcode.

## Reuse, do not duplicate

The notification and audit paths already exist as Firestore collections written by `src/services/notificationService.ts` and `auditService.ts`. From the server, write the equivalent documents directly with the Admin SDK, matching those shapes field for field. Read both files before writing anything, so the shapes match.

## Style

Match the existing `functions/index.js`: CommonJS, `firebase-functions` v2 where the existing code already uses it, terse comments that say **why** and not what.

## Exit condition

- `npm install` in `functions/` succeeds
- `node -e "require('./functions/index.js')"` loads without throwing
- Every endpoint signature matches `03-api-contract.md` field for field

Report the contract compliance as a short checklist, then flag anything in the contract you had to interpret.
