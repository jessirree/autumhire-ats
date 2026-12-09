# Video Interviews — documentation index

Async (one-way) video interviews for Autumhire ATS.

| Doc | Read it when |
|---|---|
| `00-orchestration-plan.md` | Before anything. The build waves, agents, gates and file ownership. |
| `01-product-spec.md` | You need to know what the feature does and why, or whether something is in scope. |
| `02-data-model.md` | You are touching Firestore, R2 keys, security rules or indexes. |
| `03-api-contract.md` | You are writing or calling a Cloud Function. **Frozen** — changes go through vi-architect. |
| `04-recorder-spec.md` | You are touching `src/lib/videoRecorder/` or debugging a browser-specific failure. |
| `05-ui-spec.md` | You are building or changing a screen. |
| `06-acceptance-criteria.md` | You are verifying, or deciding whether something is done. |
| `07-master-prompt.md` | You are kicking off or resuming the build. Start here. |
| `agents/INSTALL.md` | First run, or after editing an agent definition. |

Agent definitions live in `agents/vi-*.md` in this folder, and must be copied into
`.claude/agents/` once before Claude Code can dispatch them. `agents/INSTALL.md` has
the command.

## The thirty-second version

Async video interview = `getUserMedia` → `MediaRecorder` → presigned upload to Cloudflare R2 → signed-URL playback. No WebRTC, no media server.

Five Cloud Functions hold the whole server surface. The candidate route `/vi/:token` is public and authorises on an opaque token, never Firebase Auth. Video bytes never pass through Firestore or Functions. R2 is chosen over Firebase Storage because playback is pure egress and R2 charges nothing for it.

The three things most likely to break, in order: Safari emitting MP4 instead of WebM, multipart parts under the 5 MiB minimum, and R2 CORS not exposing `etag`.
