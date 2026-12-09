# Copies the vi-* subagent definitions into .claude/agents so Claude Code can find them.
# Run from the repo root:  powershell -ExecutionPolicy Bypass -File docs\video-interviews\agents\install-agents.ps1

$ErrorActionPreference = 'Stop'
$src = Join-Path $PSScriptRoot '*.md'
$dest = Join-Path (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')) '.claude\agents'

New-Item -ItemType Directory -Force -Path $dest | Out-Null
Get-ChildItem $src | Where-Object { $_.Name -like 'vi-*' } | Copy-Item -Destination $dest -Force

Write-Host "Installed to $dest"
Get-ChildItem $dest | Select-Object -ExpandProperty Name
