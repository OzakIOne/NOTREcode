OUGABOUGA

**SHOWCASE**

1. **Changes, ranked**
   1. Don't stuff the brief into the pending user message. Send separate labeled synthetic block (system/tool context). Else agent reads own brief as person's words, and person's quoted answer collides with copy of it. Cheapest, biggest error avoided.
   2. Brief needs in-flight state, not just orphan calls: last 2-3 tool results (clipped) plus current task line. Mid-turn switch means results arrived but agent never saw them. That is the actual lost work.
   3. Native carry not free: resumed session under B has no prompt cache. 150k-token transcript = full-price first input. Put transcript size + estimated cost in header, and take brief-only path above a threshold.
   4. Carry profile context too, not just session JSONL: settings, permissions, MCP servers, project trust. Otherwise resume "succeeds" with missing tools and no shell.

2. **Drop / insist**
   - Drop: replaying whole transcript into the prompt. Drop: rolling checkpoint.
   - Insist: deterministic, zero model calls. Insist: compact text-view retrieval tool. Insist: fixed budget cap. Insist: brief always fires on fresh session, no exceptions.

3. **Uncovered failure modes in native carry**
   1. Mid-turn means account A's CLI may still be alive and appending to the JSONL. Copy can catch a half-written last record, or hit a lock. Need: no live writer, copy only to last complete newline, validate parse.
   2. Session id may already exist in B. Copy must not clobber; detect collision, pick new id.
   3. Profile/version drift: project path hash, CLI version, trust prompt. Resume "works" then hangs on consent.
   4. Thinking signatures survive same provider+family only. If B's profile holds a different model family, API rejects, and this surfaces as an error mid-resume not at start — so fallthrough rule "resume fails at start" does not cover it. Test with a cheap turn first.
   5. Copy is undocumented internals: CLI update renames side folder. Feature-detect, verify, fall back.

4. **Score: 7.5/10.** Right shape. Loses points on brief-in-user-message, in-flight results missing, silent carry cost.
