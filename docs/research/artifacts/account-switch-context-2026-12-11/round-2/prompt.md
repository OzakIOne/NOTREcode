Product need (a tool that does not exist yet):

A person runs long coding conversations with a CLI coding agent (think Claude Code, Codex CLI) through a local orchestrator. The orchestrator holds several subscription accounts for the same CLI and moves a conversation to another account whenever it must: the current account hit its quota, did not answer in time, lost its sign-in, the person picked another account, or the conversation grew too large for the model's window. Each account is a separate config directory, and the CLI keeps its native session transcript (a JSONL file with every message, tool call and result) inside that directory, so a session started under account A cannot be resumed by the CLI running as account B.

The orchestrator also stores its own copy of the conversation: every user message, every agent message, tool calls and results, as an ordered list, readable by the agent through tools (list messages, search, read a range).

What goes wrong today: after a switch, the agent starts a blank native session and receives only the newest unanswered user message. It forgets the task, decisions, open questions and work in progress; the person says "resume" and the agent has no idea what it was doing. The person must not lose important context on a switch, and the agent should find anything older trivially with its tools.

Constraints: works locally and when the CLI runs on another machine; several CLIs (some cannot resume at all); no surprise token cost; the person should not have to do anything; switches can happen mid-turn (the turn was interrupted); prompt caches are per account anyway.

Round 2. Answer from knowledge only; do not run commands or edit files. Under 400 words.

Our default, after round 1 (yours and two other seats'):

1. Native carry first. When the stored CLI session belongs to another account of the same CLI, and both profiles are on the same machine, copy the session JSONL (and its per-session side folder: subagent transcripts, spilled tool results) from account A's config dir into account B's, under the same project path, then resume the same session id. Full fidelity, no model call. If the copy is impossible (remote host, file missing, CLI cannot resume) or the resume fails at start, fall through to 2. Thinking-block signatures are kept: same provider, same model family.
2. Continuation brief, for every fresh native session on a conversation the agent already worked in (whatever the cause: quota, timeout, sign-in, a manual account swap, an explicit "fresh session", a lost session file, another host). Deterministic, no model call, fixed budget (~16 KB), prepended to the pending user message:
   a. header: conversation id, "continued in a new session: <cause>", total messages, how to read more (tool names + a cursor);
   b. the agent's latest todo/plan list (it already publishes one through its planning tool);
   c. the last few person messages verbatim, including the answers they quoted;
   d. the agent's last few final answers (text only, tool noise dropped, long ones clipped);
   e. tool calls that never got a result: "outcome unknown, check the workspace (VCS status) before redoing".
   No rolling checkpoint written by the agent each turn: nothing to keep fresh, and it costs tokens every turn.
3. Compact retrieval: the message-list tool gains a text view (text, tool names, results clipped to a line), so reading 500 messages costs ~50 KB instead of ~1.3 MB; the brief points at it.
4. Window exhaustion: out of scope; the CLI compacts inside its own session.

Questions:

1. What would you change in this default, ranked by impact?
2. What in your own round-1 answer do you now drop, and what do you still insist on?
3. Any failure mode in 1 (native carry) we have not covered?
4. Score the default /10.
