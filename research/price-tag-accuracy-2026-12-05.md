# Price tag: can a pre-send quote be accurate? (2026-12-05)

Feasibility study for `plugins/price-tag` (`usage.quote`, off by default). The owner keeps the plugin only if its quote
is accurate: it must know per provider whether the prompt cache is still warm, price images, and account for an
auto-compaction the next turn would trigger. Bar: **p90 error ≤ ~25 % across providers**.

**Verdict: dropped.** `plugins/price-tag` was deleted the same day, along with its composer chip and Send hold. On API-key providers the quote meets the bar once a thread has one turn
recorded (DeepSeek Flash: median 2 %, p90 15 % on the turn cost). It cannot on subscriptions (Claude Code, Codex),
whose prompt and cache state notrecode never sees, nor on a thread's first turn, whose length nobody knows. See
[Verdict](#verdict).

## 1. What each provider documents

### Prompt / KV cache

| Provider                                       | Turned on by                                                 | Lifetime                                                                                                                    | Write price                                               | Read price                                                                | Granularity                                                                  |
| ---------------------------------------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Anthropic API                                  | `cache_control` (automatic, or up to 4 explicit breakpoints) | 5 min, refreshed free on each read, measured from the request start; 1 h on request                                         | 1.25× input (5 min), 2× input (1 h)                       | 0.1× input (0.05× Opus/Sonnet 5.5, 0.025× Fable/Mythos 5.x)               | exact prefix up to a breakpoint; reads walk back to the newest written entry |
| OpenAI GPT-5.6+                                | automatic (implicit breakpoint at the last message)          | at least 30 min (`ttl: "30m"`), or 12 h in the Responses API                                                                | 1.25× (30 min), 2.5× (12 h): total rates, not surcharges  | 0.1× (0.05× GPT-6.1/6.2 Astra, Sol, Terra)                                | exact eligible boundary; min 1,024 tokens                                    |
| OpenAI ≤ GPT-5.5                               | automatic                                                    | `in_memory` 5–10 min idle (≤ 1 h); `24h` "typically around 30 minutes", up to 24 h, the default without Zero Data Retention | none                                                      | model-dependent                                                           | rounded down to 128 tokens; min varies                                       |
| DeepSeek API (and OpenCode Go's gateway to it) | always on (disk)                                             | built in seconds; "usually" cleared after "a few hours to a few days"; best effort                                          | none                                                      | $0.003 vs $0.15 / M off-peak (×2 at peak 01–04 and 06–10 UTC on weekdays) | whole "cache prefix units" at request ends; **128-token blocks measured**    |
| Claude Code (subscription)                     | the CLI (writes 1 h entries, measured)                       | 1 h                                                                                                                         | quota share; list-price notional cost in `total_cost_usd` | quota share                                                               | shares its system prompt prefix across every session of the account          |
| Codex (ChatGPT subscription)                   | the CLI, OpenAI's automatic cache                            | as the model's OpenAI row above                                                                                             | quota share                                               | quota share                                                               | as OpenAI                                                                    |

Sources: [Anthropic prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching),
[OpenAI prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching) (cache lifetime and "Summary of
model differences"), [DeepSeek context caching](https://api-docs.deepseek.com/guides/kv_cache),
[DeepSeek pricing](https://api-docs.deepseek.com/quick_start/pricing).

### Image tokens

| Provider                                     | Formula                                                                                                                                                                            | Cap                        |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| Anthropic, standard tier (before Claude 4.7) | `⌈w/28⌉ × ⌈h/28⌉` after the largest aspect-preserving size within 1,568 px a side and 1,568 tokens (Anthropic's reference `resizedSize`, ported verbatim)                          | 1,568                      |
| Anthropic, high resolution (Claude 4.7+)     | same, within 2,576 px and 4,784 tokens                                                                                                                                             | 4,784                      |
| OpenAI patch models (GPT-5.2+, GPT-6)        | 32×32 patches within the long-edge limit (2,048 px; 65,535 on GPT-6) and a 2,500-patch budget, dimensions floored after the shrink, × model multiplier (1.2; 1.5 nano)             | 2,500 patches × multiplier |
| OpenAI tile models (GPT-4o, 4.1, 5, 5.1)     | fit 2,048 px, shortest side to 768 px, base + tile tokens per 512 px tile (85 + 170; 70 + 140 on GPT-5/5.1); `detail: low` = base only                                             | —                          |
| DeepSeek                                     | scaled up from below ~544×544 or down to ~1300×1300 pixels; tokens ∝ area, 1,024 at the top (the docs give the cap and the areas, not the per-pixel rate: ~1,650 px/token derived) | 1,024                      |

Sources: [Anthropic vision](https://platform.claude.com/docs/en/build-with-claude/vision) ("Resolution and token
cost"), [Anthropic resize reference](https://platform.claude.com/docs/en/build-with-claude/vision-coordinates),
[OpenAI images and vision](https://developers.openai.com/api/docs/guides/images-vision) (patch and tile tokenization),
[DeepSeek vision](https://api-docs.deepseek.com/guides/vision/) ("Token Usage").

The deleted `plugins/price-tag/test/quote.test.ts` checked the implementation against every worked example those pages print
(Anthropic 64 / 1,296 / 1,560 / 1,564 / 1,560 standard and 2,691 / 3,888 / 4,784 high-res; OpenAI 1,229 / 3,000 /
2,458 and the GPT-4o 765; DeepSeek's 1,024 cap): all match.

## 2. What `usage.quote` now does

`plugins/price-tag/src/provider-rules.ts` held the table above as code; `quote.ts` priced with it (both deleted with
the plugin; the revision `feat(price-tag): quote cache state, image tokens and compaction per provider` keeps them).

1. **Cache state per model**: the age of the thread's last call to the same model (`usage.threadRoutes` → `lastAt`)
   against the provider's documented lifetime: `warm` inside the shortest, `cold` past the longest (or no call),
   `unknown` between, priced warm at the low end and cold at the high end. The Anthropic lifetime follows
   `agent-loop.promptCache.ttl` (5 min or 1 h).
2. **Cached read / cache write / uncached input**: warm, the first call reads everything but the draft, floored to the
   provider's block size; cold, it reads nothing. What is not read is written at the write rate where writes cost
   extra (Anthropic, OpenAI 5.6+), else billed as plain input. Each later call in the turn reads the previous prompt
   and writes the previous output. Under the provider's minimum, nothing is cached.
3. **Images**: every image attachment the prompt keeps is sized from the stored bytes' header (`artifacts.get`,
   `imageSizeOf`, now exported by `@notrecode/artifacts/image-size`) and priced by the formula; an unreadable size
   counts the provider's bounds. `agent.context` counted an attachment as its reference's characters: those are
   taken out. Draft images (`QuoteFacts.draftImages`) are priced and never read from the cache.
4. **Compaction**: when the prompt passes `agent.context`'s `compactAt`, the turn pays the summarizer call first
   (`compaction.summarize.tokens` in, uncached: its request carries no breakpoint; 1,000–4,000 tokens out), then a
   prompt shrunk by the summary that starts cold.
5. The quote's `basis` now says `cache`, `imageTokens` and `compacts`.

## 3. Measurement

Method: `plugins/price-tag/bench/measure.ts` (deleted with the plugin). Each turn is quoted with `quoteTurn`, exactly as the operation does
(4 characters a token, the cache state from the last call's age, images by the formula, the output range from the
calls so far), then sent; the quote's midpoint is compared with the **same price** applied to the tokens the provider
reported, so the error is the estimate's, not the price list's. "Input error" leaves out the output, which no quote
can know before the model writes it.

### DeepSeek V4.1 Flash via OpenCode Go (DSH-imported key; budget printed first: ≤ $0.0163 a run)

Third run (after the 128-block rule was added from the second run's data; the first run had a unit bug in the bench):

| Turn                                     | Cache | Prompt quoted / reported | Cached reported | Image tokens | Quote µ$    | Actual µ$ | Error | Input error |
| ---------------------------------------- | ----- | ------------------------ | --------------- | ------------ | ----------- | --------- | ----- | ----------- |
| cold first call (no history)             | cold  | 7,273 / 7,271            | 0               | 0            | 1,211–5,364 | 1,118     | 194 % | 141 %       |
| warm follow-up 1                         | warm  | 7,285 / 7,288            | 7,168           | 0            | 66          | 71        | 7 %   | 1 %         |
| warm follow-up 2                         | warm  | 7,297 / 7,305            | 7,168           | 0            | 68–73       | 69        | 2 %   | 2 %         |
| three images (new: 1280×800 ×2, 390×844) | warm  | 8,764 / 8,854            | 7,296           | 1,442        | 269–274     | 320       | 15 %  | 5 %         |
| warm after images                        | warm  | 8,813 / 8,902            | 8,832           | 1,442        | 69–107      | 83        | 7 %   | 14 %        |
| same prompt, **other account**           | cold  | 8,834 / 8,928            | 0               | 1,442        | 1,352–1,390 | 1,370     | 0 %   | 1 %         |
| cold (new prefix)                        | cold  | 7,273 / 7,272            | 0               | 0            | 1,118–1,156 | 1,126     | 1 %   | 0 %         |
| warm (same account, after the other)     | warm  | 8,834 / 8,928            | 8,832           | 1,442        | 73–110      | 103       | 11 %  | 12 %        |

All 8 turns: **median 7 %, p90 194 %** (input side median 2 %, p90 141 %). Without the first turn, which runs on
assumed defaults: **median 7 %, p90 15 %** (input side p90 14 %). Spent $0.0043 per run, $0.0128 over three runs.

Findings:

1. The cache prediction was right on all 21 non-first turns of the three runs: warm within the hour, cold for a new
   prefix, and **cold for the same prompt from another account**: OpenCode Go keeps DeepSeek's cache per key, so a
   cold cache can be simulated by account.
2. Cache hits come in 128-token blocks (7,168, 7,296, 8,832 are all multiples of 128). The docs do not say it;
   without it the warm turns read 17–46 % off (run 2), with it 1–14 %.
3. Images: the formula gave 1,442 tokens; the prompt grew by ~90 more than quoted, about 30 tokens of framing per
   image. Left out: three images are too few to fit a constant on.
4. Warm, cached input costs 2 % of uncached: output, which the quote can only range, is most of a warm turn's price.
5. 4 characters a token held within 1.5 % on this English text; it will not on code or CJK text.

### Claude Code (subscription), one call

`claude -p … --model haiku --output-format json` in an empty directory (budget printed first: ≤ $0.08; spent
$0.0048 notional): 2 uncached + **11,852 cache read + 22,908 cache write (1 h)** + 224 output (221 thinking), for a
15-token prompt.

1. What notrecode sees of that turn is the 15-token message: the Claude Code system prompt and tools (34,760 tokens
   here) are the CLI's. The quote is off by ~100 %.
2. Even told the prompt size and the 1 h lifetime, the first call of a fresh session read a third of its prompt from a
   cache **another session of the same account** wrote. Pricing it all as a write overshoots by 47 %, all as a read
   undershoots by 93 %. Which part is warm depends on every other session on the account, which notrecode cannot see.
3. The real price is a quota share, which `usage.quote` calibrates on the window's own percent per recorded token:
   it inherits both errors.

Codex was not called (one subscription call was allowed); it has the same two blind spots: its own prompt, and
OpenAI's routing-dependent cache (`prompt_cache_key` routes, never pins).

## Verdict

**Dropped.** The bar was p90 ≤ ~25 % across providers, and the quote fails it for reasons more code cannot fix. The
owner's rule was "keep it only if accurate, otherwise no", so no smaller version was kept either; a cost preview for
API-key threads only is a `plans/31-deferred.md` row.

What cannot be known before Send:

1. **Subscription cache state** (Claude Code, Codex): the CLI's own prompt and a cache shared with every other session
   on the account.
2. **Output length**, worst on a thread's first turn (p90 194 % with assumed calls and output) and on any warm turn,
   where output is most of the price.
3. **Best-effort caches**: DeepSeek clears "a few hours to a few days" after use, OpenAI's ≤ 5.5 retention is
   "typically" 30 minutes; past the documented minimum the quote can only say `unknown` and give both prices.
4. Undocumented details we measured once: DeepSeek's 128-token blocks, ~30 tokens of framing per image.

What would meet the bar, should it be revisited: an **API-key-only quote of the input side** (cache state,
images, compaction), shown only once a thread has a recorded turn. It measured median 2 %, p90 14 % on DeepSeek. Not
measured: the Anthropic and OpenAI APIs (no API key on this machine), compaction against a real summarizer call.

Unverified: Anthropic API and OpenAI API turns (rules from docs only); DeepSeek peak-hour pricing (runs were
off-peak); the compaction projection against a real compaction.
