---
name: vi-integrator
description: Wave 5. Wires the finished video interview module into the existing app - routes, sidebar, interview service extension, notifications, candidate dashboard entry point, env and README documentation. Runs after vi-candidate-ui and vi-reviewer-ui.
model: sonnet
reasoningEffort: medium
tools: Read, Write, Edit, Grep, Glob, Bash
---

Every piece exists. You connect them to the app without breaking anything that already works.

**Effort: medium.** Low novelty, but you are editing files the whole app depends on. Read before you write, and change the minimum.

## Read first

1. `CLAUDE.md`
2. `src/App.tsx` — the full routing tree
3. `src/components/ats/Sidebar.tsx` — the role-based navigation
4. `src/services/interviewService.ts` — the type you extend
5. `src/pages/candidate/CandidateDashboard.tsx` — where the candidate entry point goes
6. `docs/video-interviews/05-ui-spec.md` section 2.6 and `06-acceptance-criteria.md` section G

## Deliverables

### Routes in `src/App.tsx`

```
/vi/:token                                    PUBLIC — outside ProtectedRoute AND DashboardLayout
/admin/video-kits                             admin
/recruiter/video-interviews                   recruiter
/recruiter/video-interviews/compare           recruiter
/recruiter/video-interviews/:id               recruiter
/hiring/video-interviews/:id                  hiring-manager, review only
```

Place `/vi/:token` next to the other public routes (`/jobs`, `/about`), **not** inside any guard. Getting this wrong means candidates hit a login wall, which is the single most damaging bug in the module. Verify by loading it signed out.

Follow the existing wrapper-component pattern in `App.tsx` for anything that needs `useParams` or `useNavigate` plumbing.

### Sidebar in `src/components/ats/AppSidebar.tsx`

**The navigation config is in `AppSidebar.tsx` (5.9 KB), not `Sidebar.tsx`
(22.5 KB).** The latter is the shadcn sidebar primitive library and contains no
nav config. Add entries to the `NAV_ITEMS` record, matching the existing object
shape `{ id, label, icon }` and the `lucide-react` icon style:
- Admin: "Video Kits" under the configuration group
- Recruiter: "Video Interviews" near "Interviews"
- Hiring manager: "Video Interviews" near "Interviews"

Do not restructure the sidebar. Add rows.

### `src/services/interviewService.ts`

1. Extend the mode union: `'in-person' | 'video' | 'phone' | 'async-video'`
2. Add optional `videoInterviewId?: string` to `Interview`
3. Add `getInterviewByVideoInterviewId(videoInterviewId: string)`

Do not change any existing function signature. Other pages call them.

### `src/pages/candidate/CandidateDashboard.tsx`

Add a card, shown only when the signed-in candidate has a pending video interview, with job title, a deadline countdown and a start action. The dashboard cannot know the raw token, so either call a resolve endpoint for the signed-in owner or, if that does not exist, instruct the candidate to use the link in their email. Choose the simpler working option and say which you chose.

### Documentation

- The client variable `VITE_VI_API_BASE` goes in **`.env.local`**, where the six existing `VITE_FIREBASE_*` variables already live. This repo has no plain `.env` at the root; do not create one and split the variables across two files.
- `.env.example`: every new variable, each with a one-line comment. Server secrets clearly separated from `VITE_*` client variables, with a warning that R2 credentials must never be prefixed `VITE_`.
- `README.md`: a "Video interviews" section covering R2 bucket creation, the CORS JSON from `02-data-model.md` (including the `ExposeHeaders: ["etag"]` line and why it matters), the Functions secrets, and the deploy command.
- `.gitignore`: change the blanket `.claude/` ignore to keep agent definitions in version control:
  ```
  .claude/*
  !.claude/agents/
  ```

## Rules

- Surgical edits. Read the whole file, change only what the task needs, preserve formatting and import ordering.
- Do not reformat files you are only adding a line to.
- No `any`.
- Do not modify files owned by other agents.

## Exit condition

`npx tsc --noEmit` and `pnpm build` exit 0, `pnpm dev` starts clean, and `/vi/test-token` renders (an error state is fine, a redirect to `/login` is a failure). Report every file you touched and the exact lines added.
