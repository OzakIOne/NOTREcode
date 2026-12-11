# gpt-6.1-terra: a 500k window, "context exhausted" at 7–9% under DSH, and no such limit through Codex CLI

2026-12-08. Investigation for the web-ux lead. Question: two DSH subagents on the DSH agent `terra` (Codex CLI,
account `codex-emialex`, model `gpt-6.1-terra`, effort medium) stopped within minutes saying their context was used up
after a few files. Is that the DSH Codex driver, or Terra itself? Same model, same account, same effort, driven by
maocode instead.

**Answer in one line: not the window, not the prompt/tool overhead, not effort — the model produced the "exhausted"
message itself at 37.5k and 46.5k tokens of a 500k window, while the same model through maocode's Codex CLI read the
test files at a 57k prompt, a follow-up at 69k, and a multi-phase brief at 607k billed input without claiming any
limit.**

## 1. How maocode drives Codex

1. `plugins/agent-runtimes/src/protocols.ts` (`codexProtocol`, `codexArgs`) runs `codex exec --json
   --skip-git-repo-check --sandbox read-only|workspace-write [-c model_reasoning_effort=…] [--model <id>]
   [resume <session>] <prompt>`, one process per turn; `protocol-codex-app-server.ts` is the opt-in
   `codex-app-server` variant. The commentary and tool rows come from the CLI's own JSON events; the CLI executes its
   own tools.
2. `plugins/ai-accounts` routes each external turn: `agent.external.account` leases an account of that CLI's kind and
   returns its environment, for Codex exactly `{ CODEX_HOME: profileDir }` (`plugins/ai-accounts/src/drivers.ts`).
   maocode never reads, copies or rewrites the CLI's tokens; it points the official CLI at the home that already holds
   its login.
3. Existing DSH homes can be attached instead of re-signed-in: `mao accounts import-from dsh` reads only
   `<DSH_HOME>/plugins/ai-accounts/accounts.json` (bounded), and for a Codex row points the account at its effective
   home — here the shadow home `/Users/astahmer/.codex-dshx/primary` whose `sessions` symlink is `~/.codex/sessions`.
   Rejected in code: any credential materializer, copy or read (`plugins/ai-accounts/src/import-dsh.ts`).
4. Model and effort: a saved agent with `harness: codex` forwards the turn to the runtime
   (`plugins/agent-loop/src/plugin.ts`); the runtime passes the model as `--model` and effort as
   `-c model_reasoning_effort` (`plugins/agent-runtimes/src/plugin.ts`, read from `agent-loop.reasoningEffort`).

Scratch instance used here: `MAOCODE_HOME=.tmp/terra-home` (plus scratch XDG dirs), no `~/.maocode`, no server.
maocode itself writes nothing into the profile; only the Codex CLI writes its own session/state files there (the
shadow home's `sessions` symlink lands them in `~/.codex/sessions`). Account:
`mao accounts import-from dsh --apply --only codex-emialex` → `codex-emialex`, profile `/Users/astahmer/.codex-dshx/primary`,
`accounts status` = authenticated (chatgpt). No credential was copied anywhere.

## 2. What actually failed on the DSH side (today, ~12:23)

Both DSH sessions are stored under `~/.dsh/sessions/--Users-astahmer-dev-maocode-threads-agent-web-ux--/`. Nothing in
a Codex rollout file: the DSH route is not the Codex CLI. It is DSH's `dsh-llm-pi-ai` adapter calling pi-ai's
`openai-codex-responses` API directly (`store: false`, `instructions` from the system message, the model's tool list,
`reasoning: { effort }`; no `max_output_tokens` field). That is why there is no `~/.codex/sessions/…` rollout for these
two runs and why `codex exec` debugging would find nothing.

| DSH session                            | Label                                  | Created → ended (Europe/Paris) | Steps / tool calls | First request           | Peak request (prompt + output) | Model · effort         | Window DSH recorded         | Refusal                                                                                                                                                   |
| -------------------------------------- | -------------------------------------- | ------------------------------ | ------------------ | ----------------------- | ------------------------------ | ---------------------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `be22828f-8f70-4124-8da0-a8bf30974975` | "Codex: agent swarm with shared cache" | 12:22:57 → 12:24:03            | 7 / 9              | 25,140 tokens, 0 cached | 37,555                         | gpt-6.1-terra · medium | 500,000 (`request/context`) | step 6: "available context budget is exhausted"; step 7: "Context budget exhausted before Phase 1"                                                        |
| `07433e28-3e78-4917-aea0-06a8ff056398` | "Codex: process registry slice 2"      | 12:22:57 → 12:24:41            | 15 / 12            | 25,083, 0 cached        | 46,476                         | gpt-6.1-terra · medium | 500,000                     | step 9: "Blocked: unable to finish … in this turn"; after a dshfiles child-turn guard nudge, one patch, step 15: "cannot complete … within this response" |

What the first request was made of (session 1, characters of text):

| Part                                                                    | Chars          | ~Tokens |
| ----------------------------------------------------------------------- | -------------- | ------- |
| DSH system prompt ("You are an AI agent powered by DeepSeek Harness…")  | 8,883          | 2.2k    |
| Workspace instructions (global `AGENTS.md` + repo `AGENTS.md`, inlined) | 42,360         | 10.5k   |
| Skills catalog (62 skills, names + one-line descriptions)               | 20,837         | 5.2k    |
| Session reminder (cwd, DSH file policy, delegation depth, time zone)    | 1,740          | 0.4k    |
| Task brief                                                              | 2,805          | 0.7k    |
| 40 tool schemas (`request/header.tools`)                                | 41,289 of JSON | ~10k    |
| Time line                                                               | 260            | —       |

The run then loaded three skill bodies at once (`adopt-from-reference` 6,081 chars, `plan-and-delegate` 17,901,
`performance-optimization` 5,390) and read the rules brief. Peak request in session 1 is 37,555 tokens (113 new input

- 37,376 cached + 66 output); session 2 peaks at 46,476 (90 + 46,208 + 178). So the biggest context either run ever
  held was **7.5% (37.5k) and 9.3% (46.5k) of the 500k window**, and the 46.5k request still succeeded.

No DSH-level limit fired: the session has no error event, no compaction event, no provider failure. The phrase is
inside the model's own streamed text (`assistant/message.stream` → `text-chunks`); the driver never wrote it.

## 3. The same model and account through maocode (Codex CLI)

Setup: `MAOCODE_HOME=.tmp/terra-home`, account `codex-emialex` imported as above, `agent-runtimes` enabled, thread
effort `agent-loop.reasoningEffort=medium`, `mao chat --agent codex --model gpt-6.1-terra`.

Task 1 — the 6-file read (`packages/kernel/src/kernel.ts`, `plugins/threads/src/store.ts`,
`packages/agent-runtime-contracts/src/contracts.ts`, `plugins/budgets/src/ui/budgets.ts`,
`plugins/reviews/src/reviews-plugin.ts`, `plugins/triggers/src/plugin.ts`; ~4.3k lines), then a follow-up turn. Thread
`08795b50-0c87-4f1b-a3c7-abe0ac9c7d8c`, runs `67e57758-8e44-4bed-88ac-5a112e5b3908` and
`861d9c82-c8c1-4e54-992e-c3b7531fdd09`.

| Turn          | Model responses | Prompt per response (input tokens) | Cached on the last | Thread total input       | Window the CLI reported | Result                                            |
| ------------- | --------------- | ---------------------------------- | ------------------ | ------------------------ | ----------------------- | ------------------------------------------------- |
| 1 (6 files)   | 3               | 31,867 → 48,567 → 57,236           | 48,512             | 137,670                  | 475,000                 | 3 bullets per file, `completed`, no limit claimed |
| 2 (follow-up) | 2               | 67,427 → 69,075                    | 67,328             | 274,172 (216,960 cached) | 475,000                 | answered from the same context, `completed`       |

Task 2 — a deliberately DSH-shaped multi-phase brief (Phase 1 inventory → `plan.md` → Phase 2 implement → Phase 3
measure; "message the lead ≤10 lines, then continue"). Thread `6659871b-a987-41e6-af12-752419751ab2`, run
`c5440f71-e01a-4d05-a809-096fa8ab9176`: **11 model responses, prompt 36,215 → 66,024 tokens, 607,313 billed input
(553,088 cached), `completed`.** It stopped only to ask which feature to build (the brief deliberately left it open),
not for context.

Evidence: `~/.codex/sessions/2026/12/08/rollout-2026-12-08T12-41-42-…jsonl` and
`rollout-2026-12-08T12-43-12-…jsonl` (`turn_context.model = gpt-6.1-terra`, `effort = medium`,
`model_context_window = 475000`, a `token_usage_record` per response, `task_complete.error = null`), plus
`mao usage report --by thread/account`: account `codex-emialex`, 3 usage records, 881,485 input tokens, 770,048 cached.
`mao traces list` is unavailable here because the tracing plugin is built in and disabled; no trace evidence exists for
these runs.

## 4. Ruled out, and the cause left standing

1. **The model's window — ruled out.** Failures at 37,555 and 46,476 tokens are 7.5% and 9.3% of the 500k window
   DSH itself recorded. Codex CLI's own catalog (`~/.codex/models_cache.json`, codex-cli 0.174.0) says
   `gpt-6.1-terra`: `context_window 500000`, `max_context_window 872000`; the CLI's effective `model_context_window`
   was 475,000. pi-ai's catalog (`@earendil-works/pi-ai` `openai-codex.json`) agrees: `contextWindow: 500000`,
   `maxTokens: 128000`. Nothing near 37k.
2. **Driver overhead (tool schemas, skills catalog, AGENTS duplication) as the size trigger — ruled out.** DSH's first
   request was 25,140 tokens; maocode's Codex CLI first request was **31,867** — maocode's prompt is the bigger one, and
   it went on to 57k and 69k in one thread without trouble. Overhead explains a slower/costlier start, not a refusal at
   7.5% of the window.
3. **Effort — ruled out.** Both sides ran `medium`; the second DSH run at the same effort also produced the same kind
   of "cannot finish in this response" after a nudge.
4. **A DSH limit/error — ruled out.** No error, compaction or budget event in either session; the text is model
   output. The pi-ai request body has no output cap and no context arithmetic of its own.
5. **Therefore: Terra's own turn-budget behaviour.** The failure is gpt-6.1-terra yielding on long, multi-phase
   delegation briefs and _narrating_ a context limit that does not exist. The same model, account, and effort under a
   different harness (Codex CLI through maocode) did the 6-file read at 2× the context and 607k billed input without
   any such claim. A scan of all 272 stored DSH `gpt-6.1-terra` sessions found no other self-declared exhaustion than
   today's two; the six earlier ones sampled reached 30k–100k tokens (one ran 78 tool calls over 7 turns) without a budget
   claim. The most consistent driver-side contributor is the _shape_ of the DSH prompt — a 62-skill catalog plus three big
   skill bodies plus a 3-phase brief — not its size.

## 5. Cheapest fix

No maocode change: maocode's Codex CLI route already behaves, and there is nothing to fix on the pi-ai side that the
evidence supports changing blind. The fault is the model's policy, so the cheapest fix is routing: **don't give
`gpt-6.1-terra` multi-phase delegation briefs** (the owner's current rule — Flash/Sol/Opus for those) and keep Terra
for bounded, single-purpose turns, which is what it did well in the maocode runs. If Terra must take long briefs, the
one cheap experiment is a one-line budget statement in the agent's own instructions ("you have a 475k-token context;
never stop for context budget — continue until the task is done or a real blocker exists") and a re-run of the same
brief; that mitigation is untested here.

## 6. Reproduce

```sh
export MAOCODE_HOME=$PWD/.tmp/terra-home XDG_DATA_HOME=$PWD/.tmp/terra-data \
  XDG_STATE_HOME=$PWD/.tmp/terra-data/state XDG_CACHE_HOME=$PWD/.tmp/terra-data/cache
node apps/cli/src/main.ts accounts import-from dsh --apply --only codex-emialex   # metadata only, no copy
node apps/cli/src/main.ts plugins enable agent-runtimes
T=$(node apps/cli/src/main.ts threads new "terra probe" --json | jq -r .id)
node apps/cli/src/main.ts config set agent-loop.reasoningEffort medium --thread "$T"
node apps/cli/src/main.ts chat --agent codex --model gpt-6.1-terra --yes "$T" "Read these 6 files and summarise each in 3 lines: …"
node apps/cli/src/main.ts usage report --by thread --json
# tokens and window: the rollout-*.jsonl the CLI writes under $CODEX_HOME/sessions (here ~/.codex/sessions/2026/12/08/)
```

DSH side: decompress `~/.dsh/sessions/<workspace>/<session>/session.v4.jsonl.zstd` (`zstd -dc`) and read
`request/context`, `request/header`, the `assistant/message` `usage`/`stream` blocks.

## 7. Unverified / limits

1. Why Terra produced the claim is not observable from the outside: no provider-side state is recorded, so "the model's
   own turn-budget policy" is the best-supported explanation, not a mechanism proven in the model.
2. The one-line budget mitigation in §5 is untested.
3. The maocode runs used the Codex CLI route (by design); they cannot prove what the pi-ai Responses route would do
   with a different prompt shape.
4. The DSH runs the owner placed at ~12:20 are the two sessions created at 12:22:57 local; no DSH terra session exists
   for exactly 12:20 (the previous one is 11:22:30, a different task and model).
5. `mao traces`/`runs.inspect` evidence does not exist for these runs: the tracing plugin is disabled by default and
   was left off; the Codex session JSONL and usage records are the evidence used instead.
