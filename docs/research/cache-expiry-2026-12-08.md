# What should a long thread do before its prompt cache expires?

Owner question (Discord, 2026-12-08): a thread at ~700k tokens is cheap while turns keep its prompt cache warm, but once
the cache expires the next turn pays the whole prompt uncached. Is it better to compact or hand off just before expiry?
dshfiles does something in the background, taken from opencode. What is the most efficient strategy, measured on real use?

Short answer: it depends on the cache lifetime and on whether the thread comes back. On the owner's 21 days of real
threads, **subagent threads should do nothing**, **root threads on a 5-minute cache should be kept warm with pings for up
to 30 minutes** (−25% of their spend, no quality risk), and on the ~30-minute caches the owner actually runs every policy
saves only 2–5%. Pre-expiry compaction is competitive only once maocode's summary call reuses the cached prefix, which
it does not today. Built: an off-by-default keep-warm ping (`promptCache.warm`).

## 1. What exists

| System                        | What it does before a cache expires                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Source                                                                                                                                      |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| maocode (before this change)  | Frozen per-thread prefix (tools → system), `models.invoke { cache: { key: threadId, ttl? } }`: two Anthropic breakpoints, OpenAI `prompt_cache_key`, DeepSeek automatic. `agent.context` reports the thread's hit rate (`cachedTokens / inputTokens` from `usage.report`) and `cacheBreak` names why a step missed. Compaction (`context.compact`) runs only past `threshold × window` (0.8). **Nothing happens while a thread is idle.** The summarizer sends its own system prompt with the transcript as a user message, so it cannot read the thread's cached prefix.           | `plugins/agent-loop/README.md` (prompt caching, compaction), `src/compaction.ts:12-16,100-103`                                              |
| dshfiles `context-compaction` | **Idle compaction**, off by default (`idleCacheStrategy: compact`): a Host sweep every minute compacts a thread idle for `lifetimeMinutes − leadMinutes` (default 5 − 1) holding ≥ `minTokens` (100k), once per idle stretch, never after expiry. Its README says to turn it on "only after a measurement shows it pays" (b:7csc). `warm` is documented as **not available**: a ping's usage could not be recorded in DSH. `ai-accounts` adds an idle-cache warning in the composer ("next send ≈ $0.45", Compact first / Send anyway).                                             | `~/dev/dshfiles@4333826a9aa` `plugins/@dshfiles/context-compaction/README.md:61-89`, `plugins/@dshfiles/ai-accounts/README.md:462-490`      |
| opencode                      | **Warming plugin** (`warming: true` or `{ interval, duration, prompt }`, per model `cache.warming`): after each request a per-session fiber sends a keep-alive generation at 90% of `cache.ttl` (4 min without one), for 30 minutes after the last request; stops after a ping that wrote more than it read; skips child sessions. **Background compaction** starts a summary near the window ceiling only while the latest response's cache is alive (`age > lifetime − 30 s` → skip) and sends the normal request prefix plus the summary prompt, so the summary reads the cache. | `~/.references/opencode@8fbc3def1` `packages/core/src/plugin/warming.ts`, `packages/core/src/session/compaction.ts:153-171,360-424,475-494` |

### Provider cache lifetimes and prices (normalized: uncached input = 1)

| Provider                                | Lifetime                                                         | Read  | Write                     | Source                                                                                                                                                              |
| --------------------------------------- | ---------------------------------------------------------------- | ----- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Anthropic API                           | 5 min, refreshed free on every read; 1 h optional                | 0.1   | 1.25 (5 min), 2 (1 h)     | [prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching), [pricing](https://platform.claude.com/docs/en/about-claude/pricing)         |
| OpenAI GPT-5.6+                         | 30 min default; 12 h optional                                    | 0.1   | 1.25 (30 min), 2.5 (12 h) | [prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching)                                                                                      |
| OpenAI older models                     | `in_memory` 5–10 min idle (≤ 1 h); `24h` ≈ 30 min, up to 24 h    | 0.1   | none                      | same page, "extended prompt cache retention"                                                                                                                        |
| DeepSeek API (V4.1 Flash)               | disk cache, "cleared … usually within a few hours to a few days" | 0.02  | none (miss = 1)           | [context caching](https://api-docs.deepseek.com/guides/kv_cache/), [pricing](https://api-docs.deepseek.com/quick_start/pricing/): hit $0.003/0.006, miss $0.15/0.30 |
| Claude Code / Codex CLI (subscriptions) | owned by the CLI, not by maocode; measured below                 | quota | quota                     | ⚠ not documented as a price; maocode cannot ping a CLI runtime's cache                                                                                              |

Measured on the owner's own logs (median share of the previous prompt read from cache on the next request, previous
prompt ≥ 20k): Claude CLI (Opus 5.5) and OpenCode Go DeepSeek Flash keep the cache through 25–30 min gaps (1.00, n=177
and n=5) and lose it from 35 min (0.04, n=28; 0.00, n=5); Codex keeps it through 10–20 min (1.00, n=15); Mistral Vibe's
DeepSeek route loses it by 10–20 min. So the **effective lifetime on the owner's routes is ~30 min**, not 5.

## 2. Model

Idle thread, context C tokens, idle time T, lifetime L, read price r, write/miss price w, output price o, and
P = P(the thread comes back | it has been idle this long). Costs are against a perfectly warm return (C·r).

1. **(a) do nothing**: P·C·(w − r) once T > L.
2. **(b) keep warm**: each ping costs C·r (+1 output token). A ping at idle time t pays while
   P(return | idle ≥ t) > r / (w − r): **0.087** on Anthropic/OpenAI (r 0.1, w 1.25), **0.02** on DeepSeek. Break-even
   for a thread that certainly returns: (w − r)/r = 11.5 pings (≈ 52 min of 4.5-min pings on a 5-min cache).
3. **(c) compact at L − lead** to C′ with a summary of S output tokens: costs C·r + S·o now and C′·w on return instead of
   C·w. Pays when P·(C − C′)·w > C·r + S·o. With the measured C′ = 0.14 C and S = 2.7k: P > 0.11 on Anthropic at
   C = 700k, P > 0.04 on DeepSeek. **If the summary call cannot read the cache (maocode today) the first term becomes C·w
   and the condition needs P > 1: it never pays.**
4. **(d) extended lifetime** (Anthropic 1 h, OpenAI 12 h): every write costs w_x − w more (0.75 or 1.25 C over a thread's
   life) to save C·(w − r) per return between L and L_x.

## 3. Measured

Data: every DSH session log of the last 21 days (2 224 sessions: 284 root, 1 940 subagent; 279 381 model requests),
read-only, each log copied before decoding (`evals/cache-expiry/extract.py`). Results:
[analyze](../../evals/cache-expiry/results/analyze-2026-12-08.txt), [simulate](../../evals/cache-expiry/results/simulate-2026-12-08.txt).

1. Idle gaps are rare but huge: 13 000 gaps ≥ 1 min; at ≥ 30 min the median prompt is 492k (root, p90 731k).
2. P(return | idle ≥ 27 min) = **0.42 root, 0.02 subagent**; ≥ 55 min: 0.20 root, 0.00 subagent.
3. Replaying every idle event under each policy (`simulate.py gaps.csv 2700 0.14`), extra cost vs a perfect cache, in %
   of the threads' spend over the window:

| Root threads                        | nothing | warm ≤ 30 min | warm ≤ 60 min | compact at L − lead (C ≥ 300k) | warm ≤ 30 min then compact | extended TTL |
| ----------------------------------- | ------- | ------------- | ------------- | ------------------------------ | -------------------------- | ------------ |
| Anthropic API, 5 min                | 38.6%   | **13.5%**     | 14.4%         | 9.2% (1 670 compactions)       | 11.5% (368 compactions)    | 24.1%        |
| ~30 min (Claude CLI, OpenAI 30 min) | 3.6%    | 1.9%          | 1.7%          | **1.1%** (211 compactions)     | —                          | 36.9%        |
| DeepSeek via OpenCode Go (~30 min)  | 6.8%    | 2.7%          | 2.0%          | **1.8%** (211)                 | —                          | —            |
| DeepSeek direct (hours)             | 0.6%    | 0.6%          | 0.6%          | 0.2% (64)                      | —                          | —            |

Subagent threads: every policy costs more than doing nothing (Anthropic 5 min: warm ≤ 30 min +0.5%, compaction +1.4%;
~30 min: warm +0.5%, compaction +0.4–1.3%).

4. Quality after compaction, `evals/cache-expiry/quality.py` on DeepSeek V4.1 Flash (OpenCode Go, mathias), 5 real root
   threads (48k–177k tokens) cut where they sat idle 53–251 min and the user came back; each answers the user's next
   message with the full transcript and with maocode's summary + the last 2 user turns, judged against what the agent
   really did next ([result](../../evals/cache-expiry/results/quality-2026-12-08T13-58-51Z.json), 20 calls, 1.35M prompt
   tokens, ≈ $0.32):
   1. Judge score (1–5), full / compacted: 4/2, 3/4, 3/4, 3/4, one unparsed (judge hit its token cap). Facts contradicting
      the ground truth: 5 full, 3 compacted. **No measurable quality loss at n = 4**, one clear loss; too small to rule
      out a 1-point drop.
   2. Summary output 2.0–3.4k tokens; C′/C median 0.14 (0.07–0.88).
   3. The summary call sent as "transcript prefix + summarizer instruction" read 99.6–99.9% of its prompt from cache in
      4 of 5 cases (one gateway miss): opencode's prefix-reusing summary works on this route.

## 4. Ranked policy

1. **Child/subagent threads: do nothing.** They come back 2% of the time after 27 min idle.
2. **Root threads on a 5-minute cache (Anthropic API): keep warm** with pings at 90% of the lifetime for up to 30 min.
   −25% of root spend, no quality risk. Warm-then-compact adds ~2 points but costs 368 compactions over 284 threads.
   Skip the 1 h TTL: −14.5% only, warm dominates.
3. **Root threads on ~30-minute caches (Claude CLI, Codex, OpenCode Go):** every option saves 2–5% of spend. Pre-expiry
   compaction at 27 min (C ≥ 300k) is the best (−2.6% / −5.1%) **only after** the summary call reuses the cached prefix
   (opencode's `summarize` shape); warm ≤ 60 min is close (−1.9% / −4.9%) with no quality risk. CLI runtimes own their
   cache: maocode cannot ping it. Never the 12 h TTL (+33%).
4. **DeepSeek direct:** nothing. Its disk cache outlives the gaps.

## 5. What changed

`promptCache.warm` in `@maocode/agent-loop` (adapted from opencode's warming plugin): off by default; `lifetimes`
(model pattern → seconds, default `{ 'anthropic/*': 300 }`, 3600 with `ttl: '1h'`), `duration` (1800 s) and `minTokens`
(50 000). After each answered step of a root thread (`ancestors === 0`) on a matching model, a per-thread fiber resends
that step's exact request with `maxOutputTokens: 1` and purpose `cache-warm` at 0.9 × lifetime, until `duration` after
the last real request; the next step stops it; a ping that wrote more than it read stops it. Usage shows the pings as
their own purpose (`usage.requests` with `purpose: 'cache-warm'`, the Usage page's purpose filter). To try it on the owner's routes:
`lifetimes: { 'anthropic/*': 300, 'opencode-go/*': 1800 }`, `duration: 3600`.

Built since, in the same line: (1) `context.compact`'s summary now sends the thread's own system prompt, tools and cache
key and appends its instruction as the last user turn, so every compaction reads the cached prefix instead of paying its
own input (test: `plugins/agent-loop/test/compaction-cache.test.ts`); (2) `promptCache.preExpiryCompaction` then forces
that compaction for a root thread on a `promptCache.warm.lifetimes` route shortly before the lifetime ends (a tenth of it,
at most three minutes: 27 min on a 30-minute cache; `minTokens` 300 000 by default) and never for a subagent thread. It
is **off by default** (`enabled: true` turns it on), one billed model call per idle stretch, and it replaces warming for
that stretch (test: `plugins/agent-loop/test/pre-expiry-compaction.test.ts`). Unverified: a real provider's cache hit (the
tests use the scripted provider), and the larger quality eval (n ≥ 20 cases, two judges). Still not done: (3) the
dshfiles idle-cache warning in the composer.

## Reproduce

```sh
python3 evals/cache-expiry/extract.py "$(command -v zstd)" "$DSH_SESSIONS" .tmp/gaps.csv 21
python3 evals/cache-expiry/analyze.py .tmp/gaps.csv
python3 evals/cache-expiry/simulate.py .tmp/gaps.csv 2700 0.14
DSH_SESSIONS=… bash evals/cache-expiry/run.sh   # 20 Flash calls, ≈ $0.32
```
