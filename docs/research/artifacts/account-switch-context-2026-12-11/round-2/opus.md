**Note:** my round-1 text isn't in this context, so I answer Q2 against the default as written, not from memory of what I said.

**1. Changes, ranked by impact**

1. **Repair the carried transcript after a mid-turn switch.** If the copied JSONL ends with a tool call that has no result, or with a half-written last line, the resume can fail or the API can reject the request. Before resuming:
   - drop any malformed trailing line;
   - add a fake tool result saying "interrupted by account switch, outcome unknown";
   - send section 2e (the unanswered tool calls) with the pending message on the carry path too, not only on the fresh-session path.
2. **Pick the path by cause.** If the switch happened because the conversation outgrew the model's window, carrying it just fills B's window right away. That cause should go straight to a fresh session plus brief.
3. **Make the copy safe.**
   - Kill A's CLI process and wait for it to exit (this matters most for timeouts).
   - Copy to a temp file, then rename.
   - Never move the file; A's copy is the rollback.
   - Record which account wrote the session last, so switching back to A copies B's newer file and doesn't resume A's stale one.
4. **Add workspace facts the orchestrator can compute.** Put cwd, branch, a short VCS status, and the file paths from the latest edit/write tool calls in the brief, rather than asking the agent to go check.
5. **Carry to remote hosts too.** The orchestrator already talks to the remote machine, so it can push the file there (scp/rsync). Remote then gets full fidelity instead of only the brief.

**2. What I'd insist on / drop**

- **Insist on:** the brief is deterministic and has a fixed budget; tool calls without results are reported as "unknown, check before redoing"; there's a compact text view for reading history.
- **Drop:** any agent-written checkpoint every turn. I agree with removing it.

**3. Carry failure modes not covered**

- **Path aliasing:** on macOS, `/tmp` and `/private/tmp` are the same folder but may map to different project directories. Compare real paths, not the strings as typed.
- **Indexes outside the session folder:** some CLIs find sessions through date folders or a local database (Codex, for one). Copying the JSONL alone may not make the session resumable; confirm it resumes before trusting it.
- **Different model on B:** if B's plan can't use the same model, thinking-block signatures may be rejected. Strip thinking blocks when the model changes.
- **Hard-coded paths to A:** the transcript may point at spilled tool results by absolute paths inside A's config dir. Rewrite those paths, or accept that they read across accounts.
- **Per-account settings differ:** hooks, MCP servers and permissions can differ between profiles, so the resumed session may lack tools it used before.
- **Policy:** copying a transcript between a work account and a personal account may break org data rules. Allow carry only between accounts the person has grouped together.
- **Fall-through:** if the resume fails after the copy, delete the copied file so later runs don't find a half-working session.

**4. Score:** 7.5/10. The design is right. The two points that decide whether it holds in practice are repairing interrupted turns and tracking which account owns the session.
