OUGABOUGA

**SHOWCASE**

**A1 — Products to steal from**

1. Claude Code — compaction summary + `CLAUDE.md` + SessionStart hooks. Same “new session, old memory” problem, already half-solved.
2. Aider — own chat history file, budgeted auto-summarize, full log on disk, bounded window in context.
3. Letta/MemGPT — memory blocks with char budgets, archival memory behind search/insert tools, eviction at memory pressure.
4. OpenHands — event stream _is_ the state; agent rebuilt by replay.

**A2 — Copy / skip**

1. CC: copy hook-injected memory file + compaction shape (goal, decisions + why, files, next action). Skip native resume, per-account JSONL.
2. Aider: copy fixed token budget for summary + tail window; never dump the log. Skip repo map, manual triggers.
3. Letta: copy explicit budgets, `search`/`read_range` tools, eviction policy. Skip the server/agent-platform.
4. OpenHands: copy append-only events with stable ids, state derived, replay prefix. Skip container/UI.
5. Skip cross-account cache tricks — caches are per account, not worth code.

**B — Usual way, step by step**

1. Orchestrator log is the source of truth: append before display, monotonic event ids, `tool_call` ids, per-turn answered flag.
2. Keep a handoff brief _always_, not only at switch: task, constraints, decisions + why, files touched, commands + outcomes, open questions, next action, log cursors. Hard ~800-token budget.
3. Inject per CLI via capability probe: memory file > system prompt > first user message > nothing. One adapter per CLI.
4. No-resume CLIs get brief + short tail + tools (`list`, `search`, `read_range` by id, capped).
5. Cost is fixed and counted, reported on every switch. Nothing silent.
6. Dedupe the pending user message by id; reconcile against what the new session actually received.
7. Mid-turn kill: mark turn interrupted, list tool calls with _unknown outcome_, tell agent to verify preconditions before re-running.
8. Kill-test everywhere: no lost user message, no duplicated write.

**C — One idea we would not think of**
Rebuild the brief from effects, not words: git status/diff, untracked files, last commands and exit codes. Deterministic, cheap, no model call, and still true when the transcript lies. Transcript gives intent; workspace gives state. Ship both.

**FEEDBACK NEEDED**
Nothing else — all good.
