## 1. Products to learn from

- **Claude Code `/compact` (and auto-compact).** It already solves "new context, same task" every day. Its summary prompt is well tested: it asks for the user's intent, key decisions, files touched, errors and fixes, pending tasks, current work and the next step.
- **Amp "Handoff".** It starts a new thread from an old one. It writes a short, goal-focused starter prompt instead of a full summary, and the old thread stays linked so the agent can look things up.
- **Letta (MemGPT).** It keeps small memory blocks always in the prompt and puts everything else in recall storage that the agent searches with tools. This is the same split you already have with your message store.
- **Cline "new_task" / Memory Bank.** The agent writes its own handoff note into a file. This works for any CLI, including ones that can't resume.

## 2. What to copy and what to skip

- **From Claude Code:** copy the section list of the summary and the "continue without asking" instruction. Skip the extra LLM call at switch time. It costs tokens and adds delay at exactly the moment the account is failing.
- **From Amp:** copy the short, goal-first framing and the pointer back to the full history. Skip making the user approve the handoff.
- **From Letta:** copy the split between "always in the prompt" and "search it with tools". Skip the self-editing memory machinery, which is too heavy for this.
- **From Cline:** copy the agent-written state note. Skip relying on the agent to remember to write it.

## 3. The usual recipe

1. **Same CLI with a resumable format:** try a native transplant first. Copy the JSONL into account B's config directory, rewrite paths and the session ID, remove thinking blocks (their signatures may not validate under another account), then resume. If this fails, fall back to step 2.
2. **Otherwise, build a handoff prompt** from your own message store, inside a fixed token budget:
   - a header: "Continued conversation, account switched, reason X";
   - the task brief: the first user message plus any later restatements;
   - the latest state note (see section 4);
   - the last N turns word for word, with long tool results cut to their first and last lines;
   - the new user message.
3. **If the switch happened mid-turn:** include the interrupted tool calls with their results, or mark them "no result". Tell the agent that side effects may already have happened and to check before redoing anything (look at git status and files).
4. **Tool hints:** state the total message count and the `read_range` / `search` IDs for everything older, so the agent knows exactly what it can fetch.
5. **Token cost:** keep the budget fixed and visible, never expand it on its own, and log the token count of each handoff.
6. **If the context grew too large:** use the same pipeline with a smaller verbatim tail.
7. **Testing:** replay recorded sessions, cut them at random points, and check that the agent's next action matches what it originally did.

## 4. An idea you might not think of

**Get the state note for free from tool calls the agent already makes.** Agents keep publishing structured state through their own planning tools (Claude Code's `TodoWrite`, Codex's `update_plan`), and also file edits and git commits. Your orchestrator already logs these. On a switch, take the latest todo or plan list, the files changed since the last commit, and the last commit message. That gives you a precise "what I was doing" block without any summarisation call, at zero extra cost, and it works the same locally or remotely.

To support it, have the orchestrator update a short `HANDOFF.md`-style note at the end of each turn from these signals. Then the handoff prompt is always ready before anything fails.
