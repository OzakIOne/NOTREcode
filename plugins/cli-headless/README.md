# @notrecode/cli-headless

`notre -p "<prompt>"` (also `notre headless`): one headless turn with Claude Code's `-p` contract. `--output-format
text` streams the answer, `json` prints one `result` object, `stream-json` prints one JSON line per event and then the
result. `-c` continues the latest thread of the project, `--resume <id>` a given one, `--json-schema` decodes the
final answer into `structured_output`.

A turn that delegated rests before its subagents do: the command follows `delegation.settled` (delegation plugin) to
the coordinator turns their reports wake, running the trigger supervisor meanwhile, and answers with the last one.
With the delegation plugin off it ends with the first turn. Usage comes from `usage.report` by id (zero when the
usage plugin is off).

`--detach` stays a core CLI flag (it hands the turn to the shared server and boots nothing here).
