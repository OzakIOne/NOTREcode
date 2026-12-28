---
readme: plugins/cli-headless/README.md
---

`notre -p` runs one turn without a terminal session and prints the answer as text, as one JSON object or as JSON lines. On by default.

## Use cases

1. **Use an agent in a script**: `notre -p "<prompt>"` prints the answer and ends with an exit code a script can read.
2. **Read the result as data**: `--output-format json` prints one result object, `stream-json` one line per event, and `--json-schema` decodes the final answer.
3. **Go on where a script stopped**: `-c` continues the project’s latest thread and `--resume <id>` a given one.

## Key settings

1. The command has no settings of its own: its flags decide the format, the thread and where the turn runs.
