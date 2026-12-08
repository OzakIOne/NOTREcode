# Cache expiry eval

What an idle thread should do before its prompt cache expires: nothing, keep-warm pings, a compaction, or a longer
cache lifetime. Results and the ranked policy: [docs/research/cache-expiry-2026-12-08.md](../../docs/research/cache-expiry-2026-12-08.md).

| File            | What                                                                                                                                                                                                                                                         |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `extract.py`    | Reads DSH session logs read-only (each log is copied, decoded with `zstd`, deleted) into one CSV row per model request: idle gap, previous and current prompt tokens, cache reads and writes, subagent or root.                                              |
| `analyze.py`    | Cache retention per provider by gap length, idle-gap sizes, P(return \| idle ≥ t) for root and subagent threads.                                                                                                                                             |
| `simulate.py`   | Replays every idle event under each policy and price profile; arguments: summary output tokens and the kept share C′/C (measured by `quality.py`).                                                                                                           |
| `quality.py`    | Real threads cut at an idle gap: next move with the full transcript vs after maocode's summary + the last 2 user turns, judged against what the agent really did next. DeepSeek V4.1 Flash on OpenCode Go.                                                   |
| `common.py`     | Shared helpers: decode one session log read-only, render it, call a gateway model, and price a call from the gateway's own model list (2× peak multiplier included).                                                                                         |
| `live-cache.py` | Real gateway calls for the shapes the idle strategies send: the thread prefix, the prefix-reusing summary, the old separate summarizer prompt, a keep-warm ping after N minutes, and a one-byte-changed control. Reports the provider's own `cached_tokens`. |
| `quality2.py`   | The larger quality eval: full transcript vs summary + kept turns vs pruned tool results, graded by two judges with rotated candidate labels, on n = 22 real root threads; `--cap-usd` stops it. Result: `results/quality2-2026-12-08.json`.                  |
| `run.sh`        | Runs `quality.py` on `cases-*.txt` with the key from `secret get` (`OPENCODE_GO_ACCOUNT`, default `opencode-go-mathias`). 4 calls per case, ≈ $0.06 per case; `--cap-tokens` stops a run (default 4M).                                                       |
| `results/`      | Aggregates only: no transcript text is written there (the threads are private); answers and summaries go to the scratch folder.                                                                                                                              |

```sh
python3 evals/cache-expiry/extract.py "$(command -v zstd)" "$DSH_SESSIONS" .tmp/gaps.csv 21
python3 evals/cache-expiry/analyze.py .tmp/gaps.csv
python3 evals/cache-expiry/simulate.py .tmp/gaps.csv 2700 0.14
DSH_SESSIONS=… bash evals/cache-expiry/run.sh
# live provider cache hits (≈ $0.08)
OPENCODE_GO_API_KEY=$(secret get opencode-go-mathias) python3 evals/cache-expiry/live-cache.py \
  --sessions "$DSH_SESSIONS" --cases evals/cache-expiry/live-cases-2026-12-08.txt --zstd "$(command -v zstd)" \
  --scratch .tmp/cache-expiry --out evals/cache-expiry/results/live-cache-2026-12-08.json
# quality at n = 22 with two judges (≈ $0.9)
OPENCODE_GO_API_KEY=$(secret get opencode-go-mathias) python3 evals/cache-expiry/quality2.py \
  --sessions "$DSH_SESSIONS" --cases evals/cache-expiry/cases-2026-12-08b.txt --zstd "$(command -v zstd)" \
  --scratch .tmp/cache-expiry --out evals/cache-expiry/results/quality2-2026-12-08.json \
  --judges deepseek-v4.1-flash,claude-haiku-5-5 --prune-cases 22
```

Cases are picked from `gaps.csv`: root threads on `opencode-go*` (the provider already saw them), gap ≥ 25 min, previous
prompt 60k–350k, resumed by a user message.
