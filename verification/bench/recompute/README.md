# Recompute benches

What notrecode recomputes per call although its inputs did not change, ranked by a
traced scripted session (`session.sh`) and the live server's trace store. Each script prints one JSON line and never
asserts on time; the regression test beside each fix counts the work a second call does.

```sh
bash verification/bench/recompute/session.sh [out-dir]              # traced scripted session on a scratch home, spans by name
node verification/bench/recompute/trust-status.ts [project=.] [runs=20] [burst=12]
node verification/bench/recompute/markdown-parse.ts [messages=80] [renders=50]
node verification/bench/recompute/workspace-changes.ts [asks=20]
node verification/bench/recompute/editors-detect.ts [runs=20]
node verification/bench/recompute/config-resolve.ts [calls=200]
node verification/bench/recompute/config-get.ts [project=.] [runs=20] [burst=8]
node verification/bench/recompute/accounts-refresh.ts [refreshes=10]
node verification/bench/recompute/plugins-list.ts [project=.] [runs=10]       # add --cpu-prof to see where
node verification/bench/recompute/catalog-sort.ts [plugins=120] [releases=200] [calls=200]
```

## Results

| Change                                                            | Bench                                                           | Machine                                       | Before                                                | After                        |
| ----------------------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------- | ----------------------------------------------------- | ---------------------------- |
| trust fingerprint shared by concurrent callers                    | `trust-status.ts . 20 12`, burst of 12                          | Apple M4, macOS, Node 24, load 19-27, ×3      | 451-1 096 ms per burst                                | 40-59 ms per burst           |
| unchanged files' hashes reused by stamp                           | `trust-status.ts . 20 12`, sequential                           | Apple M4, macOS, Node 24, load 16-19, ×3      | 44-64 ms per call                                     | 21-34 ms per call            |
| Changes card read once per operation head                         | `workspace-changes.ts 20`, unchanged workspace                  | Apple M4, macOS, Node 24, load 18-24, ×3      | 297-510 ms, 5 processes per ask                       | 68-110 ms, 1 process per ask |
| editors re-detected only when a searched folder changes           | `editors-detect.ts 20`, this Mac's PATH and apps                | Apple M4, macOS, Node 24, load 25-28, ×3      | 21-67 ms per detection (1.66 s cold, live trace)      | 1.0-2.5 ms per key check     |
| status read beside a quota read that failed last time             | `accounts-refresh.ts 10`, fake codex CLI whose quota read exits | Apple M4, macOS, Node 24, load 18-23, ×3      | 172-309 ms per refresh                                | 111-164 ms per refresh       |
| marketplace sorted with one collator                              | `catalog-sort.ts`, 120 plugins + 200 index releases             | Apple M4, macOS, Node 24, load 22-26, ×3      | 5.8-12.7 ms per catalog                               | 0.21-0.50 ms per catalog     |
| one collect and one onboarding read per call, plugins 4 at a time | `plugins-list.ts . 10`, this repository as the project          | Apple M4, macOS, Node 24, load 15-20, ×3      | plugins.list 105-839 ms, onboarding.status 116-345 ms | 85-123 ms, 71-111 ms         |
| trust walk: one bigint lstat per entry, 8 at a time               | `trust-status.ts . 20 12` / `config-get.ts . 20 8`              | Apple M4, macOS, Node 24, load 21-24, ×3 / ×2 | 25-67 ms per trust check, 62-227 ms per config.get    | 13-16 ms, 11-17 ms           |

After the memo a call still walks `.notrecode/`, now with one stat per entry, eight at a time; the hashing is gone.

## Measured, found to be noise

1. `config.resolve` (audit row 5): 0.158-0.198 ms per call through the local kernel (`config-resolve.ts 200`, Apple M4,
   load 19-23, two runs), so the ~20 calls of a turn cost about 4 ms. The 4-11 ms per call the traced session showed was
   tracing and load on a shared host, not the resolve. Not cached.

## Still open

1. Secret lookups re-probe every store through `secrets.backends` on every call. The stores cannot be read in parallel:
   the keychain and a vault can prompt, so the order stays sequential and only the probe is worth caching.
2. Two `git` runs in sequence for `checkout updates read` and `fork status read` (about 35 ms each); they can run
   together.
3. N+1 reads: `sessions.sources` calls `accounts.list` once per source, `server.clients` calls `threads.get` once per
   client. Tens of milliseconds today.
4. The agent step's context reads (`instructions.resolve`, run activity) grow with the number of tools and the history.
5. The CLI's one-shot boot (`notre --help`, `notre threads list`, `notre doctor`) takes seconds while the server side of
   the same call takes milliseconds; `verification/bench/tti` measures it as a whole.
