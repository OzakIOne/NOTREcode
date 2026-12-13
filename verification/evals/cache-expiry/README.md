# Cache expiry eval

What an idle thread should do before its prompt cache expires: nothing, keep-warm pings, a compaction, or a longer
cache lifetime. The defaults it set live in `@notrecode/agent-loop` ([README](../../../plugins/agent-loop/README.md),
`promptCache.warm` and `promptCache.preExpiryCompaction`).

## The policy it measured

Over 21 days of the owner's threads (2 224 sessions, 279 381 model requests), with quality judged by two judges on
n = 22 real root threads:

1. **A hot thread needs nothing**: the fixed-fraction compaction at `0.8 × window` is what fires, and its cached summary
   pays after 1.8 later steps on Anthropic, 0.05 on DeepSeek.
2. **Keep the cache warm only where a ping pays**: a root thread on a 5-minute cache (`anthropic/*`) idle 4.5–30 min
   (extra spend vs a perfect cache 38.8% → 13.5%), and one ping at 27 min on a ~30-minute cache (`opencode-go/*`,
   6.8% → 2.7%). Past that a thread rarely returns (P(return | idle ≥ 55 min) = 0.20).
3. **Never warm or compact a subagent thread**: it comes back 2% of the time, so either costs more than the miss.
4. **A CLI route (Claude Code, Codex) and DeepSeek direct need nothing from notrecode**: the CLI keeps its own cache
   (96.9% read after 4.5 min idle, 99.3% after 6 min, on the wire) and DeepSeek's disk cache outlives the gaps.
5. **Pre-expiry compaction stays off**: the post-compaction prompt is 0.32 of the original, not the 0.14 a first pass
   assumed, so warming wins every measured route (16.9% against warming's 13.5% on a 5-minute cache).
6. **Hand off only when the work is done** (`threads.handoff --mode summarize`); when resuming after expiry, pruning old
   tool outputs drops 15% of the prompt at the median with no model call. Neither pruning nor summarizing lowered the
   judged quality.

Unverified: a real Anthropic API cache hit (the 5-minute route is priced from the documentation) and the ~30-minute
lifetime past one 25-minute ping.

| File            | What                                                                                                                                                                                                                                                         |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `extract.py`    | Reads DSH session logs read-only (each log is copied, decoded with `zstd`, deleted) into one CSV row per model request: idle gap, previous and current prompt tokens, cache reads and writes, subagent or root.                                              |
| `analyze.py`    | Cache retention per provider by gap length, idle-gap sizes, P(return \| idle ≥ t) for root and subagent threads.                                                                                                                                             |
| `simulate.py`   | Replays every idle event under each policy and price profile; arguments: summary output tokens and the kept share C′/C (measured by `quality.py`).                                                                                                           |
| `quality.py`    | Real threads cut at an idle gap: next move with the full transcript vs after notrecode's summary + the last 2 user turns, judged against what the agent really did next. DeepSeek V4.1 Flash on OpenCode Go.                                                 |
| `common.py`     | Shared helpers: decode one session log read-only, render it, call a gateway model, and price a call from the gateway's own model list (2× peak multiplier included).                                                                                         |
| `live-cache.py` | Real gateway calls for the shapes the idle strategies send: the thread prefix, the prefix-reusing summary, the old separate summarizer prompt, a keep-warm ping after N minutes, and a one-byte-changed control. Reports the provider's own `cached_tokens`. |
| `quality2.py`   | The larger quality eval: full transcript vs summary + kept turns vs pruned tool results, graded by two judges with rotated candidate labels, on n = 22 real root threads; `--cap-usd` stops it. Result: `results/quality2-2026-12-08.json`.                  |
| `run.sh`        | Runs `quality.py` on `cases-*.txt` with the key from `secret get` (`OPENCODE_GO_ACCOUNT`, default `opencode-go-work`). 4 calls per case, ≈ $0.06 per case; `--cap-tokens` stops a run (default 4M).                                                          |
| `results/`      | Aggregates only: no transcript text is written there (the threads are private); answers and summaries go to the scratch folder.                                                                                                                              |

```sh
python3 verification/evals/cache-expiry/extract.py "$(command -v zstd)" "$DSH_SESSIONS" .tmp/gaps.csv 21
python3 verification/evals/cache-expiry/analyze.py .tmp/gaps.csv
python3 verification/evals/cache-expiry/simulate.py .tmp/gaps.csv 2700 0.14
DSH_SESSIONS=… bash verification/evals/cache-expiry/run.sh
# live provider cache hits (≈ $0.08)
OPENCODE_GO_API_KEY=$(secret get opencode-go-work) python3 verification/evals/cache-expiry/live-cache.py \
  --sessions "$DSH_SESSIONS" --cases verification/evals/cache-expiry/live-cases-2026-12-08.txt --zstd "$(command -v zstd)" \
  --scratch .tmp/cache-expiry --out verification/evals/cache-expiry/results/live-cache-2026-12-08.json
# quality at n = 22 with two judges (≈ $0.9)
OPENCODE_GO_API_KEY=$(secret get opencode-go-work) python3 verification/evals/cache-expiry/quality2.py \
  --sessions "$DSH_SESSIONS" --cases verification/evals/cache-expiry/cases-2026-12-08b.txt --zstd "$(command -v zstd)" \
  --scratch .tmp/cache-expiry --out verification/evals/cache-expiry/results/quality2-2026-12-08.json \
  --judges deepseek-v4.1-flash,claude-haiku-5-5 --prune-cases 22
```

Cases are picked from `gaps.csv`: root threads on `opencode-go*` (the provider already saw them), gap ≥ 25 min, previous
prompt 60k–350k, resumed by a user message.
