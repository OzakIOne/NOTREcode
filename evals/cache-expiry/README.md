# Cache expiry eval

What an idle thread should do before its prompt cache expires: nothing, keep-warm pings, a compaction, or a longer
cache lifetime. Results and the ranked policy: [docs/research/cache-expiry-2026-12-08.md](../../docs/research/cache-expiry-2026-12-08.md).

| File          | What                                                                                                                                                                                                            |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `extract.py`  | Reads DSH session logs read-only (each log is copied, decoded with `zstd`, deleted) into one CSV row per model request: idle gap, previous and current prompt tokens, cache reads and writes, subagent or root. |
| `analyze.py`  | Cache retention per provider by gap length, idle-gap sizes, P(return \| idle ≥ t) for root and subagent threads.                                                                                                |
| `simulate.py` | Replays every idle event under each policy and price profile; arguments: summary output tokens and the kept share C′/C (measured by `quality.py`).                                                              |
| `quality.py`  | Real threads cut at an idle gap: next move with the full transcript vs after maocode's summary + the last 2 user turns, judged against what the agent really did next. DeepSeek V4.1 Flash on OpenCode Go.      |
| `run.sh`      | Runs `quality.py` on `cases-*.txt` with the key from `secret get` (`OPENCODE_GO_ACCOUNT`, default `opencode-go-mathias`). 4 calls per case, ≈ $0.06 per case; `--cap-tokens` stops a run (default 4M).          |
| `results/`    | Aggregates only: no transcript text is written there (the threads are private); answers and summaries go to the scratch folder.                                                                                 |

```sh
python3 evals/cache-expiry/extract.py "$(command -v zstd)" "$DSH_SESSIONS" .tmp/gaps.csv 21
python3 evals/cache-expiry/analyze.py .tmp/gaps.csv
python3 evals/cache-expiry/simulate.py .tmp/gaps.csv 2700 0.14
DSH_SESSIONS=… bash evals/cache-expiry/run.sh
```

Cases are picked from `gaps.csv`: root threads on `opencode-go*` (the provider already saw them), gap ≥ 25 min, previous
prompt 60k–350k, resumed by a user message.
