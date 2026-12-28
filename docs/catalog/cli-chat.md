---
readme: plugins/cli-chat/README.md
---

`notre chat` runs one agent turn from the shell, on a new thread or on one you name, and streams the answer. On by default.

## Use cases

1. **Ask from the shell**: `notre chat "<prompt>"` starts a thread, runs one turn and prints the answer as it is written.
2. **Go on with a thread**: `notre chat <thread> "<text>"` sends the next message there.
3. **Watch a turn that already runs**: `notre chat <thread> --follow` attaches to it without starting or cancelling anything.

## Key settings

1. The command has no settings of its own: `--yes` approves every parked tool call of the turn, and `--title` names the new thread.
