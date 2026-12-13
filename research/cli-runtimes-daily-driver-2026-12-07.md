# What a CLI-runtime thread (Claude Code, Codex, OpenCode) lacks to be a daily driver, 2026-12-07

The owner wants a thread that runs through an official CLI (the `agent-runtimes` plugin) to be as usable as t3code's and
dshfiles' — with NOTREcode's own tools, approvals, rows and controls. This note compares notrecode's runtimes with both
references, drives each signed-in CLI on a scratch home, and ranks what is missing.

## Sources

| Source                                                     | Revision                         | What it does for this need                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| t3code `apps/server/src/orchestration-v2/Adapters`         | `~/.references/t3code` 6c0626ae6 | Claude through the Agent SDK in one long-lived query per session: `canUseTool` per call (`ClaudeAdapterV2.ts:14099`), `setMcpServers` per session (`:2003-2030`), `setModel`/`setPermissionMode` mid-session (`:2177`, `:2209`), `resumeSessionAt` and fork (`:1854-1878`), file checkpointing (`:780`), `TodoWrite` as a plan (`:13107`, `:9452`), subagent rows by `parent_tool_use_id` (`:2480`). Codex through the app-server: per-call `requestApproval` handlers for commands, file changes and permissions (`CodexAdapterV2.ts:6622-6778`), `reasoningEffort` per turn (`:931-1011`). MIT. |
| dshfiles `plugins/@dshfiles/ai-accounts/src/claude-cli.ts` | `~/dev/dshfiles` (working copy)  | The opposite design: Claude Code as a _model_. One `claude -p` per conversation with `--tools ''`, `--strict-mcp-config`, `--system-prompt-file`, `--effort`; DSH's own tools reach it only through a bridge MCP server, a call is held until DSH ran it (`:470-512`). DSH's loop owns approvals, rows, todo, subagents. MIT (the user's).                                                                                                                                                                                                                                                        |
| notrecode `plugins/agent-runtimes`                         | main `74756e87`                  | Claude Code (`claude -p` stream-json), Codex (`exec --json` and app-server), OpenCode, Copilot, Vibe, pi, Command Code. One process per turn; the CLI runs its own tools; notrecode posts its rows, stores the session, records usage and rate limits, leases accounts.                                                                                                                                                                                                                                                                                                                           |

## Quality session

Scratch `NOTRECODE_HOME` and project under the workspace's `.tmp/`, source CLI (`node apps/cli/src/main.ts`), `agent-runtimes`
enabled, no account plugin (each CLI on its own login). Claude Code 2.1.314, codex-cli 0.174.0, OpenCode 2.4.2 (no
provider signed in: the free `opencode/deepseek-v4.1-flash-free` model). Eight short turns, all under 50 s.

| #   | Turn                                                            | Verbatim                                                                                                                                        | Finding                                                                                    |
| --- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 1   | Claude: list notrecode tools, search `vision`, name your thread | "`tools_search` query `vision` → `{"tools":[],"searched":553}`" · "Thread id: unknown. `runtime_info` gives participant `local`"                | The gateway ran the PATH `notre` (installed d221e230, no `vision.look`) and knew no thread |
| 2   | Claude, ask mode: create `hello.txt`                            | "Permission to use Write has been denied because Claude Code is running in don't ask mode." · inbox: "nothing needs you"                        | No per-call approval: a write is refused, never asked                                      |
| 3   | Codex: same probe                                               | "`tools.search("vision")`: 0 results; 553 searched." · rows `[tool notrecode/tools.search] [failed]`                                            | Every Codex MCP row showed failed: Codex writes `"error": null` on success                 |
| 4   | OpenCode: any notrecode tools?                                  | "No notrecode MCP tools here"                                                                                                                   | OpenCode got no gateway at all                                                             |
| 5   | Claude after the fixes                                          | "`tools_search` `vision` → 2 results (`vision.look`, …), `searched: 554`" · "`approvals_getMode` → `"mode":"full-access"`, `"source":"thread"`" | Fixed: the running CLI serves, calls run in the turn's thread                              |
| 6   | OpenCode after the fix                                          | "keys: `opencode`, `automation`, `browser`, `notrecode`, …" · "Earlier call, before catalog update: absent."                                    | Fixed, with a caveat: OpenCode may build the first step before the server answered         |

A recorded Claude Code turn with a background subagent printed two `result` lines carrying the same process-wide ledger
(`modelUsage`, `total_cost_usd` 0.0147): notrecode recorded both, so the turn's cost and tokens counted twice. Fixed here:
the turn records the ledger once. OpenCode's `step-finish` is per step (summing is right). Recorded on codex-cli 0.174 and
fixed here too: the app-server's `turn/completed` carries no usage at all (spend arrives per model response on
`thread/tokenUsage/updated`, `total` thread-wide and `last` per response), and `codex exec`'s `turn.completed.usage` is
the whole session's across `exec resume` (32 522 then 65 209 input tokens over two turns), so every resumed turn
re-recorded the session; the thread now keeps the session's running total and a turn records its growth.

What worked: `notre chat --agent claude-code|codex|opencode` printed the answer (daily-drive P12 is gone), resume on the
same thread, live tool rows, usage and the CLI's global instructions (`OUGABOUGA`).

## Ranked gaps

| Rank | Gap                                                   | t3code / dshfiles                                                      | notrecode today                                                                                                                                   | Fix size | Status                                                                                                    |
| ---- | ----------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------- |
| 1    | The CLI agent's notrecode calls know no thread or run | t3code per-session MCP servers (`ClaudeAdapterV2.ts:2003`)             | `mcp-gateway.ts:14` env had `NOTRECODE_HOME` only; `mcp/src/cli/mcp.ts:49` passed no scope                                                        | S        | ✓ landed here                                                                                             |
| 2    | The gateway ran the PATH `notre`, another build       | dshfiles runs its bridge with `process.execPath` (`claude-cli.ts:478`) | `mcp-gateway.ts:16` `command: 'notre'`                                                                                                            | S        | ✓ landed here                                                                                             |
| 3    | No per-call approval: ask mode refuses, never asks    | t3code `canUseTool` (`:14099`), Codex `requestApproval` (`:6622-6778`) | `protocols.ts:324` `dontAsk`; `protocol-codex-app-server.ts:349` declines every ask                                                               | M–L      | ✓ landed here: runs live approvals, Codex app-server, Claude Code stdio                                   |
| 4    | Codex MCP rows all "failed"                           | —                                                                      | `protocols.ts:282` read `error: null` as an error                                                                                                 | XS       | ✓ landed here                                                                                             |
| 5    | OpenCode gets no notrecode tools                      | —                                                                      | `protocol-opencode.ts` had no gateway                                                                                                             | S        | ✓ landed here                                                                                             |
| 6    | CLI tool rows are generic, not the native row kinds   | t3code `CodexToolPresentation.ts`; DSH runs its own tools              | `Write`/`Bash`/`Edit`/`shell`/`file_change`/`mcp__notrecode__*` render generically; the name map exists in `plugin-manager/src/claude-code.ts:29` | M        | ✓ landed here: Claude Code, Codex, OpenCode tool views                                                    |
| 7    | No effort / thinking budget pick                      | dshfiles `--effort` (`claude-cli.ts:512`); t3code `reasoningEffort`    | `claudeArgs`/`codexArgs` pass none                                                                                                                | S        | ✓ landed here (Claude Code, Codex exec)                                                                   |
| 8    | `TodoWrite` / Codex plan updates are plain rows       | t3code todo list as a plan (`:13107`, `:9452`)                         | `agent-plan` never sees them                                                                                                                      | M        | ✗ nothing to map headless: claude -p and codex exec offer no plan tool (recorded)                         |
| 9    | Subagent calls flattened into the parent              | t3code reads `parent_tool_use_id` (`:2480`)                            | `ClaudeLine` drops it                                                                                                                             | M        | ◐ landed here: no subagent narration as the answer, `Agent` answered by `task_notification`; nesting open |
| 10   | Steer `now`, one process per turn                     | t3code `streamInput`; dshfiles long-lived process                      | `agent.steer` `now` → `SteerUnsupported`; stdin closed after the prompt                                                                           | L        | open                                                                                                      |
| 11   | Checkpoints and rewind of a CLI turn's edits          | t3code `checkpointing` (`:780`), `resumeSessionAt`                     | ⚠ unverified whether `checkpoints` snapshots around an external turn                                                                              | M        | open                                                                                                      |
| 12   | dshfiles' CLI-as-model bridge                         | dshfiles `claude-cli.ts`                                               | none                                                                                                                                              | L        | CANDIDATE (owner)                                                                                         |

Already fine, with evidence in the plugin's tests or this session: resume across restarts (the session marker), images,
account fallback and rate-limit windows, cost and usage, live streaming, interrupt (process-group kill), the orphan
sweep at the next start.

## Per-call approvals (rank 3): the design question

notrecode's run approvals _suspend_: `awaitApproval` parks the run in `waitingApproval`, the body exits, and `runs.approve`
resumes it by replaying the journal (`plugins/runs/src/run-scope.ts:224-266`). A CLI's permission request is answered
while the CLI process waits on it, so the turn cannot suspend: its body must stay alive, holding the process, while the
same approval card shows and `runs.approve` / `runs.reject` decides it. A crash or restart loses the CLI process anyway
(the turn already fails as "may have run" with Retry), so this wait does not need to survive one.

What each CLI offers to ask through:

1. Claude Code: `--permission-prompt-tool stdio` with stdin kept open: the CLI writes a `control_request` (`can_use_tool`)
   and waits for a `control_response` (the Agent SDK's `canUseTool` is this). Keeping stdin open is also what steer `now`
   needs (rank 10). The alternative, `--permission-prompt-tool mcp__notrecode__<op>`, runs the decision in the separate
   `notre mcp serve` process, which holds no run.
2. Codex app-server: `item/commandExecution/requestApproval`, `item/fileChange/requestApproval` and
   `item/permissions/requestApproval` already arrive on the runtime's own connection; today they are declined at once.
3. Codex exec, OpenCode, Copilot, Vibe, pi: no per-call channel in headless mode; they keep the thread-mode switch.

The seam: a non-suspending approval in `runs` (`RunScope.liveApproval`: persist `waitingApproval` with the call's tool,
input and directory, keep the fiber, wait for the decision signal, journal it), then each protocol maps its ask onto it.
Order: Codex app-server first (the channel exists), then Claude stdio (needs the open stdin and the `control_request`
decoder).

## The CLI-as-model bridge (rank 12): a candidate, not a plan

dshfiles runs Claude Code as a language model: no built-in tools, its own tools over MCP, each call held until DSH ran it.

1. What notrecode would gain: per-call approvals, native row kinds, todo and plan, subagents, checkpoints and rewind, steer
   `now`, effort — all from the native loop, on the subscription the CLI bills (ranks 3, 6, 8, 9, 11).
2. What it would lose: Claude Code's own agent loop and its native tools (its edit, search, `Task` subagents and skills),
   its compaction, hooks and plugins, and whatever subscription behaviour depends on the CLI's own tool use; every turn
   carries notrecode's system prompt and tool catalog instead.
3. It is a second Claude runtime beside the CLI one, not a replacement: the owner decides (plans/31 row).
