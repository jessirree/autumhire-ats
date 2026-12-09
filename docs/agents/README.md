# Cross-wave agents

Agent definitions not tied to one module. The video interview module has its own set
in `docs/video-interviews/agents/`.

| Agent | Model | Effort | Use when |
|---|---|---|---|
| `wave-auditor` | opus | xhigh | A wave reports complete and you want an adversarial pass before calling it shippable |
| `requirements-auditor` | opus | high | Checking the client's signed-off requirements document against what actually works at runtime |
| `dead-ui-auditor` | sonnet | medium | Sweeping form controls for ones bound to state that is never saved |

`requirements-auditor` and `dead-ui-auditor` are the two halves of the traceability
pass. Method, classifications and output format are in `docs/traceability-method.md`.

## Installing

Claude Code reads subagents from `.claude/agents/`. These files are the
version-controlled source; `.claude/` is the disposable runtime copy.

From the repo root, in PowerShell, to install everything from both folders:

```powershell
New-Item -ItemType Directory -Force -Path .claude\agents | Out-Null
Copy-Item docs\agents\*.md .claude\agents\ -Force -Exclude README.md
Copy-Item docs\video-interviews\agents\vi-*.md .claude\agents\ -Force
Get-ChildItem .claude\agents
```

macOS or Linux:

```bash
mkdir -p .claude/agents
cp docs/agents/wave-auditor.md docs/agents/requirements-auditor.md docs/agents/dead-ui-auditor.md .claude/agents/
cp docs/video-interviews/agents/vi-*.md .claude/agents/
ls .claude/agents
```

Edit the copies **here**, then re-run the command. Editing inside `.claude/agents/`
means the change is never committed.
