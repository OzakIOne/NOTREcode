# What is left to learn from land's docs? (2026-12-08)

Owner: "anything else we should learn or replicate from land?" This reads the rest of docs.useland.dev page by page,
states for every feature there what it is, whether we have it, and whether to adopt, adapt or reject it with an effort
guess. It builds on `docs/research/landing-speed-2026-12-08.md` (on main: the gate's measured times, the budget, the
ranked seconds-per-hour list) and the same day's test-scope note (queued on the line, not on main: modviz, read traces,
learned edges). It does not re-argue those; it adds the pages nobody had read.

Read 2026-12-08, all via web_fetch, text extracted from the server-rendered HTML (the docs render client-side but ship
the prose): [introduction](https://docs.useland.dev/), [quickstart](https://docs.useland.dev/quickstart),
[concepts](https://docs.useland.dev/concepts), [many agents at once](https://docs.useland.dev/parallel),
[use from your agent](https://docs.useland.dev/agents), [build caches](https://docs.useland.dev/caching),
[limits](https://docs.useland.dev/limits), [run locally](https://docs.useland.dev/local),
[tests and environment](https://docs.useland.dev/tests), [the .land/tests file](https://docs.useland.dev/tests-file),
[databases, Docker and network](https://docs.useland.dev/services), [recipes](https://docs.useland.dev/recipes),
[making checks fast](https://docs.useland.dev/fast), [reading the result](https://docs.useland.dev/verdicts),
[errors](https://docs.useland.dev/errors), [CLI reference](https://docs.useland.dev/cli),
[land from CI](https://docs.useland.dev/ci), [GitHub Action and GitLab CI](https://docs.useland.dev/github-action),
[run GitHub Actions on land](https://docs.useland.dev/runners), [checking a commit](https://docs.useland.dev/verify),
[self-hosting](https://docs.useland.dev/self-hosted), [architecture](https://docs.useland.dev/architecture),
[troubleshooting](https://docs.useland.dev/troubleshooting), [pricing](https://docs.useland.dev/pricing), plus
[llms.txt](https://docs.useland.dev/llms.txt), [SKILL.md](https://useland.dev/SKILL.md),
[how it works](https://useland.dev/how-it-works) and [compare](https://useland.dev/compare).

## 1. Their agent-facing API: submit, wait, read a verdict

land is designed around one JSON answer per call, and everything an agent needs is in that answer or in the exit code.
This is the part we most under-copy: our queue is sound but its agent surface is a text `VERDICT` line.

| Step                      | land (2026-12-08 docs)                                                                                                                                                                                                     | Ours                                                                                                                         |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Submit                    | `land merge a b c --onto main --json`: merges the branches together, tests the result once. Re-running the same command is the wait; it never starts the merge twice.                                                      | Commit in the jj workspace, then `qadd.sh <id12> <bookmark>` (`lead-tools/qadd.ts`): validates the stack, runs the precheck, prints `QUEUED <id> <bookmark>`. |
| Wait                      | Exit 3 = still running, run the same command again. Exit 0 landed, 1 refused, 2 usage/local with a fix, 4 land could not check.                                                                                            | `landq.sh wait <seq> [--timeout s]`, `landq.sh status [--json]`, `qadd` returns at once, the lead polls the ledger.            |
| Verdict                   | One JSON object: `landed`, `refused[{who, why, failing[{test, assert}], hitBy, repro{commit, run}}]`, `guarding`, `removed_tests`, `newly_skipped`, `tests_changed`, `untested`, `tests.ran_units` (≤20 with why/seconds/MiB), `changes`, `local.push`, `preview`. | One `VERDICT` line per line: `READY (git batch of N) <sha> <gate time> <notes>`, or `CONFLICTS <files>`, `NOT_PUSHED`, `NO_TIP`, `HOST_FAILED <why>`, `NOT_PUSHED first=<file> <test>`. Gate detail in `gates.jsonl`. |
| Fix loop                  | Every refusal prints `fix:` and a docs link; `land logs [NAME]` prints the kept 8 KB output, `land logs NAME --run CMD` runs a probe in the exact failed view (warm 10 min, your uncommitted fix laid over it), `land logs NAME --run -` is a shell there. | The helper jumps to the lander and reads `land-gate-logs/` by hand. No repro command, no probe, no overlay.                    |
| Pre-merge check           | `land check --json` on uncommitted edits (`docs/ci` only; absent from the CLI reference): every pass is recorded against the exact files it read, so the PR check and `land merge` carry it instead of rerunning.           | `qadd`'s precheck runs fmt, regen `--check`, map `--check`, features and lint on an idle shard host in ~2 min (no tests, no typecheck), and the landing cache carries whatever it signs. |
| Provenance                | `local.push` pushes the result plus `refs/land/attestations` atomically; `land verify HEAD --pubkey … --protected main` checks offline.                                                                                     | The queue host fetches the verified sha and pushes main fast-forward only (lander never pushes); no per-landing signed record.  |
| Machine integration       | SDKs in 9 languages wrapping `land … --json`, typed errors per exit code; `land advise`, `land status`, `land report`.                                                                                                      | `mao checks select/runs/get/done` operations (CLI, tool, MCP, web), `qadd`, `landq`, `gates.jsonl`; no SDK, no `--json` verdict. |

**Adopt from this page, in order:** (1) a JSON verdict body with stable `why` values and a `fix`/`repro` line — we have
every fact, it is the format that is missing; (2) the wait contract by re-running (ours is a second command); (3) `land
advise` and `land check` behaviours, covered in §3. **Reject:** the SDKs (nine thin wrappers over a CLI we already expose
as operations on every channel), the hosted `land github on` / `runs-on: land` integrations, `land report`.

Doc drift worth knowing: `land check` and `land advise` appear in the CI page and SKILL.md but not in the CLI reference;
SKILL.md still says `cpu=1`, the docs say 2/4/8/16. Treat their docs as authoritative for behaviour, SKILL.md for agent
loop.

## 2. Every feature on those pages

Verdict key: **have** (no work), **adapt** (same idea, our shape), **adopt** (missing, worth taking), **reject** (not for
us). Effort in hours is the whole change including a test, not a plan.

### 2.1 Selection and skipping

| Feature (page)                                                       | What it is                                                                                                                       | Us                                                                                                                                       | Verdict                | Effort |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | ------ |
| Read-set skip per test command ([concepts](https://docs.useland.dev/concepts)) | A command reruns only when a file it read changed; recorded by eBPF for the whole process tree, directory listings and failed lookups included. | `tooling/cache` keys a test file by its closure: recorded modules + traced reads, listings and probes (`tooling/vitest/trace-reads.ts`), signed, shared over R2, `--trust signed`. | **have**, narrower on child processes | — |
| Test memory across branches ([how it works](https://useland.dev/how-it-works)) | A pass earned on any branch is reused for the same reads.                                                                         | Same signed cache, `MAOCODE_CACHE_URL`; `--audit --since 24h` re-derives served passes (land has no audit).                                | **have**               | — |
| Per-file units (`{file}`, `{files}`, `{dir}`) ([.land/tests](https://docs.useland.dev/tests-file)) | Split a suite so one edit reruns one file or folder.                                                                              | One unit = one test file already (`vitest run <file>`), plus a per-file cache.                                                            | **have**, finer      | — |
| Skip granularity limit ([limits](https://docs.useland.dev/limits))    | land cannot skip inside a command: a suite that runs as one command reruns whole.                                                  | We skip per test file, and budget the selection.                                                                                          | **have**, better     | — |
| Function-level carry (SKILL.md; not on these pages)                   | Skeleton hash + executed bodies from V8 coverage narrow a file to functions.                                                       | Nothing (`test-scope` §1 measured it as the only narrowing land has).                                                                     | **gap, unchanged**    | — |
| Read of a child process ([architecture](https://docs.useland.dev/architecture)) | eBPF sees every process, so a spawned tool's reads count.                                                              | The trace sees the test worker only; a child's read is covered by a name mark or the owning package's fallback (`test-select` README).     | **partial**           | 16+    |
| Network use ([limits](https://docs.useland.dev/limits))               | A test that used the network is never carried.                                                                                   | The `unit` project never needs the network; `system` files are never cached at all.                                                       | **have** by construction | —   |

### 2.2 Carried work besides test results

| Feature (page)                                                            | What it is                                                                                                                 | Us                                                                                                                                  | Verdict      | Effort |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------ | ------ |
| Environment built once ([quickstart](https://docs.useland.dev/quickstart), [architecture](https://docs.useland.dev/architecture)) | `setup.sh` runs once as root with the network; its output is a read-only layer mounted in ~20 ms, rebuilt when a file it read changes. | Each gate runs `pnpm install --frozen-lockfile --prefer-offline` from a warm store: p50 1 s, p90 4 s, max 10 s (`landing-speed` §1). | **have** in time, **no** in shape | — |
| Tool caches per tool ([build caches](https://docs.useland.dev/caching))    | tsc/Go/ccache/sccache/mypy/Gradle/docker layers are kept from a passing run, only for a line that is just that tool; dropped after 14 days unused. | `tooling/gate-cache` skips whole gates (regen, typecheck); `tooling/cache` keys typecheck per package; no compiler-cache restore.         | **partial**  | 8      |
| Cache honesty rules ([build caches](https://docs.useland.dev/caching))     | Only a passing run writes; only after a signed record; cold on new deps/toolchain/command; a planted error is refused on a warm cache. | Same invariants: only passes stored, signed entries only, inputs re-hashed after the run, `audit` re-derives.                        | **have**     | —      |
| `keep` a build line's output, `after=NAME` ([.land/tests](https://docs.useland.dev/tests-file), [making checks fast](https://docs.useland.dev/fast)) | A build step's output is kept with deterministic mtimes and seeded into later test units when nothing it read changed. | No kept build artifacts; the test gate orders by import graph (tiers) instead. `catalog-projection` builds Astro twice inside a test. | **no**       | 16     |

### 2.3 Queue, merge and the batch

| Feature (page)                                                            | What it is                                                                                                            | Us                                                                                                                         | Verdict      | Effort |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------ | ------ |
| One call, N branches, one test run ([parallel](https://docs.useland.dev/parallel)) | The merge-and-CI queue avoids one job per PR.                                                                         | Queue takes a FIFO prefix, batch ≤4, one gate on the stack (`tooling/land-queue/landq.sh`, `land-git.sh`).                  | **have**     | —      |
| A refused branch does not block the others                                        | The rest land; the red one comes back with `hitBy`, the other branch it clashes with.                                  | Bisect splits the batch and refuses only what fails alone; `first=<file> <test>` names the failure, not a clashing line.     | **have**, `hitBy` missing | 2 |
| Merges into one repo serialize                                                    | Server-side turn-taking; a moved target re-runs with carried tests.                                                    | One consumer holds `consumer.lock`; a moved main re-gates; the cache carries unchanged files.                               | **have**     | —      |
| Git three-way by default, weave opt-in at the owner                         | Conflicts are exactly git's; entity merge is enabled by the target branch's `.gitattributes`, never by a branch.        | `land-line/classify.sh` resolves known classes (main/line/regen/stamps/Markdown); weave trial is `landing-speed` §4 #7.      | **partial**  | trial 2 + nix |
| Dirty worktree refusal ([errors](https://docs.useland.dev/errors))               | Uncommitted or untracked files refuse the merge: stale work never lands green.                                        | `qadd` refuses empty/wip/conflict commits and ancestors, but not a workspace with uncommitted edits.                        | **partial**  | 1      |
| Subagent = another branch ([parallel](https://docs.useland.dev/parallel))         | Commit the subagent's worktree, include its branch.                                                                   | Exactly our jj-workspace-per-agent model.                                                                                   | **have**     | —      |
| Test guard fixed on the target ([.land/tests file](https://docs.useland.dev/tests-file)) | Every merge reads `.land/tests` from the branch it lands onto, never from a branch being merged: a branch cannot change which tests guard main. | The gate reads the merged tree, so a branch's own vitest config or test edit is what runs; a `toolchain` edit forces the whole project, which is a scope change, not a policy refusal. | **partial** | 4 |
| Serialized push, atomic with proof ([quickstart](https://docs.useland.dev/quickstart)) | The agent pushes the result plus attestations; land never holds push rights.                                      | Lander leaves `_lander`; the queue host pushes fast-forward only after a token/lease check.                                 | **have** (safety), **no** (proof ref) | 8 |
| Deleted/edited tests reported ([introduction](https://docs.useland.dev/), [how it works](https://useland.dev/how-it-works)) | `removed_tests`, `newly_skipped`, `tests_changed` in the verdict and the signed record.                        | Nothing per landing. `tooling/quarantine` handles known flakes, but the verdict never lists test edits, deletions or new skips. | **no** | 2 |

### 2.4 Verdict, diagnostics and test integrity

| Feature (page)                                                              | What it is                                                                                                  | Us                                                                                                                                  | Verdict     | Effort |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------- | ------ |
| Failing test + assertion + culprit ([verdicts](https://docs.useland.dev/verdicts)) | `failing[{test, assert}]`, `hitBy`; culprits from reads or bisection.                                  | Vitest reports file > test; the verdict prints `first=<file> <test>` after main-known-reds filtering and rerun-alone triage.          | **partial** | 1      |
| `repro`: commit + one command ([run locally](https://docs.useland.dev/local))    | The exact merged tree is fetched into your clone, so `git checkout <sha> && <cmd>` shows the failure.   | The gate's `_lander` sha exists on the lander; the verdict does not print it or a command.                                            | **adopt**   | 2      |
| Kept output, `land logs [--run CMD]` ([use from your agent](https://docs.useland.dev/agents)) | 8 KB of output per failing test; a probe runs one command in the failed view, warm for 10 min, your uncommitted fix laid over it, no secrets. | Gate logs live on the lander; a probe means an ssh roundtrip and a worktree checkout by hand.                          | **no**      | 16 (probe), 2 (tail) |
| Failing tests inside a suite summary ([CLI reference](https://docs.useland.dev/cli)) | Parses pytest/vitest/jest/go/cargo summaries for up to 50 failing test names.                          | We run one file per unit, so the file is the unit; a multi-failure file lists only the first.                                         | **partial** | 1      |
| `tests.ran_units` with why, seconds, peak MiB ([verdicts](https://docs.useland.dev/verdicts)) | ≤20 units, each with the read that changed and its cost.                                            | The gate record per step and per shard; per-file seconds in `results.json`; no "why" and no memory.                               | **partial** | 2      |
| `guarding: 3/3` ([verdicts](https://docs.useland.dev/verdicts))                  | How many tests on main pass, so can catch a regression.                                                | Known reds come from main-check's record, but the count is never printed.                                                             | **adopt**   | 1      |
| `untested`: files no test read ([verdicts](https://docs.useland.dev/verdicts))   | Names changed files no test opened. Advice only, never a refusal.                                      | The trace knows every read; nothing computes changed-minus-read.                                                                       | **adopt**   | 2      |
| Flaky: rerun once on the same code, never land a retry ([limits](https://docs.useland.dev/limits), [compare](https://useland.dev/compare)) | A flake refuses, is named, and never becomes a pass.                             | We rerun the failing files alone (up to twice on the least-loaded shard) and **pass the gate** when only flakes remain, recording them in `flakes.txt`. `tooling/quarantine` exists for known flakes. | **deliberate divergence** | — |
| Refusal reasons ([errors](https://docs.useland.dev/errors))                       | Stable `why` values: tests_failed, conflict, collection, dependencies, policy, env, timeout, oom, flaky, dirty, no_plan. | `CONFLICTS`, `HOST_FAILED <why>`, `NO_TIP`, `first=…`, qadd errors; no env/timeout/oom/collection classification.                | **partial** | 2      |
| Every error prints `fix:` and a docs link ([errors](https://docs.useland.dev/errors)) | The next command, always.                                                                          | `qadd` prints the refusal; `landq` prints a reason; no fix line in a verdict.                                                         | **adopt**   | 4      |
| `changes` (files, lines, statuses) ([verdicts](https://docs.useland.dev/verdicts)) | What the landing changes on the target, counted by git.                                                | Available as `jj diff --stat`; not in the verdict.                                                                                    | **adopt**   | 1      |
| `preview`: hosted URL of the landed result ([.land/tests](https://docs.useland.dev/tests-file)) | `preview=PORT`; 30 min, unguessable, only after a landing, billed like a check.                 | No per-landing preview. `mao serve` + `verify-maocode` screenshots are the manual version.                                             | **reject** for the gate, **candidate** product | 24 |

### 2.5 Environment, isolation and the runner image

| Feature (page)                                                            | What it is                                                                                                     | Us                                                                                                                                     | Verdict     | Effort |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ------ |
| Divergent installs caught                                               | `land add` records what already fails on main, so a broken baseline can never be accepted quietly.              | `known_reds` seeded from main-check's record + a main rerun for what the record cannot answer (`landing-speed` §4 #4 shipped).           | **have**, stronger | — |
| Fresh VM per check, offline, unprivileged, fresh HOME/TMPDIR, `CI=true` ([tests](https://docs.useland.dev/tests)) | Nothing leaks between checks or from the runner.                                                                 | Gate runs on shared lander accounts; `tooling/test-leaks` enforces the invariant by test, not by sandbox.                                | **partial** | 24 (Linux) |
| Databases/services started in the command ([services](https://docs.useland.dev/services)) | Install in setup, start per command, fresh namespace; their reads are recorded too.                            | The `system` project starts real processes; nothing per-unit.                                                                          | **reject** (no need) | — |
| Network lines always run, never carried ([services](https://docs.useland.dev/services)) | `;; network` packages the exception.                                                                     | `system` files are never cached, which is the same rule one project up.                                                                 | **have**    | —      |
| Secrets per line, OIDC/secret-store refs ([secrets](https://docs.useland.dev/secrets)) | Values on stdin, masked, never to a probe or a local run.                                               | The gate needs no secrets; ssh aliases live in `lander.conf` and cache credentials in env, which is the trust boundary already.                          | **reject**  | —      |
| Docker/compose/testcontainers per command ([services](https://docs.useland.dev/services)) | Rootless podman answers the Docker API, fresh per command; `docker build` lines keep their layer cache.  | Our `system` tests use the host's Docker; no per-check daemon.                                                                          | **reject**  | —      |
| `cpu=N` / `mem=G` per line ([making checks fast](https://docs.useland.dev/fast)) | Size a line; 4 vCPU default.                                                                           | Two fixed landers, shard by duration across hosts (`tooling/land-shard/shard-unit.sh`), `--maxWorkers`.                                 | **adapt**   | 4      |
| GPU only on your own runner ([limits](https://docs.useland.dev/limits), [self-hosting](https://docs.useland.dev/self-hosted)) | `gpu=t4` and a KVM runner with the card.                                                       | No GPU work.                                                                                                                            | **reject**  | —      |
| Linux only ([limits](https://docs.useland.dev/limits))                     | Checks run on Linux; a Mac can only `--local`.                                                                  | We need the Mac lander for TUI frames, which land cannot do.                                                                            | **have** (better) | —   |

### 2.6 Proof and trust

| Feature (page)                                                                 | What it is                                                                                             | Us                                                                                                                    | Verdict    | Effort |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- | ---------- | ------ |
| Signed attestation per landing in `refs/land/attestations` ([verify](https://docs.useland.dev/verify)) | The exact tree and its passing tests, signed by a key land holds; travels with the push.  | The signed result cache proves a check ran on exact inputs, and the queue host proves fast-forward; no per-landing artifact. | **reject** | 16 |
| `land verify` offline, pinned keys, `--protected`, `--policy`                  | Anyone can check main without trusting the server or the repo's keys.                                   | No third party to convince: one owner, self-hosted fleet, `--trust signed` for cache reads.                             | **reject** | —      |
| Two planes (data/control), signer on your machine ([architecture](https://docs.useland.dev/architecture), [self-hosting](https://docs.useland.dev/self-hosted)) | Code, engine and signing key stay on your own host; the cloud keeps accounts. | We are already a single self-hosted fleet: queue host + landers + R2 cache. No SaaS split to copy.                     | **reject** | —      |
| `+owner-runner` signature ([self-hosting](https://docs.useland.dev/self-hosted)) | A result from your own runner is signed and marked.                                                   | Our gate records are private; owner runners are the only runners.                                                       | **reject** | —      |

### 2.7 Integrations and operations

| Feature (page)                                                                | What it is                                                                        | Us                                                                                          | Verdict | Effort |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------- | ------ |
| `land github on` required PR check ([quickstart](https://docs.useland.dev/quickstart)) | Every PR runs `.land/tests`, no CI job of yours.                       | CircleCI + the fleet queue (`tooling/ci-circleci`); no GitHub PR gate.                       | **reject** | — |
| `runs-on: land` GitHub Actions runners ([runners](https://docs.useland.dev/runners)) | Swap one line; jobs run on their microVMs, no skipping.                | Not our CI provider; our landers run the gate, not arbitrary workflow jobs.                  | **reject** | — |
| `land-action` on GitHub/GitLab runners ([github-action](https://docs.useland.dev/github-action)) | The recorder without an account, carrying tests from main's green run. | The same idea as our cache; our CI runs the full suite on main, not a carried action.        | **reject** | — |
| `LAND_TOKEN`, scoped per repo ([land from CI](https://docs.useland.dev/ci))    | Per-repo token, revocable, cannot add repos or change policy.                     | Landers use ssh keys in config; the fleet's trust boundary is the operator's.                | **reject** | — |
| `land check` on uncommitted work whose passes carry ([land from CI](https://docs.useland.dev/ci)) | Pre-PR check, recorded against reads, so the merge reruns less. | `qadd` precheck covers the static steps only; a test check would warm the cache (see §3 #1). | **adopt** | 4–6 |
| OpenTelemetry spans per phase and test ([CLI reference](https://docs.useland.dev/cli)) | `land.why`, `land.seconds`, `land.cpu_s`, `land.mem_mib`, carried counts.  | Operation spans + `gates.jsonl` + `landq stats`; no per-test `why`/memory.                    | **partial** | 3 |
| `land advise` ([SKILL.md](https://useland.dev/SKILL.md))                       | Shared files that trigger the most reruns.                                        | Done by hand in `landing-speed` §1; never shipped.                                           | **adopt** | 2–3 |
| `land status`, dashboard ([CLI reference](https://docs.useland.dev/cli))       | This month's usage, recent merges, a per-check core chart.                        | `landq.sh status --json`, `gates.jsonl`, `landq.sh stats`.                                   | **have** | — |
| `land report` ([SKILL.md](https://useland.dev/SKILL.md))                       | File a bug with title/body.                                                       | Not needed.                                                                                 | **reject** | — |
| `--fresh` nightly unskipped run ([SKILL.md](https://useland.dev/SKILL.md))     | Run everything to refresh records.                                                | main-check runs the whole unit project after every push.                                     | **have** | — |

### 2.8 Limits, rules and cost model we should not copy

| Feature (page)                                                       | Why not                                                                                                                              |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 1,000 repositories, 400-char commands ([limits](https://docs.useland.dev/limits)) | Hosted-SaaS envelopes; our commands are scripts.                                                                         |
| Fixed ~1 s per check ([limits](https://docs.useland.dev/limits))      | Equal to our install step; nothing to do.                                                                                            |
| `setup.sh` rebuild reruns everything ([limits](https://docs.useland.dev/limits)) | We already force `toolchain` on lockfile/tool edits (`plugins/project-checks/src/test-select.ts`).                       |
| Pay per vCPU-minute, 500 free minutes ([pricing](https://docs.useland.dev/pricing)) | Their business model; irrelevant to a private fleet.                                                                     |
| Recipes and `land add --dry-run` suggestions ([recipes](https://docs.useland.dev/recipes)) | A new-language onboarding feature; our declared checks are the project's own.                                     |
| `land merge --local` ([run locally](https://docs.useland.dev/local))  | Two-thirds have a local analogue (`node --run check`, `test:select --run`, `precheck.sh`); one gate-shaped command is not worth two implementations (AGENTS.md 15). |

## 3. The levers that cut wall time or refusals

Ranked by the evidence we already have. Numbers without a source are labelled a guess.

1. **Catch test and typecheck refusals before the queue, not in it.** 30 of 56 gates refused in 12 h (`landing-speed` §1):
   tests 12, lint 7, regen 4, map 3, fmt 3, typecheck 1. `qadd`'s precheck (fmt, regen, map, features, lint) covers 17 of
   those 30 today; the remaining 13 are the slowest refusals because the test step is the gate's wall time. land's `land
   check` is the same loop with the passes recorded, and our signed cache already carries anything a precheck runs — so
   this is a mechanism we have, pointed at two steps we left out. Estimated gain: the gate's refusal rate falls from ~54 %
   to near zero on lines that precheck green, and a refusal costs ~2–8 min of precheck instead of a 7–21 min landing slot.
   ⚠ Split of refused gate-seconds is unmeasured (test step is 380–608 s of a 426–681 s gate, so tests are most of it).
2. **Give a refusal a runnable repro and its output.** land's `repro` is a commit plus one command and `land logs` holds
   the 8 KB the verdict truncates. Every refusal today costs a helper roundtrip to the lander and a hand-built checkout;
   the gate already has the sha and the test id. This does not change the gate's clock; it changes how fast a line comes
   back green, which is the refusal rate's other half.
3. **Stop the static checks competing with the test run.** p90 typecheck 194 s, lint 202 s, regen 207 s against p50
   67/76/69 s: the p90 is load from the test step on the same host (`landing-speed` §1). land's architecture names the
   principle (each check in its own machine, sized on its own) but their fix is fan-out; ours is one line — run the static
   steps on the other lander or under `nice`. Estimated gain: gate p90 781 s → ~600 s. Effort 1 h, needs a both-landers
   deploy.
4. **Name the files that force reruns (`land advise`).** The kernel entry selects 1,668 files, `threads/replay-index` 724,
   any `.md` outside plans/research 623 (`landing-speed` §1). The generic-`.md` fix is queued; the kernel/plugin-loader
   fan-out is the remaining one, and lazy plugin boot is a "days" change (`landing-speed` §4 #8). `test-select --advise`
   is the cheap half: rank changed-test cost by shared file so the next cut targets the actual fan-out instead of a hunch.
5. **Name what no test read (`untested`) and what a branch did to tests (test lock).** Both are fields over data we
   already have: the trace's read set and the stack's diff against main. Evidence that escapes happen: `mao fleet drain`
   landed with no recorded edge to `apps/cli/test/contract.test.ts` and main went red (`test-select` README, 2026-12-01).
   `untested` would have named it at the gate; land's verdict does, and refuses nothing. That is the right shape: naming
   the file turns a main-red into a decision someone makes before the push, without adding a refusal.

## 4. Top five to adopt, ranked by gain per hour

| #   | Change                                                                                                            | Land feature                         | Gain                                                                            | Effort | First test                                                                                             |
| --- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------ |
| 1   | Extend `qadd`'s precheck to typecheck + the budgeted test selection, so a queued line is green on every gate step and the signed cache carries the passes into the landing gate. | `land check` + test memory (`docs/ci`, concepts) | ~13 of 30 refusals move off the gate, the slowest ones; a refused line no longer takes a landing slot. | 4–6 h  | A stub lander where the selected test file is red: `qadd` refuses with the file, the queue stays untouched; on green, the landing gate's cache plan lists the prechecked files as hits (open question 2). |
| 2   | A `repro` line and the failing output tail in every refusal: `repro <sha> <command>` plus the last 40 lines of the unit log, and the same in `landq.sh status --json`. | `repro`, `land logs` (`verdicts`, `local`) | No helper roundtrip and no hand-built checkout per refusal; a fix starts in one command. | 2 h    | A stub gate failing one file prints a command that, run in the lander clone, reproduces exactly that failure. |
| 3   | Move typecheck, lint and regen off the test host's cores (other lander, or `nice` + a worker cap while tests run). | isolated check per machine, `cpu=N` (`architecture`, `fast`) | p90 static 194–207 s → ≤90 s, so the gate's p90 stops being the test step plus contention. | 1 h    | Two gates in a row on the same host: the test step's wall time does not move when typecheck/lint run beside it. |
| 4   | `test-select --advise`: rank files by how many selected test files read them, and print the cost that buys a rerun; feed it into the lazy-plugin-boot decision. | `land advise` (`SKILL.md`)            | Names the next selection cut with a number instead of a hunch (1,668-file kernel edit, 623-file `.md` mark). | 2–3 h  | On main's record, the kernel entry and `members-builtin` top the list, and a docs-only edit selects none of them. |
| 5   | `untested` and test-lock fields in the verdict: changed files no selected test read, removed/added/edited test files, new skips. | `untested`, `removed_tests`/`tests_changed` (`verdicts`) | Catches the class of escape that landed `mao fleet drain`; a reviewer sees a weakened test without reading the diff. | 2–3 h  | Plant a change to a file only `apps/cli/test/contract.test.ts` covers with the table-readers rule removed: the verdict names it `untested`. |

Deliberately not in the five: the signed attestation and `land verify` (no third party to convince, 16 h), kept build
outputs (`keep`/`after=`; our gates build little, and the 296 s Astro test is better moved to `system`), the 9 SDKs, the
GitHub integrations, and the warm `--run` probe (16 h for a convenience our helpers already have over ssh).

## 5. Open questions

1. The refused gate-seconds split: how much of the 16,055 s went to test-step refusals? Needed before claiming #1's gain.
2. Does a precheck run store passes today? The lander's cache env is on, so it should; nobody has checked a precheck →
   gate cache-hit pair. #1 assumes yes.
3. How often does a branch edit a test file? That decides whether #5's test lock costs a refusal per day or per week.
4. The `hitBy` shape: our bisect names the first failing line, not the line it clashes with. Worth copying only if a
   council finds batch attribution worth the reads-based reasoning land uses.
5. Whether the owner wants a per-landing signed record at all. It is cheap to produce (the gate record exists); the cost
   is a key, a ref and a push step, and it buys nothing inside one owner's fleet.
