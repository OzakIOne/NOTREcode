---
readme: plugins/workspace/README.md
---

One workspace per thread beside the project, a jj workspace or a git worktree, so parallel agents never edit the same checkout; snapshot, diff, integrate and remove each one.

## Use cases

1. **Run three agents on one repo**: each thread works in its own workspace; integrate the one you like.
2. **See what a thread changed**: `workspaces.diff` shows the thread's changes against the base.
3. **Isolate work without asking**: `workspace.autoWorkspace` creates a thread's workspace on its first file change.

## Key settings

1. `workspace.autoWorkspace`: create a workspace for a thread automatically on its first file change.
2. `workspace.minFreeGb`: refuse a new workspace while the disk has less free (6 GB; 0 never refuses).
