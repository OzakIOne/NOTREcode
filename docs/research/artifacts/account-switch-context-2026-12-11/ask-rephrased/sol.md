OUGABOUGA

## SHOWCASE

1. **Products worth copying**

   1. ⚠ **Amp** is closest to the handoff experience. Copy its task-focused handoff prompt and links the next agent can follow with `read_thread`. Skip the manual trigger.
   2. ⚠ **Pi coding agent** preserves a conversation across model and provider changes. Copy its compaction format of a summary followed by verbatim recent messages. Skip native session files as the interchange format.
   3. ⚠ **Letta** keeps working memory in context and makes older messages searchable. Copy bounded working memory backed by transcript references. Skip background memory agents.
   4. ⚠ **LangGraph** persists checkpoints and task results for interrupted runs. Copy durable tool receipts and explicit restart points. Skip translating CLI workflows into graphs.

2. **Build order**

   1. Give each conversation an account-independent ID. Journal messages, tool starts, results, and turn attempts as they happen. Give local and remote CLIs access to the same workspace state and thread-scoped tools for listing, searching, and reading exact event ranges.
   2. Keep a rolling checkpoint with the goal, exact constraints, decisions and reasons, work in progress, verified checks, open questions, and next action. Cite event IDs and record the last covered event. Update it within the normal turn budget so handoff works even when the departing account cannot answer.
   3. On interruption, reject late results from the old attempt and stop its writers before sharing the checkout. Check durable receipts and actual state for unfinished calls. Treat missing results as unknown. Retry a side effect only when it is safe to repeat.
   4. Start the new CLI with the checkpoint, relevant events since it, a short verbatim tail, and the original pending user message in its user role. Keep the same turn ID. Cap the handoff and history reads, reserve room for output, and enforce a total budget across retries. Use the same path for window exhaustion.
   5. Test a remote switch, a small context window, and a crash after a tool changes state but before its result arrives. Check the next action, side-effect count, and token spend.

3. **One idea**. Give each touched file a **“why is this dirty?”** lookup. Attach the task, recorded decision, and check IDs to edit receipts. The replacement agent can start from the diff it sees and retrieve the rationale without guessing what words the previous agent used.
