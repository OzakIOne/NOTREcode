# Claude live-capture (S0 of plans/work/claude-runtime.md)

Records the real `claude -p --input-format stream-json --output-format stream-json --verbose --replay-user-messages`
against a loopback Anthropic Messages API whose answers are scripted and held on events, so every race is reproducible.
It writes NDJSON: each stdin and stdout line, every model request the CLI made, and notes such as gate releases. The
sanitized captures are the fixtures in `plugins/agent-runtimes/test/fixtures/claude-live/`. Their invariants are tested
by `plugins/agent-runtimes/test/claude-live-captures.test.ts`, and `fake-claude.mjs` replays them.

## Use

```sh
# loopback: a scratch CLAUDE_CONFIG_DIR and a fake API key, no subscription spent
CLAUDE_BIN=$(readlink -f "$(command -v claude)") node poc/claude-live-capture/capture.mjs <scenario> <outDir>
# one real run: the profile in CLAUDE_CONFIG_DIR pays (real-background-agent only)
CLAUDE_CONFIG_DIR=<profile> node poc/claude-live-capture/capture.mjs real-background-agent <outDir> --real
# fixture: paths, thinking signatures, account MCP tools, skills and quota details removed
node poc/claude-live-capture/capture.mjs --sanitize <raw.ndjson> <fixture.ndjson> '{"claude":"2.1.332","host":"…","model":"…","recorded":"YYYY-MM-DD"}'
```

Scenarios: `two-turns`, `priority-{next,later,now}-during-running-tool`, `priority-{next,later,now}-during-final-request`,
`priority-now-during-sleep`, `interrupt-held-permission`, `interrupt-running-tool`, `interrupt-with-queued-later`,
`resume-same-uuid`, `background-agent-late`, `background-agent-stdin-closed`, `real-background-agent`.

## What it proved (2026-12-11)

Loopback captures used `claude-code-2.1.332` (Nix store build) on cachyos, linux-x64. The one subscription run used
`2.1.314` on the Apple M4 with the `claude-r` profile and `--model haiku`: the M4 has no 2.1.332, so the real capture
is one patch line older.

1. Every stdin message with a `uuid` gets `command_lifecycle` `queued` → `started` → `completed` | `cancelled`, plus a
   `user` echo with `isReplay: true`. Each `result` lists the `user_message_uuids` it answered.
2. `priority: "next"` written while a tool runs is read at the next tool barrier, inside the running turn. One
   result lists both uuids, and the model sees it with a note saying it arrived mid-turn. With no barrier left (the
   final model request already in flight) it becomes the next turn.
3. `priority: "later"` always waits for the turn and runs as its own turn.
4. `priority: "now"` does **not** stop a running tool. It waits the tool out (a 30 s sleep), ends that turn with
   `result.subtype: "success"`, `stop_reason: "tool_use"` and lifecycle `cancelled`, then runs the steer as a new turn
   that sees the tool result.
5. `control_request {subtype:"interrupt"}` stops a running tool or a held permission ask at once. The ask gets a
   `control_cancel_request`. The ack is `control_response` with `still_queued: [<uuids>]`, the result is
   `error_during_execution`, the process stays, and the queued messages then run.
6. A uuid the session already answered, sent again after `--resume`, is echoed and marked `completed` without a model
   call or a result: the CLI deduplicates by uuid across processes.
7. A background `Agent` whose subagent ends after the launching turn's result yields `task_notification`, then a wake
   turn whose `result` has no `user_message_uuids`. Proven on loopback and on the real subscription; the subagent's own
   Bash task is reported with `owned_by_subagent: true`.
8. With stdin closed right after the result, the CLI waits for its background agent, runs the wake turn, then exits 0.

## Limitations

1. One CLI version per capture. Re-record on a CLI upgrade and keep the invariants test green.
2. Loopback model calls are scripted. Model behaviour, rate limits and quota windows are not represented, except in
   the one real capture.
3. The harness lives in `poc/` because it needs `node:http` and `node:child_process` (allowlisted in
   `packages/transport/test/no-node-imports.test.ts`). It is evidence tooling, not product code.
