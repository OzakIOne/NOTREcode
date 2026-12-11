# How does a CLI agent keep a thread's context when its turn moves to another account?

Owner, 2026-12-11: a quota check on the default Claude login timed out, the next turn was leased to `claude-a`, and the
agent answered "resume; u got interrupted" with no memory of hours of work. The session `61c6f2c4` (15 MB) lived in
`~/.claude/projects/…`; the new turn ran with `CLAUDE_CONFIG_DIR` on `claude-a`'s home, where Claude Code found no such
session, so `turn.ts` started a fresh one and sent only the pending message. The same message also carried two answered
questions as quotes, which the CLI prompt dropped. "Switching to another account shouldn't lose the important context,
and it should be trivial to retrieve info from the previous thread with our tools", for every cause: quota, timeout,
sign-in, a swapped account, maybe compaction.

Artifacts: [artifacts/account-switch-context-2026-12-11/](artifacts/account-switch-context-2026-12-11/)
(`ask-rephrased/` round 1 prompt and verbatim answers, `round-2/` our default and the seats' critiques).

## 1. References

| Product                | What it does on a session it cannot continue natively                                                                                                                                                                                                           | Source                                                                                                                                              |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| t3code                 | Refuses to switch a thread between Claude instances unless they share one config directory. A provider switch or an unresumable restart sends a **portable handoff**: a budgeted selection (16k tokens), original request, recent turns, a pointer to the rest. | `~/.references/t3code/docs/user/providers-claude.md`, `docs/user/portable-handoffs.md`, `apps/server/src/orchestration-v2/ProviderSwitchService.ts` |
| DSH / dshfiles         | The host owns the transcript, so an account switch keeps it; a CLI subprocess whose transcript diverged is replaced by one that receives the transcript so far as text.                                                                                         | `~/dev/dshfiles/plugins/@dshfiles/ai-accounts/README.md`                                                                                            |
| Pi                     | Owns the transcript and replays it to any provider (`transformMessages`), dropping only what the new provider cannot validate (another provider's thinking signatures).                                                                                         | `~/.references/pi/packages/ai/src/api/transform-messages.ts`                                                                                        |
| Amp handoff _(recall)_ | A new thread from an old one: a goal-first starter prompt, the old thread linked and readable.                                                                                                                                                                  | seats Opus, Sol                                                                                                                                     |
| Letta _(recall)_       | Small memory blocks always in the prompt, the rest in recall storage behind search tools.                                                                                                                                                                       | seats Opus, Sol, Flash                                                                                                                              |
| Claude Code `/compact` | A tested summary shape: intent, decisions, files, errors, pending tasks, current work, next step.                                                                                                                                                               | seats Opus, Flash                                                                                                                                   |

maocode already had t3code's builder in `plugins/handoff/src/brief.ts` (for an explicit `threads.handoff`), but a turn that
started a fresh CLI session never used anything like it.

## 2. Outside answers (ask-rephrased)

Round 1 sent the need without our names or code to Claude Opus 5.5, GPT 6.2 Sol and DeepSeek 4.1 Flash. All three: keep
the orchestrator's transcript as the source of truth, give a fresh session a deterministic, budgeted brief (no model
call at switch time), mark tool calls with no result as "outcome unknown, check before redoing", keep the rest one tool
call away. Opus put a native transplant of the session file first. Their unexpected ideas: build the state note from
what the agent already publishes (its todo list, files changed, last commit — Opus) or from the workspace's effects
(git status, last commands — Flash); a "why is this file dirty" lookup from edit receipts (Sol).

Round 2 showed our default (carry, then brief, then a text view). Scores: Opus 7.5, Flash 7.5, Sol 7. Folded in:

1. The brief is a fenced `<conversation-context>` block, never mixed into the person's words (Flash).
2. The interrupted turn first: the agent's latest answers and the calls that never got a result, each with its seq (Sol).
3. The carry copies complete records only, through a rename, never moves the source, and keeps a copy newer than the
   source so carrying back never resumes a stale one (Opus, Flash, Sol).
4. The marker is posted again under the new account, so the session's owner is always known (Opus).

Declined, with the reason:

1. A rolling checkpoint the agent writes every turn: all three seats dropped it themselves (it costs tokens every turn
   and goes stale).
2. Window exhaustion as a switch cause: Claude Code and Codex compact inside their own session; maocode does not move a
   thread to another account for size. A turn that ever does gets the brief, since any fresh session does.
3. Carrying to a profile on a worker (Opus): the copy would cross machines; such a turn gets the brief instead.
4. Grouping accounts that may share transcripts (Opus): every account of an installation is its owner's.

## 3. What maocode does now

1. **Quotes reach the CLI.** A person's message is read with its quotes (`Quotes.prompt`), as the agent loop reads it.
2. **Carry first.** A turn leased to another account asks `agent.external.session.carry`; ai-accounts copies a Claude
   Code session (`<profile>/projects/<project>/<id>.jsonl` and its `<id>/` folder, found by id) into the leased profile,
   and the turn resumes the same session. Live proof, 2026-12-11: a session made on `~/.claude` resumed as `claude-a`
   failed with "No conversation found" before the copy and answered from its history after it.
3. **Brief otherwise.** Any fresh CLI session on a thread the agent already answered in reads, before the pending
   messages: why the session is new, where to read the rest, the plan it last published, the person's latest messages
   with their quotes, its own latest answers, and the calls that never got a result. About 15 KB, no model call.
4. **Reading back is cheap.** `messages.list { view: "text" }` keeps text, quotes and attachments, clips tool input and
   output to a line and leaves other extensions out (a 500-message page of agent work was 1.3 MB in full).

## 4. Council on the diff

Read-only seats on the stack (`stack.diff` and the checkout), 2026-12-11. Round 2 (after the folds below): Claude Opus
8/10, asking that a runtime which never resumes get no brief, that a person's `freshSession` get its own cause line, and
a cursor fallback when no text is shown; DeepSeek Flash 8/10, asking that a session on a worker not be sent to a `mao` command its home cannot answer. All folded in; Flash's claim that a warm session got the brief twice was checked and is wrong (the keeper sends the message lines instead of the prompt, `process.ts` `launch`). GPT Sol could not sit: its Codex account was at
its usage limit until 22:27, so the round has two providers.

| Seat           | Round 1 | Folded in                                                                                                                                 |
| -------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Opus    | 6/10    | session id checked before it names a file; prefix test instead of mtimes; todos and file mode carried; lost-session fallback; linear clip |
| DeepSeek Flash | 7/10    | exclusive cursor given ready; CLI command when the session has no maocode tools; steered messages kept; other authors named               |
| GPT Sol        | failed  | usage limit                                                                                                                               |

Declined: asking before a transcript moves between accounts (Flash): every account here is the owner's, and the owner
asked that a switch never lose context. A shared byte-clip helper across `threads` and `agent-runtimes` (Opus, Flash):
two five-line helpers stay local to their package.
