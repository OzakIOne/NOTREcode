# @notrecode/handoff

Hand a thread to another agent, runtime or model (plan 11 G16): **continue** the same thread with its whole history under a new owner, or **summarize** it into a compact brief that becomes the first message of a new thread linked to the source. It works the same for native agents and for external runtimes ([`@notrecode/agent-runtimes`](../agent-runtimes/README.md): Claude Code, Codex), because both read a thread's messages as their prompt: the brief is simply the new thread's first message.

## What it provides

| Entry                          | Exports                                                                                                    |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `@notrecode/handoff`           | `handoffPlugin(options?)` (setup needs `SqlClient`), `Brief` (the pure brief builder), `defaultBriefBytes` |
| `@notrecode/handoff/contracts` | `threadsHandoff`, `handoffBrief`, `handoffList`, `Handoff`, `HandoffTarget`, `AgentRef`, errors            |

| Operation         | Kind     | What                                                                                                                                                                                                                |
| ----------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `threads.handoff` | mutation | `{ threadId, to: { agent?, model? }, mode: 'continue' \| 'summarize', note?, run?, modelSummary?, maxBriefBytes? }` → `{ handoff, messageSeq, runId, started, next }`. `run` (default true) starts the target turn. |
| `handoff.brief`   | query    | The brief a summarize handoff would post, without posting it or calling a model: `{ brief, bytes, throughSeq, recent, omitted }`.                                                                                   |
| `handoff.list`    | query    | `{ owner, handoffs }`: the thread's handoffs (from it or into it), newest first, and the agent and model later `agent.run` calls without an agent go to.                                                            |

Every channel from the one exposure ([src/exposures.ts](src/exposures.ts)): agent tools, MCP tools, `notre threads handoff <thread> --agent <id> [--model <id>] --mode summarize|continue [--note …] [--run false]`, `notre threads brief <thread>`, `notre handoff list <thread>`, the web palette, plus the REPL's `/handoff <agent> [summarize|continue] [note]` and the web header's Branches sheet. Errors: `HandoffRefused` (unknown agent, archived thread in continue mode, a turn still running, a model summary without a model) and `HandoffFailure` (a step failed), each with a `hint`.

Recorded CLI output: [plugins/handoff/artifacts/threads-tree-handoff.txt](../../plugins/handoff/artifacts/threads-tree-handoff.txt), [repl-tree-handoff.txt](../../plugins/handoff/artifacts/repl-tree-handoff.txt). Screenshots: `apps/web/artifacts/{desktop,phone}-branches-*.png`.

## Design

1. **Two modes, one record.** Each handoff is a row in `handoffs` (`source_thread`, `target_thread`, from/to agent and model, `through_seq`, who, when). `continue` keeps the thread (`threadId === sourceThreadId`); `summarize` creates a new thread titled `"<source> (handoff)"`, links it under the source with `threads.link { kind: 'handoff', seq: throughSeq }` so `threads.tree` shows it, and posts the brief there. The source thread is never written by a summarize handoff.
2. **Owner routing is a seam, not an agent-loop change.** `agent.run`'s implementation is chosen by its `matchKey` (the agent id) before any `prepare` runs, so a thread's new owner cannot be applied by rewriting the input. The plugin adds an `around` on `agent.run` (band `policy`, through `contributeEach` so it does not import the agent loop): a call **without** an agent on a thread with a handoff owner is re-invoked through the kernel with the owner's agent (and its model unless the call names one), so the owner's impl — the native loop or an external runtime keyed on its id — resolves. A call that names its agent is never redirected; handing off again (to `default`, say) is the way back. `test/handoff.test.ts` fails without the seam.
3. **The brief is a budgeted selection, not a summary** (t3code's portable handoffs). Deterministic, pure ([src/brief.ts](src/brief.ts)): header (who, from → to, source id and how to read the rest: `messages.list` / `notre threads messages`), the original request in full (clipped at 2 000 characters), files touched (path fields of tool calls), tool activity per tool with failures and unanswered calls, then the newest messages that fit the byte budget (default 16 000 UTF-8 bytes, `maxBriefBytes` 1 024–64 000), the note, and the task line. Older messages are counted as `omitted`, never dropped silently. Same thread, same brief.
4. **Model summary is opt-in.** `modelSummary: true` (or `plugins.builtin.handoff.config.modelSummary.enabled`) streams one `models.invoke` call over the deterministic brief and inserts its text as `## Model summary`; the model is the config's `modelSummary.model`, else `to.model`, else the handoff is refused. Off by default: it spends tokens on every summarize handoff.
5. **Provenance.** The brief or continue note is posted as the caller; when the caller is an agent, it is posted as `handoff:<source>` (`automation`) on the agent's behalf, because an agent never reads its own messages as input (the delegation plugin does the same). Both carry an `Extension { kind: 'handoff' }` part with the handoff id, mode, source, through seq, from and to.
6. **Safety.** A `continue` handoff is refused while a run is active on the thread (stop it with `agent.interrupt` first) and on an archived thread (use `summarize`, which starts a new thread). The target agent is checked with `agents.get` when an agent registry is loaded. A turn that only waits for its agent's spent limit does not block it: it ends once the new owner's turn runs, and a turn that does not start leaves the thread with its owner, its model and that waiting turn, and says so in the thread.
7. **Across runtimes.** An external runtime reads every message after its own last one, text only, as its prompt (`ExternalThreadHistory`). After `continue` to `codex` on a thread Claude Code worked in, Codex's first prompt holds the whole history including Claude Code's answers; after `summarize` to `claude-code`, Claude Code's first prompt is the brief. The model the thread is set to moves too: the one the handoff names, else the current one where the target can run it (with its account and who picked it), else none, so the target's own default counts. Proven with the fake CLI in `test/external.system.test.ts` (native → Claude Code → Codex).

## Configuration

`plugins.builtin.handoff.config` (built-in entry `src/builtin.ts`, on by default; it costs one indexed read per `agent.run` without an agent):

| Field                  | Default | What                                                                 |
| ---------------------- | ------- | -------------------------------------------------------------------- |
| `maxBriefBytes`        | 16000   | Byte budget of a brief                                               |
| `modelSummary.enabled` | false   | Add a model-written summary to every summarize brief (spends tokens) |
| `modelSummary.model`   | —       | The summarizer model; without it `to.model` is used                  |

## Provenance

Behavior compared against pi (`/tree`, `/fork`, `/clone`, branch summaries: `~/.references/pi/packages/coding-agent/docs/sessions.md`), t3code (portable handoffs as a budgeted selection, thread relationships and lazy context transfer: `~/.references/t3code/docs/user/portable-handoffs.md`, `docs/orchestration-v2/thread-lineage-and-context-transfer.md`), Claude Code `--fork-session` and Codex `/fork`. Reimplemented against notrecode contracts; no code was copied.

## Tests

`pnpm exec vitest run plugins/handoff`

## Open

1. A brief does not carry attachments or tool outputs, only their names and counts; the target reads the source thread for them.
2. Native fork of an external CLI session (Claude Code `--fork-session`, Codex fork) is not used: a summarize handoff always starts a fresh CLI session from the brief, and `continue` to the same runtime resumes its own session.
3. Merge-back (bringing a branch's result back to its source, t3code's `merge_back`) is not built; `threads.diff` shows what a branch added.
4. `agent.context` and the web model chip do not show the handoff owner yet (they read the thread's `agent-loop.*` settings); `handoff.list` does. The agent loop could read the owner through a small `agent.owner` query if that matters.
