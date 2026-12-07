---
readme: plugins/instructions/README.md
recordings: apps/cli/artifacts/context.txt
---

Finds which AGENTS.md, CLAUDE.md and rule files apply to work in a directory and to the files touched, in a fixed order, with the reason each one loaded.

## Use cases

1. **Use your existing AGENTS.md**: agents load it, plus nested ones closer to the files they edit.
2. **Debug "why did the agent ignore my rule?"**: `instructions.list` shows which files loaded and why.

## Key settings

1. `instructions.userFiles`: files read as global instructions, in this order, before the project (empty by default; a path such as `~/.agents/AGENTS.md`).
