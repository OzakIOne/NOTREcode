# Blind council: which project drives an agent CLI best, t3code, DSH, pi or NOTREcode? (2026-12-28)

**For driving the official programs, ours comes first by a small margin, because a running Claude turn survives a server
restart; t3code is second and better at Codex and at control during a turn. pi has the best design of the four, but it
wraps no CLI: it runs its own loop on the providers' APIs. DSH is last.**

The margin is thin. One of the four seats put t3code ahead of ours for official programs, and the check afterwards found
one more Codex fault in ours that no seat had seen.

## Result

Scores are out of 10: the average of the seats' last answers, then lowered or raised by the check, in half points.

| Project | Restart and crash | Control in a turn | Upkeep | Tokens and memory | Average |
| ------- | ----------------: | ----------------: | -----: | ----------------: | ------: |
| pi      |               8.5 |               5.5 |    8.5 |               7.5 |     7.5 |
| Ours    |               7.5 |               7.0 |    6.5 |               7.0 |     7.0 |
| t3code  |               7.0 |               8.5 |    4.0 |               7.0 |     6.6 |
| DSH     |               6.0 |               7.0 |    6.5 |               4.5 |     6.0 |

pi's average answers another question (how good is a loop you own). Subscriptions here go through the official CLIs only,
which rules pi out: under that condition the seats that scored it gave it 2 to 2.5.

| Project | Strength                                                                                                             | Weakness                                                                                                                         |
| ------- | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Ours    | A small keeper process holds each Claude or `codex exec` turn, so the next server re-attaches with open questions    | Codex: messages wait for the turn's end, retried errors count as failures, app-server turns have no keeper                       |
| t3code  | Real Codex steering, live model change, stop of one task, careful reading of Codex errors                            | No provider process survives the server: the turn is cut and continued by a new prompt. Two adapters of 20,373 and 11,942 lines  |
| pi      | Owns the loop: stored steps, a tool is replayed only when marked safe, a clear end of turn                           | Wraps no CLI, and uses subscriptions by presenting itself as the official client                                                 |
| DSH     | Its own loop has a durable log and a careful resume policy; one set of tools for every model                         | Claude runs without a stored session and is killed on stop; an approval lives in memory only                                     |

## What the seats scored

Four seats: S1 and S2 are Claude Opus 5.6, S3 and S4 are GPT-6.2 Astra. An arrow is a change in round 2.

| Question                       | Seat | Ours    | pi      | t3code  | DSH     |
| ------------------------------ | ---- | ------- | ------- | ------- | ------- |
| 1. A process or server dies    | S1   | 9 → 8.5 | 8       | 6 → 6.5 | 5       |
|                                | S2   | 8       | 7 → 7.5 | 6 → 6.5 | 5       |
|                                | S3   | 8       | 9       | 7       | 7       |
|                                | S4   | 9 → 8.5 | 9.5     | 8       | 7       |
| 2. Control during a turn       | S1   | 7       | 4       | 8       | 6       |
|                                | S4   | 8       | 7       | 9       | 8       |
| 3. Upkeep when the CLIs change | S2   | 6       | 8       | 4       | 7       |
|                                | S3   | 7       | 9       | 4       | 6       |
| 4. Tokens and memory           | S1   | 8 → 7.5 | 6 → 6.5 | 7       | 4       |
|                                | S2   | 7       | 7.5     | 6.5     | 4       |
|                                | S4   | 8 → 7   | 9       | 7 → 8   | 6       |
| 5. Build on it                 | S1   | 8       | 7 → 7.5 | 7       | 5       |
|                                | S2   | 7 → 7.5 | 8       | 7       | 5 → 4.5 |
|                                | S3   | 9       | 8       | 8       | 7       |
|                                | S4   | 9 → 8   | 8 → 9   | 8 → 8.5 | 7       |
| 5b. Official programs only     | S1   | 8       | 2.5     | 7       | 5       |
|                                | S2   | 8       | 2       | 7       | 4.5     |
|                                | S4   | 8       | 2       | 9       | 7       |

- With no condition the last picks are two for ours (S1, S3) and two for pi (S2, S4).
- For official programs only, all four picked ours in round 1. In round 2, S4 moved to t3code because of our Codex faults.
- S2 answered question 4 only in round 2.
- What the check changed: ours lost 0.75 on question 1 (the Codex faults below) and half a point on question 2
  (a claim that it goes furthest on Claude was wrong). The other changes are rounding.

## Claims that decide the ranking

Read in the original source at the commits below. Nothing was run.

| Claim                                                                       | Verdict           | Where                                                                                                                                                                                                             |
| --------------------------------------------------------------------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Our keeper is detached and hands open questions to the next server          | True              | `plugins/agent-runtimes/src/keeper/client.ts:261`, `keeper/keeper-main.ts:565-576`                                                                                                                                |
| If our keeper dies, its CLI is stopped and the delivery is "uncertain"      | True              | `keeper/client.ts:507-513`, `process.ts:1232-1234`; Retry is manual by default, `builtin.ts:186-192`                                                                                                              |
| Only ours hands a running turn over                                         | Too broad         | True for Claude and `codex exec`; Codex app-server turns have no keeper, `turn.ts:2090-2095`                                                                                                                      |
| Two silent minutes stop our CLI                                             | False by default  | That limit is for sessions that are not warm; warm is the default, `plugin.ts:1313, 1339-1345`                                                                                                                    |
| Our Codex app-server ignores `willRetry` and ends the turn on any error     | True              | `protocol-codex-app-server.ts:407-415, 801-804`                                                                                                                                                                   |
| Our Codex never takes a message during a turn                               | True              | `plugin.ts:2036`: it is always queued                                                                                                                                                                             |
| t3code keeps no provider process over a restart                             | True              | [`ProviderRuntimeRecoveryService.ts:1126`](https://github.com/pingdotgg/t3code/blob/32d877ec852b/apps/server/src/orchestration-v2/ProviderRuntimeRecoveryService.ts#L1126)                                        |
| t3code's continuation after a restart is only an option                     | False             | On by default, [`settings.ts:1578`](https://github.com/pingdotgg/t3code/blob/32d877ec852b/packages/contracts/src/settings.ts#L1578)                                                                               |
| t3code steers Codex and reads `willRetry`                                   | True              | [`CodexAdapter.ts:10673`](https://github.com/pingdotgg/t3code/blob/32d877ec852b/apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts#L10673), `:6819`                                                        |
| Only ours moves a blocking command aside to deliver a message to Claude     | False             | t3code does it too, [`ClaudeAdapter.ts:12145`](https://github.com/pingdotgg/t3code/blob/32d877ec852b/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts#L12145)                                           |
| pi replays a tool only when the stored and the current rule both allow it   | True              | [`tool.ts:275-305`](https://github.com/badlogic/pi-mono/blob/d5c6ac060b29/packages/durable/src/harness/tool.ts#L275-L305); forced disk writes are off by default                                                  |
| pi presents itself as Claude Code on a subscription                         | True              | [`anthropic-messages.ts:1237`](https://github.com/badlogic/pi-mono/blob/d5c6ac060b29/packages/ai/src/api/anthropic-messages.ts#L1237), `:1428`                                                                    |
| pi keeps the cache warm for everybody                                       | False             | Only in its coding agent, not in the durable one, and only when a price test passes, [`cache-warming.ts:83-106`](https://github.com/badlogic/pi-mono/blob/d5c6ac060b29/packages/ai/src/cache-warming.ts#L83-L106) |
| DSH loses an open approval when its process ends                            | True              | [`user-approval/src/index.ts:294-338`](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726e/packages/interaction/user-approval/src/index.ts#L294-L338): a promise in memory                                                                                     |
| DSH's Claude plugin starts without a stored session and is killed on stop   | True              | `claude-cli.ts:509, 627-633` in the plugin's own repository                                                                                                                                                       |
| Memory and tokens really saved, and behaviour in a crash under load         | Not checkable     | Needs a run. The code only gives estimates: about 250 MB for one of our warm Claude sessions, about 150 MB for one of DSH's                                                                                       |

### One fault no seat found

The plain `codex exec` path has the retry fault too. Codex 0.179.0 prints an `error` line for every error notice,
also when it is about to retry
([`event_processor_with_jsonl_output.rs:630-641`](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/exec/src/event_processor_with_jsonl_output.rs#L630-L641)).
We read each such line as the turn's failure (`packages/agent-runtime-contracts/src/codex-lines.ts:77`), a later
`turn.completed` does not clear it, and `plugins/agent-runtimes/src/turn.ts` then fails the turn. So a turn that lost
its connection, recovered and finished can be shown as failed. This is read in the code, not reproduced.

## What to take

Small is under a day, medium a few days, large a week or more; these are guesses.

| From   | What                                                                                                     | Our files                                                         | Size   |
| ------ | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ------ |
| t3code | An error Codex retries does not end or fail the turn, on both Codex paths. First                         | `protocol-codex-app-server.ts`, `codex-lines.ts`, `turn.ts`       | Small  |
| t3code | Answer a Claude control request of an unknown kind with an error instead of silence                      | `protocols.ts:226-228, 766-784`                                   | Small  |
| t3code | Send a message into a running Codex turn, naming the turn it expects (`turn/steer`)                      | `plugin.ts:2036`, `protocol-codex-app-server.ts`                  | Medium |
| t3code | Change the model of a running Claude session                                                             | `process.ts`, `contributions/steering.ts`                         | Medium |
| Ours   | Put the Codex app-server under the keeper that Claude already has                                        | `turn.ts:2090-2095`, `keeper/`                                    | Large  |
| pi     | Store with each tool call of our own loop whether it may be replayed; replay only if it is still allowed | `plugins/agent-loop/src/`                                         | Medium |
| pi     | Ping the cache only when the expected saving is above a price, instead of above 50k tokens               | `cli-cache-warm.ts:35-45, 84-98`                                  | Small  |
| DSH    | After a crash whose last step is unsettled, ask before resuming                                          | `contributions/runs-control.ts`; compare with `handoverRetry` first | Small  |

Do not take: pi's subscription route, t3code's adapter layout, DSH's Claude process without a stored session.

Every row, and every deletion below, is an open line in [runtime hardening](../plans/work/runtime-hardening.md).

## What to delete

1. The repeated reading of Claude's lines: `protocols.ts`, `session-lines.ts` and `keeper/open-asks.ts` each decode them.
   One shared module, small to medium. The native keeper has a further copy in Blood, which has to stay in step.
2. One of the two keepers, once the native one's trial week has been judged (not before 2027-01-01,
   [native keeper](../plans/work/native-keeper.md)).
3. One of the two Codex paths, `codex exec`, but only after the app-server has a keeper and steering. Not now.

## What changed since the earlier rounds

- **24 December** ([note](blind-council-harness-2026-12-24.md)) read our code alone, with five seats of one model, and
  compared nothing. Since then Claude sessions use the running server for their tools by default, the optional native
  keeper arrived, a turn waits for an account that refills within 15 minutes, one background command can be stopped, Codex
  approvals show on the thread, and resuming a Codex session went from 203,473 to 2,816 bytes.
- **16 December** ([note](claude-driver-strategy-2026-12-16.md)) gave a median of 8 out of 10 for keeping the CLI and the
  keeper. That still holds for Claude. Warm sessions were an option then and are the default now. The weak spot has moved
  from Claude's orchestration to Codex.
- t3code was judged on its state of 5 December then, and on 28 December now.

## Doubts

1. **The seats were only half blind.** All of them recognised pi and t3code (t3code at 45 to 98 % certainty) from names left in
   the code. The Opus seats guessed DSH at 40 to 65 %. Nobody named NOTREcode, but S2 thought ours "may be the
   requester's own project (about 50 %)", which may have helped our score.
2. **Two models only.** Agreement between two seats of one model says little.
3. **Questions 2 and 3 had two seats and one round.** S3 has no round 2.
4. **Our lead rests on the keeper working in practice.** Nobody killed processes at random under load. Whether a keeper
   survives a service manager that stops the whole process group was not checked.
5. The upkeep score reads size and structure, not the time past CLI updates took.

## How it was done

Sources, all from public repositories except the DSH plugin and read only:
[t3code `32d877ec852b`](https://github.com/pingdotgg/t3code/commit/32d877ec852b) (28 December),
[pi `d5c6ac060b29`](https://github.com/badlogic/pi-mono/commit/d5c6ac060b29) (28 December),
[DSH `a27af8b2726e`](https://github.com/deepseek-ai/deepseek-harness/commit/a27af8b2726e) (26 December) with the owner's
Claude plugin for it (6 December), and ours at `617d490c3c24` (28 December).

- Only the code that drives the CLIs was copied, renamed A to D, without plans, agent files or history. Each seat had
  another order of the four. Round 2 showed the strongest claims without saying who made them.
- **A first run was thrown away.** The seats had inherited the shell's environment, whose variable names gave our name
  away. None of those answers count; round 1 was run again with an empty environment.
- Two leaks stayed. The Claude seats could see their account's email address, and a folder path that names one of the projects.
- **Missing seats:** S3 in round 2, to spare its account, and any third provider, because none could be run blind.

| Account         | Calls                                                             | Used before → after                         |
| --------------- | ----------------------------------------------------------------- | ------------------------------------------- |
| Claude          | 15: 9 counted, 4 thrown away (2 of them stopped early), 2 probes  | Week 39 % → 40 %, shared with other work    |
| Codex account 1 | 12: 7 counted, 4 thrown away (2 of them stopped early), 1 probe   | Five hours 14 % → 96 %, week 3 % → 16 %     |
| Codex account 2 | 1, counted                                                        | Week 2 % → 2 %                              |

Prompts and answers word for word: `.tmp/council/2026-12-28/wrap/` (`prompts/`, `r1/`, `r2/`), not in the repository.
