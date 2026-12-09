# Installing these agents

The seven `vi-*.md` files in this folder are Claude Code subagent definitions.
Claude Code discovers subagents in `.claude/agents/`, so they have to be copied
there once. This folder is the version-controlled source of truth; `.claude/`
is the runtime location.

## Windows PowerShell (from the repo root)

```powershell
New-Item -ItemType Directory -Force -Path .claude\agents | Out-Null
Copy-Item docs\video-interviews\agents\vi-*.md .claude\agents\ -Force
Get-ChildItem .claude\agents
```

## Windows cmd

```cmd
mkdir .claude\agents 2>nul
copy /Y docs\video-interviews\agents\vi-*.md .claude\agents\
dir .claude\agents
```

## macOS / Linux

```bash
mkdir -p .claude/agents && cp docs/video-interviews/agents/vi-*.md .claude/agents/ && ls .claude/agents
```

You should end up with seven files:

```
vi-architect.md
vi-backend.md
vi-candidate-ui.md
vi-integrator.md
vi-recorder.md
vi-reviewer-ui.md
vi-verifier.md
```

## Keeping them in version control

`.gitignore` currently ignores all of `.claude/`. Leave that as is — the copies in
`docs/video-interviews/agents/` are what gets committed, and the `.claude/` copies
are disposable. If you would rather version the runtime copies instead, change the
`.gitignore` line to:

```
.claude/*
!.claude/agents/
```

and delete this folder.

## After editing an agent

Edit the file **here**, then re-run the copy command. Editing inside `.claude/agents/`
directly means the change is not committed and the next person does not get it.
