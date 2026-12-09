# Master Prompt

Paste this into Claude Code from the repo root (`C:\Users\MC\ats\autumhire-ats`). Start a fresh session so the context is clean.

Before you run it, do section 0 (thirty seconds) and section 2 (ten minutes). The agents cannot install themselves or create a Cloudflare bucket for you.

---

## 0. Install the subagents — do this first

The agent definitions live in `docs/video-interviews/agents/` because that folder is version-controlled. Claude Code looks for subagents in `.claude/agents/`, so copy them once. From the repo root, in PowerShell:

```powershell
New-Item -ItemType Directory -Force -Path .claude\agents | Out-Null
Copy-Item docs\video-interviews\agents\vi-*.md .claude\agents\ -Force
Get-ChildItem .claude\agents
```

Or run the script: `powershell -ExecutionPolicy Bypass -File docs\video-interviews\agents\install-agents.ps1`

You should see seven `vi-*.md` files. If `.claude/agents/` is empty, the orchestrator will try to dispatch agents that do not exist and will silently do the work itself in one context, which is exactly what this plan is designed to avoid. Verify before starting.

See `docs/video-interviews/agents/INSTALL.md` for the macOS/Linux commands and the rule about editing agents in the source folder rather than in `.claude/`.

---

## 1. The prompt

```
Build the async video interview module for this ATS, end to end, in one session.

Everything you need is already in the repo. Read these first, in this order, and
do not start writing code until you have:

  1. CLAUDE.md
  2. docs/video-interviews/00-orchestration-plan.md   <- the build plan you are executing
  3. docs/video-interviews/01-product-spec.md
  4. docs/video-interviews/02-data-model.md
  5. docs/video-interviews/03-api-contract.md
  6. docs/video-interviews/04-recorder-spec.md
  7. docs/video-interviews/05-ui-spec.md
  8. docs/video-interviews/06-acceptance-criteria.md

You are the orchestrator. You do not write the feature code yourself. You dispatch
the seven subagents defined in .claude/agents/ according to the wave plan in
00-orchestration-plan.md, enforce the gates between waves, and integrate their
output.

First, confirm the seven vi-* agents are actually installed in .claude/agents/. If
that folder is missing or empty, stop and tell me to run the install step in
docs/video-interviews/agents/INSTALL.md. Do not proceed by doing the work yourself
in a single context.

Execute the waves exactly as planned:

  Wave 0  vi-architect                          run alone, this is a blocking gate
  Wave 1  vi-backend      |  Wave 2  vi-recorder      run these two IN PARALLEL
  Wave 3  vi-candidate-ui |  Wave 4  vi-reviewer-ui   run these two IN PARALLEL
  Wave 5  vi-integrator
  Wave 6  vi-verifier                           blocking gate, then a fix pass

Gate rules, which you enforce and do not skip:

  G0  after Wave 0: `npx tsc --noEmit` exits 0 and every shared type is exported
      from src/services/videoInterviewService.ts. Nothing starts until this holds.
  G1  after Waves 1+2: backend endpoints match docs/video-interviews/03-api-contract.md
      signature for signature, and the recorder compiles.
  G2  after Waves 3+4: `pnpm build` exits 0 and there is no raw hex in any new file.
  G3  after Wave 5: /vi/:token renders with no user signed in. If it redirects to
      /login, that is a failure, send it back to vi-integrator.
  G4  after Wave 6: vi-verifier reports zero outstanding P0 and P1 findings.

After vi-verifier reports, route each finding to the agent that owns the file per
the ownership map in 00-orchestration-plan.md section 5, then re-run vi-verifier
on the fixes only. Loop until G4 holds.

Rules for the whole session:

  - The API contract in 03-api-contract.md is frozen. If an agent needs it changed,
    it comes back through vi-architect, not around it.
  - Theme tokens only. Zero raw hex in new code. CLAUDE.md has the token table.
  - No `any` in any new file.
  - Security rules in firestore.rules ship in the same change as the collections
    they protect.
  - Do not touch anything outside the video interview module. No refactors, no
    drive-by fixes, no dependency upgrades.

Scope boundary: build what 01-product-spec.md section 3 lists as in scope. Everything
in the "Deferred" list at the end of 06-acceptance-criteria.md is explicitly NOT this
session. If you finish early, harden what exists rather than starting a deferred item.

Track progress with a task list, one task per wave plus one per gate.

Start with Wave 0.
```

---

## 2. Do these before you run it

The agents cannot do either of these for you.

### 2.1 Cloudflare R2

**Prerequisite:** R2 must be activated on the account before any bucket can be created, and activation requires a payment method on file even though the first 10 GB-month is free. Add a card under Billing → Payment Info first, then activate R2 from the R2 Object Storage page. Cloudflare may place a small temporary authorisation on the card; it is not a charge.

1. Cloudflare dashboard → R2 Object Storage → Create bucket → `autumhire-vi`. Pick a location hint near your users (`Asia-Pacific` or `Eastern Europe` are the nearest hints to East Africa; leave it `Automatic` if unsure).
2. Create a second bucket `autumhire-vi-dev` for local work.
3. R2 → Manage API Tokens → Create API Token. Permission: **Object Read & Write**, scoped to those two buckets only. Save the Access Key ID and Secret Access Key. The secret is shown once.
4. Note your Account ID from the R2 overview page.
5. On each bucket → Settings → CORS Policy, paste:

```json
[{
  "AllowedOrigins": ["https://YOUR-DOMAIN", "http://localhost:5173"],
  "AllowedMethods": ["PUT", "POST", "GET", "HEAD"],
  "AllowedHeaders": ["content-type", "x-amz-*"],
  "ExposeHeaders": ["ETag"],
  "MaxAgeSeconds": 3600
}]
```

`"ExposeHeaders": ["ETag"]` is not optional. Without it, multipart uploads cannot read part ETags and completed objects are corrupt with no error.

6. Leave both buckets **private**. Do not attach a public custom domain. Every read is a signed GET.

### 2.2 Cloud Functions secrets

From the repo root:

```
firebase functions:secrets:set R2_ACCOUNT_ID
firebase functions:secrets:set R2_ACCESS_KEY_ID
firebase functions:secrets:set R2_SECRET_ACCESS_KEY
firebase functions:secrets:set R2_BUCKET
firebase functions:secrets:set VI_APP_BASE_URL
firebase functions:secrets:set VI_COMPANY_NAME
```

Then add to your local `.env` (client-side only, no secrets):

```
VITE_VI_API_BASE=https://us-central1-YOUR-PROJECT.cloudfunctions.net
```

Never prefix an R2 credential with `VITE_`. Vite inlines every `VITE_*` variable into the public bundle.

---

## 3. After the session

```
npx tsc --noEmit
pnpm build
firebase deploy --only functions,firestore:rules,firestore:indexes
```

Then walk the manual browser matrix in `04-recorder-spec.md` section 7. It cannot be automated and it is where the real bugs are. Test on a real iPhone, not the simulator.

---

## 4. If you want to run it in pieces instead

Each wave works as a standalone prompt:

```
Read CLAUDE.md and docs/video-interviews/00-orchestration-plan.md, then run Wave N
using the vi-<agent> subagent. Enforce gate G<n> before reporting back.
```

Running it wave by wave costs more in re-read context but gives you a checkpoint between each one. Use it if you want to review the architect's types before the expensive waves start, which is a reasonable thing to want.
