Answer from knowledge only; do not run commands or edit files. Keep the answer under 450 words.

Product need (a tool that does not exist yet):

A person runs long coding conversations with a CLI coding agent (think Claude Code, Codex CLI) through a local orchestrator. The orchestrator holds several subscription accounts for the same CLI and moves a conversation to another account whenever it must: the current account hit its quota, did not answer in time, lost its sign-in, the person picked another account, or the conversation grew too large for the model's window. Each account is a separate config directory, and the CLI keeps its native session transcript (a JSONL file with every message, tool call and result) inside that directory, so a session started under account A cannot be resumed by the CLI running as account B.

The orchestrator also stores its own copy of the conversation: every user message, every agent message, tool calls and results, as an ordered list, readable by the agent through tools (list messages, search, read a range).

What goes wrong today: after a switch, the agent starts a blank native session and receives only the newest unanswered user message. It forgets the task, decisions, open questions and work in progress; the person says "resume" and the agent has no idea what it was doing. The person must not lose important context on a switch, and the agent should find anything older trivially with its tools.

Constraints: works locally and when the CLI runs on another machine; several CLIs (some cannot resume at all); no surprise token cost; the person should not have to do anything; switches can happen mid-turn (the turn was interrupted); prompt caches are per account anyway.

Questions:

1. Which 2-4 products solve this, or something close enough to adapt, with the best behavior? Why those?
2. What exactly to copy from each, and what to skip.
3. The usual way to make this good, step by step.
4. One idea we would not think of.
