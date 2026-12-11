OUGABOUGA

## SHOWCASE

**1. Changes, ranked by impact**

1. **Fence the old run before handing off.** A timeout can leave the agent or its tools running. Stop the old run or revoke its ability to act, and give the replacement sole ownership of the pending turn. A missing result means the action may already have succeeded. Check the system the tool actually touched. VCS status covers only some workspace effects.
2. **Give the interrupted turn first claim on the brief.** Include the latest assistant progress, completed tool outcomes, unresolved calls, and the latest plan with its message ID. Keep the pending user message intact and include it once. Give each excerpt a stable message ID so the agent can fetch the surrounding context. Enforce a token budget for the target model. A byte cap is only a proxy.
3. **Cover window exhaustion explicitly.** An account swap carries the same history into the next window. Use native compaction where supported. If the CLI cannot compact or still cannot fit the next turn, start fresh with the brief.
4. **Make retrieval targeted.** Default to small pages and return message IDs with search hits and clipped results. The agent should be able to jump from a hit to the full result without scanning 500 messages.

**2. What I’d drop and keep**

I don’t have my round-one answer here to verify the delta. I’d drop a mandatory rolling checkpoint and any automatic summarization call. I’d keep the deterministic brief on every fresh session, stable retrieval pointers, and explicit handling of uncertain tool outcomes.

**3. Native carry gaps**

Same provider and model family do not establish that signed blocks will be accepted across accounts. Gate native carry on tested CLI and version combinations. Copy a consistent snapshot, including required side files and indexes, and publish it atomically without overwriting an existing session. Check project identity and whether cross-account transfer is authorized. If resume fails after the replacement might have acted, reconcile its effects before falling back.

**4. Score**

**7/10.** The brief and retrieval give you a practical fallback. Mid-turn ownership, cross-account resume compatibility, and the missing window-exhaustion path are the biggest gaps.
