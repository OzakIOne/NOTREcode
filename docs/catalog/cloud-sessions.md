---
readme: plugins/cloud-sessions/README.md
recordings: plugins/cloud-sessions/artifacts/cloud-preview.txt, plugins/cloud-sessions/artifacts/cloud-sessions.txt
---

See what a Codex cloud or Claude Code cloud session would work on, and what would leave your machine, before you start one. `cloud.preview` names the commit, the changes that are only on this machine, the files that look like keys, and says when Claude Code would upload a copy of the whole repository. It starts nothing and uploads nothing. An experiment, off by default: `notre plugins enable cloud-sessions`.

## Use cases

1. **Before a cloud session**: `notre cloud preview --path <folder>` shows whether your last commits are pushed, so the session does not work on old code.
2. **Before an upload**: see whether a plain `claude --cloud` would send the history of all your branches, and the switch that stops it.
3. **After a lost connection**: `notre cloud sessions` says whether the last message may have arrived and how to check it; `notre cloud check` records what you saw.
