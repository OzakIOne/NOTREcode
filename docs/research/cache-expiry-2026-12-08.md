# What should a long thread do before its prompt cache expires?

Owner question (Discord, 2026-12-08): a thread at ~700k tokens is cheap while turns keep its prompt cache warm, but once
the cache expires the next turn pays the whole prompt uncached. Is it better to compact or hand off just before expiry?
dshfiles does something in the background, taken from opencode. What is the most efficient strategy, measured on real use?

Short answer, after measuring it twice: **keep the cache warm while the thread is likely to come back (on the two routes
where a measured ping pays), and otherwise do nothing; compact at a fixed fraction of the window inside a hot turn, as
maocode already does; never compact an idle thread on a 5-minute cache, never compact a subagent thread, and hand off
only when the work is done.** Compaction before expiry looked best in the first pass because it assumed the post-compaction
prompt was 0.14 C; with n = 22 measured it is 0.32 C, and warming wins every route we can measure. On the owner's 21 days
of threads (2 224 sessions, 279 381 model requests): −25 points of root spend on a 5-minute cache (38.8% → 13.5% extra
spend vs a perfect cache) and −4.1 points on OpenCode Go's ~30-minute cache (6.8% → 2.7%). Quality at n = 22 with two
judges does not drop (the summary arm scored above the full transcript on both judges).

## Recommended strategy

`C` = the last prompt, `L` = the provider cache lifetime, `P` = P(thread comes back | it has been idle this long), `r`/`w`
= cache-read / cache-miss price of an input token. All numbers are measured; formulas in §2, measurements in §3.

| #   | Route (measured lifetime)         | Thread   | Idle gap                         | Action                                                                                           | Why (measured)                                                                                                                                                                 |
| --- | --------------------------------- | -------- | -------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | any, thread still hot             | any      | steps minutes apart, < 0.9 L     | **nothing**: the fixed-fraction compaction at `0.8 × window` is what fires                       | a step re-reads the prefix at 0.1× (Anthropic/OpenAI) or 0.02× (DeepSeek); an idle policy would only add calls                                                                 |
| 2   | Anthropic API, `L` = 5 min        | root     | 4.5–30 min                       | **keep-warm pings** (on by default for `anthropic/*`)                                            | 38.8% → 13.5% extra spend; a ping is 0.1 C and a miss is 1.25 C, and P is 0.87 at 4.5 min and 0.42 at 27                                                                       |
| 3   | Anthropic API, `L` = 5 min        | root     | > 30 min                         | **nothing** (warming stops); prune first if the prompt must shrink, hand off if the work is done | P(return \| ≥ 55 min) = 0.20; after expiry a summary itself pays a full `C·w`                                                                                                  |
| 4   | Anthropic API, `L` = 5 min        | subagent | any                              | **nothing**                                                                                      | P(return \| ≥ 27 min) = 0.02 and warm costs +0.5%; compaction on paper saves 1.2% of spend for 2 371 billed summaries over 1 940 threads, which is why children stay out of it |
| 5   | OpenCode Go / OpenAI 30 min       | root     | < 27 min                         | nothing (one ping at 27 min if warming is on)                                                    | the cache is still alive: measured hit share 1.00 through 25–30 min                                                                                                            |
| 6   | OpenCode Go / OpenAI 30 min       | root     | 27–57 min                        | **one warm ping at 27 min** (on by default for `opencode-go/*`)                                  | 6.8% → 2.7% (gateway) and 3.6% → 1.9% (Anthropic-shaped 30 min); a 1 h warming window would reach 1.7–1.9% for ~+0.8 point                                                     |
| 7   | OpenCode Go / OpenAI 30 min       | root     | > 57 min                         | nothing, or hand off if the work is done                                                         | P(return \| ≥ 55 min) = 0.20 and the cache is gone                                                                                                                             |
| 8   | OpenCode Go / OpenAI 30 min       | subagent | any                              | nothing                                                                                          | 0.02: warm costs +0.5% and compaction +0.4–1.3% on the 30-minute profile, so children stay out of both                                                                         |
| 9   | Claude Code / Codex CLI           | any      | any                              | **nothing from maocode**: the CLI owns its cache                                                 | §3.3 measured on the wire: 96.9% read at 4.5 min idle, 99.3% at 6.0 min, no miss; logs keep it 25–30 min; cannot be pinged                                                     |
| 10  | DeepSeek direct (disk, hours)     | any      | any                              | **nothing**                                                                                      | its disk cache outlives the gaps: 1.00 hit share through 30 min, 0.6% extra spend total                                                                                        |
| 11  | any, work done or next owner      | any      | any                              | **hand off with `threads.handoff --mode summarize`**                                             | 16 KB deterministic brief, no cache to save, one model call only with `modelSummary` (off)                                                                                     |
| 12  | any, resuming after `L`           | root     | cache already gone, prompt large | **prune old tool outputs first, then send**                                                      | zero model calls, 15% of the prompt dropped at the median (up to 49%), −0.2 quality points (not significant at n = 22)                                                         |
| 13  | any, hot turn crossing the window | any      | steps apart                      | **compact at the fixed fraction** (`threshold`, on by default, 0.8)                              | one cached summary read (84k eq Anthropic, 25k eq DeepSeek) pays after 1.8 (Anthropic) or 0.05 (DeepSeek) later steps, and it is what keeps the turn fitting                   |

Defaults that follow (2026-12-08, measured): `promptCache.warm` is **on by default on the two routes where a ping pays**
(`lifetimes` default `{ 'anthropic/*': 300, 'opencode-go/*': 1800 }`; `enabled: false` turns it off, a custom table replaces
the defaults), off everywhere else. Pre-expiry compaction stays **off**: on a 5-minute cache its lead is 30 s (a tenth of
the lifetime), so it compacts at 4.5 min and gets 16.9% against warming's 13.5%; on a 30-minute cache it is 1.8% against
1.7% for warming, for a billed call per idle stretch. The fixed-fraction compaction, the two Anthropic breakpoints and
pruning-inside-compaction stay as they are. The one measured improvement left, +1.2 points on a 5-minute cache (12.3% by
warming ≤ 30 min and then compacting), needs the compactor to run _after_ the last ping instead of replacing it — open in
§5.

## 1. What exists

| System                        | What it does before/after an idle cache expires                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Source                                                                          |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| maocode, before this note     | Frozen per-thread prefix (tools → system), `models.invoke { cache: { key: threadId, ttl? } }`: two Anthropic breakpoints, OpenAI `prompt_cache_key`, DeepSeek automatic. `agent.context` reports the hit rate. Compaction runs only past `threshold × window` (0.8). **Nothing while idle.** The summarizer sent its own system prompt, so it could not read the thread's cached prefix.                                                                                                                                                                                                                                 | `plugins/agent-loop/README.md`, `src/compaction.ts`                             |
| maocode now                   | Keep-warm (`promptCache.warm`, on by default on `anthropic/*` and `opencode-go/*`): after each answered step of a root thread, resends the exact request with `maxOutputTokens: 1` at 0.9 L for up to 30 min; stops on a new step or on a ping that wrote more than it read. Pre-expiry compaction (`promptCache.preExpiryCompaction`, off): one `context.compact` at 0.9 L for a root thread ≥ 300k tokens. `context.compact` sends the thread's own system prompt, tools and cache key, so a summary reads the cached prefix. Measured: the summary read 99.7–99.9% of its prompt from cache, and so did 3 of 4 pings. | `cache-warm.ts`, `pre-expiry-compaction.ts`, `compaction.ts`                    |
| dshfiles `context-compaction` | **Idle compaction only** (`idleCacheStrategy: compact`, off): a Host sweep every minute compacts a thread idle for `lifetimeMinutes − leadMinutes` (default 5 − 1), ≥ `minTokens` (100k), once per idle stretch, never after expiry. Background summaries start at `startRatio` 0.85 of the threshold, off by default. Warm is documented as **not available** (a plugin ping's usage cannot be recorded).                                                                                                                                                                                                               | `~/dev/dshfiles@4333826a9aa` `plugins/@dshfiles/context-compaction/README.md`   |
| dshfiles `ai-accounts`        | Off-by-default composer warning when a thread sat idle past its route's lifetime: "cache expired · next send ≈$0.45", with **Compact first / New thread with a reference / Send anyway**. Not built in maocode (see §5).                                                                                                                                                                                                                                                                                                                                                                                                 | `plugins/@dshfiles/ai-accounts/README.md:462-490`                               |
| opencode                      | **Warming plugin** (`warming` or per-model `cache.warming`): after each request a per-session fiber sends a keep-alive generation at 90% of `cache.ttl` (4 min fallback), for 30 min; stops when a ping writes more than it reads; skips child sessions. **Background compaction** starts a summary near the window ceiling only while the latest response's cache is alive, and sends the normal request prefix plus the summary prompt, so the summary reads the cache. Transcript levels clip and then drop tool outputs inside the summary request.                                                                  | `~/.references/opencode@8fbc3def1` `plugin/warming.ts`, `session/compaction.ts` |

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

## 2. What each strategy costs (formulas, with the measured numbers)

Idle thread, context `C` tokens, idle time `T`, lifetime `L`, read price `r`, write/miss price `w`, output price `o`,
`S` = summary output tokens, `C′` = the prompt after a compaction, `P` = P(the thread comes back | idle this long).
Costs are extra spend against a perfectly warm return, in uncached-input-token equivalents; `C = 700k`, `S = 2.7k`,
`C′ = 0.32 C = 224k` are the measured medians (n = 22, §3.3).

1. **Do nothing**: `P · (w − r) · C`. At P = 0.42 (root at ≥ 27 min): **338k eq** (Anthropic 5 min), **288k eq** (DeepSeek).
2. **Keep warm**: `n · C · r + P′ · (w − r) · C`, `n = ⌊T / 0.9L⌋` pings. One ping costs `C·r` (70k eq Anthropic, 14k eq
   DeepSeek). A ping pays while `n < P · (w − r) / r`: **4.8 pings (≈ 22 min) at P = 0.42** on a 5-minute cache, **20.6
   pings** on DeepSeek's 0.02 read. So warming has a deadline on Anthropic and none that matters on DeepSeek; stop at 30
   min on a 5-minute cache and a 1 h window would still pay on a 30-minute one.
3. **Compact at `L − lead`**: `C · r + S · o + P · (C′ − C) · w`. With the measured `C′ = 0.32 C`: **364k eq** (Anthropic,
   break-even `P > (C·r + S·o) / ((C − C′)·w) = 0.14`) and **249k eq** (DeepSeek, break-even 0.05) for a returned event,
   against 338k / 288k doing nothing. The catch is the lead: it is a tenth of the lifetime (at most 3 min), so on a
   5-minute cache it compacts at **4.5 minutes**, on almost every idle event (1 688 compactions over 284 threads), and
   after expiry the summary itself is a full `C·w` read.
4. **Compact at a fixed fraction** (0.8 × window, on by default, evaluates every step): `C · r + S · o` now, then every
   later step sends `C′` instead of `C`. A hot step saves `(C − C′)·r`, so it pays after **1.8 later steps** on Anthropic
   (84k / 47.6k) and **0.05 steps** on DeepSeek (25k / 476k). It is also what keeps a turn under the window; nothing else
   replaces it.
5. **Prune old tool outputs first** (`f` = share of the prompt in prunable results): saves `f · C · w` on the next send and
   costs **zero model calls** — but it rewrites the middle of the prompt, so it is only free when the cache is already gone.
   Measured `f` = 15% at the median (0–49%), and quality −0.2 points (not significant at n = 22).
6. **Cache breakpoints**: put them at the end of the stable prefix (tools + system) **and at the last message**; a third
   adds nothing because the prompt is one contiguous prefix. Per step, one breakpoint costs `S·r + H` (H = history), two
   cost `S·r + H·r + Δ·w` (Δ = new tokens). At C = 700k, S = 10k, Δ = 10k on Anthropic: **691k eq vs 82.5k eq per step,
   8.4× cheaper**, saving 608k eq every step. History must come after the prefix, never before (maocode's frozen
   tools → system order); a byte that moves anywhere in the prefix costs a full write.
7. **Rolling / incremental summary** (summary of summary; opencode's prepared summary, dshfiles' chunked extractions): the
   input becomes `S_prev + Δ` instead of `C`: `(S_prev + Δ)·1 + S_new·o` vs the from-scratch `C·r + S·o`. At C = 700k,
   Anthropic: **~15k eq vs 84k eq** per compaction — but the saving is only the input term, and every cycle loses detail.
   From-scratch reads the cache at 0.02–0.1× anyway, so on DeepSeek the difference is ~2×; opencode keeps both
   (precomputed near the ceiling, swapped in when the span is unchanged), dshfiles re-summarizes chunks from scratch.
8. **Hand off to a fresh thread with a summary** (`threads.handoff --mode summarize`): summary output `S·o` + the brief as
   input (16 KB ≈ 4k tokens at 1×) + the new thread's prefix write (`≈ 10k · w`): **~31k eq** (Anthropic) / **~25k eq**
   (DeepSeek), one model call only with `modelSummary`. It is the cheapest way to start a _different_ model or route (a
   new prefix would be cold anyway) but abandons the source cache and every detail the 16 KB brief omits; a compaction
   keeps the thread, the cache key and the lineage at a comparable cost.

### Which wins, per case

| Case                                                         | Winner                                            | Runner-up                                                           |
| ------------------------------------------------------------ | ------------------------------------------------- | ------------------------------------------------------------------- |
| Hot thread, steps minutes apart, crossing 0.8 W              | fixed-fraction compaction (13)                    | nothing: the turn would not fit                                     |
| Root, 5-min cache, back within 30 min                        | warm (2), 13.5% vs 38.8%                          | nothing                                                             |
| Root, 5-min cache, back after 30 min                         | nothing                                           | prune first (12) if the prompt must shrink                          |
| Root, 30-min cache, back within 27 min                       | nothing                                           | warm: the cache is already alive                                    |
| Root, 30-min cache, back in 27–57 min                        | one warm ping (6), 1.7–2.7%                       | pre-expiry compaction, 1.8–3.1% for a billed call                   |
| Root, any route, back after 57 min                           | prune first, then send (12)                       | nothing, or hand off if the work is done                            |
| Root, DeepSeek direct                                        | nothing (0.6%)                                    | compaction (0.2 points, 64 calls)                                   |
| Subagent, any route                                          | nothing                                           | warm (+0.5%) or compaction at 4.5 min (−1.2% on paper, 2 371 calls) |
| Work done / next owner / another model                       | hand off (11)                                     | compaction (same cost, keeps the thread)                            |
| Long thread needs a smaller prompt _now_, cache already gone | prune first (12)                                  | compaction (a full `C·w` summary read)                              |
| 5-min route and you can run both                             | warm ≤ 30 min then compact (12.3% vs 13.5%, +1.2) | needs a compactor that runs after the last ping (§5)                |

## 3. Measured

Data: every DSH session log of the last 21 days (2 224 sessions: 284 root, 1 940 subagent; 279 381 model requests),
read-only, each log copied before decoding (`evals/cache-expiry/extract.py`). Results:
[analyze](../../evals/cache-expiry/results/analyze-2026-12-08.txt), [simulate](../../evals/cache-expiry/results/simulate-2026-12-08-keep32.txt).

1. Idle gaps are rare but huge: 4 956 root gaps ≥ 1 min; at ≥ 30 min the median prompt is 492k (p90 731k).
2. P(return | idle ≥ t): **0.87 at 4.5 min, 0.42 at 27 min, 0.20 at 55 min** for root threads; **0.34 / 0.02 / 0.00** for
   subagents. Warm's break-even is 0.087 (Anthropic) or 0.02 (DeepSeek); compaction's is 0.14 / 0.05.
3. Replaying every idle event under each policy with the measured `C′/C = 0.32` (`simulate.py gaps.csv 2700 0.32`), extra
   cost vs a perfect cache, in % of the threads' spend over the window:

| Root threads                        | nothing | warm ≤ 30 min | warm ≤ 60 min | compact at L − lead (C ≥ 300k) | warm ≤ 30 then compact  | extended TTL |
| ----------------------------------- | ------- | ------------- | ------------- | ------------------------------ | ----------------------- | ------------ |
| Anthropic API, 5 min                | 38.8%   | **13.5%**     | 14.4%         | 16.9% (1 688 compactions)      | 12.3% (368 compactions) | 24.1%        |
| ~30 min (Claude CLI, OpenAI 30 min) | 3.6%    | 1.9%          | **1.7%**      | 1.8% (211 compactions)         | —                       | 37.0%        |
| DeepSeek via OpenCode Go (~30 min)  | 6.8%    | 2.7%          | 1.9%          | 3.1% (211)                     | —                       | —            |
| DeepSeek direct (hours)             | 0.6%    | 0.6%          | 0.6%          | 0.3% (64)                      | —                       | —            |

Subagent threads: warm costs more (+0.5% on either lifetime, +4.7% with a 60-minute window); compaction at the 4.5-minute lead now shows −1.2% on paper, which is 2 371 billed summaries over 1 940 threads — a model call per child for a point of spend, and worse than warming on quality risk, so children stay out of both. The first version of this note used `C′/C = 0.14` from a 5-case run and put pre-expiry compaction first; 22 cases measured 0.32, which is why warming wins now.

### 3.1 Live provider cache hits (OpenCode Go, DeepSeek V4.1 Flash, `opencode-go_mathias`)

`evals/cache-expiry/live-cache.py`: real transcripts from four root threads, sent to the real gateway in the request shape
`models.invoke` builds (a byte-stable system prompt, then the transcript, then one instruction turn), 14 calls,
≈ $0.08. `hit` = the provider's own `cached_tokens / prompt_tokens`.

| call                                            | prompt   | cached         | hit        | cost             |
| ----------------------------------------------- | -------- | -------------- | ---------- | ---------------- |
| thread prefix, first call (a write)             | 68 010   | 0              | 0.0%       | $0.01032         |
| **summary, thread prefix reused + instruction** | 68 024   | 67 840         | **99.7%**  | $0.00095         |
| summarizer's own prompt (maocode before)        | 65 186   | 0              | 0.0%       | $0.01050         |
| prefix with one changed character in the system | 68 011   | 0              | 0.0%       | $0.01020         |
| warm ping after 2 min (loaded run)              | 68 010   | 0              | **0.0%**   | $0.01020         |
| warm ping after 2 min, cases 2–4                | 84k–128k | 83 968–127 488 | 99.7–99.9% | $0.00029–0.00044 |
| summary, cases 2–4                              | 84k–128k | 83 968–127 488 | 99.7–99.9% | $0.00101–0.00113 |

The falsifying controls hold: a different summarizer system prompt and a one-byte change at the start of the prefix both
read 0% from cache and cost the full prompt. The prefix-reusing summary therefore reads the cache the thread's last step
wrote (4 of 4 here, 8 of 9 across both runs), and a warm ping costs ≈0.02× the miss it prevents. One ping of four missed
at two minutes while a heavy concurrent eval hammered the same account — which is exactly why the warmer stops after a
ping that writes more than it reads, and why the default duration is short. A 25-minute ping is in
[the late run](../../evals/cache-expiry/results/live-cache-late-2026-12-08.json): a clean write at t0, 25 minutes of
idle, then the identical 1-token request read **99.7%** of its 127 867-token prompt from cache and cost $0.00044 against
the $0.0193 miss — the same ~30-minute lifetime the session logs show, measured on the wire at that age.

### 3.2 Quality after a compaction and after pruning, n = 22, two judges

`evals/cache-expiry/quality2.py` on 22 real root threads (40k–190k prompts, one idle event per session, any provider, cut
where the user came back after 25–485 min, median 51 min) on DeepSeek V4.1 Flash, **$0.72** for the whole run. Each case
answers the user's next message with the full transcript, with the summary + the last 2 user turns, and with old tool
results pruned (4 096 head + 1 024 tail characters); two judges (Flash and `claude-haiku-5-5`, different model families)
grade each next move 1–5 against what the agent really did next, with candidate labels rotated against position bias.

| judge               | arm       |     mean |   n | wrong facts |
| ------------------- | --------- | -------: | --: | ----------: |
| deepseek-v4.1-flash | full      |     2.50 |  20 |          21 |
| deepseek-v4.1-flash | compacted | **2.75** |  20 |          22 |
| deepseek-v4.1-flash | pruned    |     2.30 |  20 |          19 |
| claude-haiku-5-5    | full      |     2.48 |  21 |           2 |
| claude-haiku-5-5    | compacted | **2.62** |  21 |           6 |
| claude-haiku-5-5    | pruned    |     2.24 |  21 |           4 |

| comparison        | judge               | wins | ties | losses | mean delta |
| ----------------- | ------------------- | ---: | ---: | -----: | ---------: |
| compacted vs full | deepseek-v4.1-flash |    8 |    6 |      6 |      +0.25 |
| compacted vs full | claude-haiku-5-5    |    7 |   10 |      4 |      +0.14 |
| pruned vs full    | deepseek-v4.1-flash |    7 |    8 |      5 |      −0.20 |
| pruned vs full    | claude-haiku-5-5    |    3 |   12 |      6 |      −0.24 |

Both judges put the summary arm above the full transcript, with about half the cases tied: **no measurable quality loss
from compaction**, and pruning old tool outputs is the slightly lossy option. Measured on the same cases: the summary call
read **99.8% of its prompt from cache at the median** (n = 22), `C′/C` is **0.32 at the median (0.02–0.88)**, pruning drops
**15% of the prompt at the median (0–49%)**, and the gap median is 51 min. One of 44 judge replies was unparseable (the
Flash judge hit its token cap on one case) and is excluded, so n = 21 scored for Flash and 21 for haiku.

Limits: the "full" arm is the rendered transcript without the thread's real system prompt and tools, so its prompt is
smaller than the live one (the comparison is between arms, not absolute cost); the summary model is Flash for every
thread, including the Opus and GPT threads; the judges are both cheap models and share the benchmark's blind spots; and 22
cases cannot rule out a 0.2-point quality difference.

### 3.3 The 5-minute lifetime on the wire, through the Claude CLI

The 5-minute Anthropic lifetime is documented, not measured here: no Anthropic API account exists on this machine, and the
subscription's cache belongs to the CLI. So it was measured where the owner's 5-minute belief applies in practice, on the
CLI route: a scratch `NOTRECODE_HOME`, Claude R (`claude_work_9388…`) imported from DSH onto its own CLI profile (no token
read or copied), agent `claude-code`, model `claude-haiku-4-5`, four paid turns through `claude -p --resume`, and
`usage.requests` as the record (the CLI's `cache_read_input_tokens` is stored as `cachedTokens`). A CLI result's usage is
its process's running total (a resumed process re-reports the prompt it resumed with), so each turn's own prompt and
cache read are the differences between consecutive rows.

| turn                      | idle before (turn end → turn start) | prompt tokens of this turn | cache read |     cached share |    cost |
| ------------------------- | ----------------------------------- | -------------------------: | ---------: | ---------------: | ------: |
| A1 first turn             | —                                   |                     40 389 |          0 | 0.0% (the write) | $0.0869 |
| A2 resume, same thread    | 4.5 min (271 s)                     |                     41 660 |     40 379 |        **96.9%** | $0.0111 |
| B1 first turn, new thread | 5.2 min after A2's read             |                     40 389 |     40 379 |           99.97% | $0.0052 |
| B2 resume, same thread    | 6.0 min (360 s)                     |                     40 670 |     40 379 |        **99.3%** | $0.0048 |

The two cases the owner asked for are rows A1→A2 (4.5 min) and B1→B2 (6.0 min); four calls in total, ≈$0.11 of quota.
Request to request the cache saw 4.9 and 6.2 min (a turn itself takes 9–21 s), both past the 5-minute model's deadline.

What it says:

1. **No miss at 6 minutes.** The cache a turn writes is still read 6.0 minutes later (99.3%), so the API's 5-minute
   lifetime does not describe the CLI route: the provider keeps this prefix longer (the session logs' 25–30 min fits; a
   wire point past 6 min is not measured). A fresh thread whose first message was the same also read the entry A1 had
   written (40 379 of its 40 389 tokens), so the cache is per account and prefix, not per session.
2. **The cached share is the whole prompt, not only its static head**: 40 379 of 41 660 tokens at 4.5 min covers the
   previous turn's prompt as well (the missing ten tokens are cache granularity, not a rebuild).
3. **Warming cannot apply, and has nothing to save.** With `promptCache.warm` configured on for `claude-code/*` (lifetime
   300 s, `minTokens: 1`), 287 s after the turn `usage.requests` still held two rows and no `cache-warm` purpose: a ping
   resends a stored `ModelRequest` through `models.invoke` (`cache-warm.ts`), and an `agent.external.claude-code` turn
   never makes one — `turn.ts` arms the warmer only on a native model step, while `agent-runtimes` spawns the CLI itself.
   The CLI exposes cache reads in its usage and no cache-control surface; the only way to touch that cache is another
   `claude -p --resume` turn.
4. **Defaults stay as they are.** `promptCache.warm.lifetimes` names `anthropic/*` (300) and `opencode-go/*` (1800), so a
   CLI route is off by default — now measured rather than assumed, and the reason is stronger than "the ping does not
   pay": there is nothing for maocode to ping.

Limits: one account, one model (Haiku), one machine; the thread is small (the CLI's 40.4k system prompt is most of the
prompt), so a long thread's tail is only represented by the previous turn's prompt; the CLI's own
`cache_creation_input_tokens` is folded into `inputTokens` by the runtime's parser, so the write side shows as an uncached
first turn rather than as a separate write count.

## 4. What opencode, dshfiles and the CLI runtimes do, and what to take

1. **opencode**: warming at 90% of TTL for 30 min (the same shape as maocode's `cache-warm.ts`, including the stop rule
   when a ping wrote more than it read), a background summary near the ceiling that reuses the live prefix (maocode
   compacts on demand, also prefix-reusing), and transcript levels that clip then drop tool outputs **inside the summary
   request** (maocode prunes before summarizing; neither prunes live history). It never compacts an idle thread: its
   summary is a _hot_ strategy. Take: the prepared-summary window (not built in maocode), not the idle compaction.
2. **dshfiles**: idle compaction one minute before expiry, once per idle stretch, never after expiry, off by default with
   a "measure first" note — and on this data it loses to warming; background summary at 0.85 of the threshold; a `warm`
   strategy it could not ship because a plugin ping's usage could not be recorded in DSH. Its composer warning (compact
   first / new thread with a reference / send anyway) is the user-facing half maocode lacks. Take: the warning copy and
   the three choices; maocode already has the operations behind two of them (`context.compact`, `threads.handoff`).
3. **Claude Code / Codex**: own the cache inside the CLI process; maocode driving them through the CLI runtime read
   96.9% of the next turn's prompt at 4.5 min idle and 99.3% at 6.0 min (§3.3), so the CLI's cache outlives the API's
   5-minute lifetime and no miss shows where the 5-minute model would lose it. maocode cannot ping it, so the only levers
   are a smaller prompt (compaction, pruning, handoff) or a new session.
4. **t3code / pi**: portable handoffs as a budgeted selection (maocode's `@maocode/handoff` is the same idea) and branch
   summaries; no cache-aware idle policy. Nothing new here for idle caches.

## 5. What changed

`promptCache.warm` in `@maocode/agent-loop` (adapted from opencode's warming plugin): **on by default on the two routes a
measurement shows a ping pays for**, `anthropic/*` at 300 s and `opencode-go/*` at 1800 s (`enabled: false` turns it off, a
custom `lifetimes` table replaces the defaults), off everywhere else. `duration` 1800 s and `minTokens` 50 000. After each
answered step of a root thread (`ancestors === 0`) on a matching model, a per-thread fiber resends that step's exact
request with `maxOutputTokens: 1` and purpose `cache-warm` at 0.9 × lifetime; the next step stops it; a ping that wrote more
than it read stops it. Usage shows the pings as their own purpose (`usage.requests` with `purpose: 'cache-warm'`, the Usage
page's purpose filter). Measured on the owner's threads: −25.3 points on a 5-minute cache, −4.1 points on OpenCode Go's
30-minute cache, never a subagent thread. A CLI route (`claude-code/*`, or any `claude_work_*/…` id) is not in that table
and cannot be warmed: a ping is a `models.invoke` call and a CLI turn never makes one, so there is nothing to resend (§3.3),
and the CLI's own cache outlives the 5-minute lifetime the table prices anyway.

Built since, in the same line: (1) `context.compact`'s summary now sends the thread's own system prompt, tools and cache
key and appends its instruction as the last user turn, so every compaction reads the cached prefix instead of paying its
own input (`plugins/agent-loop/test/compaction-cache.test.ts`); (2) `promptCache.preExpiryCompaction` forces that
compaction for a root thread on a `promptCache.warm.lifetimes` route shortly before the lifetime ends (27 min on a
30-minute cache; `minTokens` 300 000) and never for a subagent thread. It is **off by default** (`enabled: true` turns it
on), one billed model call per idle stretch, and it replaces warming for that stretch
(`plugins/agent-loop/test/pre-expiry-compaction.test.ts`).

Open: (3) the dshfiles idle-cache warning in the composer. Not built: it needs `agent.context` to carry the idle time and
a price (it carries neither today), a chip in the composer meter's popover with **Compact first / New thread with a
reference / Send anyway**, and a visual council pass; that is a feature, not a cheap add-on. The three actions already
exist as operations. (4) Prune-only resume (row 12) has no operation: `context.compact` prunes and then summarizes if the
prompt is still over threshold, so after expiry the only exposed path pays a full `C·w` summary. A `context.prune` query
would make the cheapest row available; measured 15% prompt reduction with no model call. (5) The combined "warm ≤ 30 min
then compact" policy (12.3% vs 13.5% on a 5-minute cache) needs the compactor to run after the last ping instead of
replacing warming; that is a small change to `pre-expiry-compaction.ts` plus its test, and it needs the measured quality
of n = 22 as its guard.

Unverified: a real Anthropic API cache hit (no Anthropic API account is configured for scratch use on this machine — the
CLI subscription owns that cache and cannot be driven as an API account, so the 5-minute model still prices the
`anthropic/*` route from the documentation, and §3.3 measures the CLI route instead); a wire point past 6 min on the CLI
route (the ~30-minute lifetime is the session logs' figure); the per-provider quality split (the summary model is Flash for
every thread); and the ~30-minute lifetime rests on one 25-minute ping of one thread (it read 99.7%, matching the session
logs), one 2-minute ping that missed under load and the 6-minute CLI point, so a longer run on a quiet account would
tighten it.

## Reproduce

```sh
python3 evals/cache-expiry/extract.py "$(command -v zstd)" "$DSH_SESSIONS" .tmp/gaps.csv 21
python3 evals/cache-expiry/analyze.py .tmp/gaps.csv
python3 evals/cache-expiry/simulate.py .tmp/gaps.csv 2700 0.32
# live provider cache hits (≈ $0.08): prefix-reusing summary, 2-minute ping and both controls
OPENCODE_GO_API_KEY=$(secret get opencode-go-mathias) python3 evals/cache-expiry/live-cache.py \
  --sessions "$DSH_SESSIONS" --cases evals/cache-expiry/live-cases-2026-12-08.txt --zstd "$(command -v zstd)" \
  --scratch .tmp/cache-expiry --out evals/cache-expiry/results/live-cache-2026-12-08.json
# quality at n = 22 with two judges (≈ $0.72, --cap-usd stops it)
OPENCODE_GO_API_KEY=$(secret get opencode-go-mathias) python3 evals/cache-expiry/quality2.py \
  --sessions "$DSH_SESSIONS" --cases evals/cache-expiry/cases-2026-12-08b.txt --zstd "$(command -v zstd)" \
  --scratch .tmp/cache-expiry --out evals/cache-expiry/results/quality2-2026-12-08.json \
  --judges deepseek-v4.1-flash,claude-haiku-5-5 --prune-cases 22
python3 evals/cache-expiry/summarize.py evals/cache-expiry/results/quality2-2026-12-08.json
# §3.3, the CLI route on the wire (four paid turns, ≈$0.11 of Claude R's quota): import the account onto its own CLI
# profile, then one `-p` turn, a `--resume` 4.5 min later, a fresh thread and a `--resume` 6 min later; `usage requests`
# has each turn's prompt and cache read (`mao accounts import-from dsh --apply --only <account>`).
NOTRECODE_HOME=$NOTRECODE_HOME mao -p "Reply with exactly: pong" --agent claude-code --model claude-code/claude-haiku-4-5 \
  --permission-mode full-access --yes --json
NOTRECODE_HOME=$NOTRECODE_HOME mao usage requests --json
```
