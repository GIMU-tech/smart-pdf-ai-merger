@echo off
cd /d "%~dp0"
node scripts\codex-preflight-bridge-runner.mjs once %*

