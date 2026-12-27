---
work: plan
id: r3b7d92a
workstream: rcjhw814
short: LandReuse
audience: internal
---
# When may a landing skip a test?

Owner ask `t3y0mz06` (2026-12-25): work out how Land (useland.dev) decides which tests may be skipped, compare it with ours, and design
our own version. **Every proposal here is `CANDIDATE`**, except that steps 1 and 2 may start (orchestrator, 2026-12-25; the owner may veto),
built by the thread that owns test selection.

**Answer.** Land's rule is: reuse a green result when everything the test read last time is unchanged, and run the test in every other
case. We already have most of that rule in the signed pass cache (`tooling/cache`). Copying Land's recorder is not the first thing to do,
for two reasons:

1. At least six of our ten known misses were tests we **had picked and then cut** to stay within the time limit. No recorder repairs
   those. The gate has to say that a required test did not run.
2. Our recordings are not ready to carry the rule. Among the 230 unit files whose recording says whether it is complete, 106 (46 %) say
   "something was not seen", and they hold 70 % of the test time. The other 3,277 recordings are older and do not say.

So: first make a cut test visible, then run the stricter rule beside today's selection without letting it decide, then record child
processes, and only then let it remove tests.

How to read the claims: **proven** = the named source or our code says it; **measured** = a number from data we read or a command we ran;
**guessed** = reasoning, nobody has shown it yet.

## Land's rules next to ours

Proven, unless a cell says unknown. Land's service is closed: "Land" here is what its public pages, its MIT repositories and its proof say,
not something we watched it do. Page names are pages of useland.dev; "model" is
[CarrySound.antt](https://github.com/Ataraxy-Labs/shipbench/blob/main/proof/src/CarrySound.antt) in ShipBench. Ours is read at `a4f83a08`:
the READMEs of `tooling/test-select`, `tooling/cache` and `tooling/land-queue`, and `tooling/vitest/trace-reads.ts`.

| Rule | Land | Ours | Ours is |
| --- | --- | --- | --- |
| Unit | One command, or one per test file with `{file}` (docs-fast). It never picks single tests inside a command (docs-limits). | One Vitest file. `system` files are never picked by selection. | Same for unit files, weaker for `system` |
| File content | Every file and installed package the command read must be byte for byte the same (land-action). Recorded in the kernel. Unknown: how environment variables are captured. | Loaded modules, files read and git's executable bit. Installed packages count through the lockfile only. Since `86d0c07b898` a test that read outside the checkout keeps no pass. | Stricter outside the checkout: it runs again |
| Folder listing | The listing must be the same (land-action). Unknown: whether order or subfolders count. | Names in each listed folder, all paths below for a recursive one. Folder globs that Vite expands in its main process are handled by a separate rule. | Same, with one guess |
| Missing path | A file that appears counts as a change (land-action); the model gives an absent path its own value. | Each path asked for is recorded as existing or not. | Same |
| Metadata | Nothing in the model for size, time or permission. Unknown in the product. | Executable bit only; no times, no "permission denied". | Unknown on both sides |
| Always runs | No green run yet; any read changed; it failed last time; it failed differently on the same files; the recorder could not see everything (land-action). The model adds: root, network, git state and processes still running. Yet tests can reach the internet (security). Unknown: how each is detected. | No record; toolchain change; pass older than 3 days; red on the same inputs. Child process, worker or bundler: the cache uses the whole tree as input, the selection falls back to searching for names. Network and clock are not noticed. | Stronger on age, weaker on network and children |
| Who writes | Only main's own run. A pull request reads main's record, never writes it (land-action). The model accepts a record with no writer. | Ed25519 signature from a listed key, from a frozen install. A run of unchecked code cannot sign. | Same or stronger |
| Flaky tests | Runs a failure again on the same code to name it flaky, still refuses, never reuses it, no quarantine (docs-limits). | A retried pass is never stored; a red ends earlier passes; quarantine with an owner and 14 days. | Different choice |
| Build steps | A `keep` command is reused like a test and its output restored (docs-fast). Unknown: whether the restored files are checked. | Typecheck per package, web and CLI bundles as signed files checked by hash. | Same |
| Merge queue | Merges all waiting branches, tests the result once, reruns the failing test alone to find the branch, lands the rest with one atomic push (docs-parallel). | Batches, one push per batch; on red it splits the batch or names a suspect. **A test that does not fit the time is left to a check after the push, and that check is on hold until 31 January (its owner, 2026-12-25): nobody runs it now.** | Weaker: we can land before a picked test ran |
| Single functions | On supported JS/TS runners a test depends on the functions it called; otherwise on the whole file (how-it-works). | Built, measured and rejected on 2026-12-24: over three landings it changed no caught red, saved 0 to 3 % of test time and cost 1 GB and 4 s on a 4.5 s file. | Left out on purpose |
| Signed record | Names the exact tree, removed commands and changed test files; checked offline with `land verify` (how-it-works). The security page says an edit inside a test file is not marked: the two pages disagree. | Signed passes and gate logs, no single record per landing. | Missing |

## Every way we can skip a test wrongly today

**Known: they happened.** Repairs marked "queued" were not on main when the selection's owner wrote the list on 2026-12-25. That list and
the last row, reported the same day, are the test for any design: 10 misses and 8 cases of too many tests.

| What happened | Small example | Picked, then cut? | State |
| --- | --- | --- | --- |
| Link without an import | `028eaecdad6f` adds an operation to a phase; two doctor tests list that phase and import nothing new | No | Queued |
| Reader cut for time | `dbf7db9f90b0` adds a setting; `remote-b1.test.ts` compares the printed list of all settings; red on main | Yes | Open `v6hq3twn` |
| Check longer than the cap | `8becacf1afa5` adds a screen without its picture; the check needs more than the gate's 120 s | Yes | Open `s7cnpq4k` |
| The edited test itself is too long | `e0655357ff2d` edits `reading-kept.system.test.ts`: 508 s against a limit of 300 s | Yes | Open `y4mdk7wq` |
| New file in a globbed folder | A new plugin's `ui-metadata.ts` changes three panel tests; no test had loaded that folder | No | Queued `3beb854e58ef` |
| Direct test sorted as a distant one | Landing 3890 cut two tests that import the change | Yes | Queued `0cf91a65ea04` |
| The budget did not know the reason | Landing 3913 cut `w1.test.ts`, found by a rule the budget had no place for | Yes | Queued `6b6ba28448b1` |
| Script started as a process | A test runs a changed `.sh` or `.py`; it was not counted as a direct test | Not clear | Queued `12165f2359f8` |
| Program named here, started there | One module holds `'worker.ts'`, another starts it; names are followed for `.sh` and `.py` only | No | Open `m4xk8bzn` |
| New check inside an existing contribution | Landing `b43f0e77635d`; the CLI doctor test was linked, then cut; red on main | Yes | Reported by the selection's owner |

**Proven on a small test repository, repaired since.** Both gave a stored green to a test that fails when it runs again (2026-12-25). Both
are repaired by `86d0c07b898`, on main since 2026-12-26 04:01, which also ended every older pass. No real test file is known to have been
skipped wrongly this way.

- **Outside the checkout.** The recorder dropped every path there, so a pass outlived an edit. Now such a test keeps no pass; one that only
  asked whether a path exists is keyed by the answer.
- **Language.** `LANG` was in no key. Now `LANG`, `LANGUAGE` and `LC_*` are.

**Seen in the code, no miss known.** Each comes from reading the rules above; none was reproduced.

- **Unlisted variable.** The key holds `NOTRECODE_*`, `CI`, `NODE_OPTIONS`, `NODE_ENV`, `TZ` and the language. A test that depends on another
  variable keeps its old pass.
- **Git state.** A test asks git for the current commit through a child process. That state differs in every checkout and is no tracked file,
  so even the whole-tree key does not hold it.
- **Network, clock, chance.** A test calls a service or compares with today's date. Nothing notes it; the pass lives up to 3 days.
- **Shared worker.** Test A reads `list.json` through a package that keeps it; test B uses the kept value. The read can be charged to A only,
  and an edit of `list.json` then leaves B out.
- **Patched package.** Someone edits a file under `node_modules` in the gate's own checkout. The lockfile is the same, so is the key.
- **Another platform.** A pass wrong on macOS alone can stand up to 3 days when Linux answered the check on main.
- **Short-lived file.** An ignored file is made and removed by another process during the run. The cache README names this limit.

**Guessed, to be tried first in the shadow run.** An old recording after a rename; a path that was "permission denied" and becomes
readable; a test that compares file times; a gate share that dies and is still counted as run; a test file deleted by the change, which
nothing then misses. Land shows removed commands for the last one.

A linked file was on this list and is off it: the raw recording holds only the link, but the selection and the cache both look up a
tracked link's target.

## What the 50 published replays show

Measured from ShipBench's JSON: 2,500 commits, 20 without any test left out, each commit counted once.

| Commits | How many | Median share of tests run | Ran everything |
| --- | --- | --- | --- |
| All | 2,480 | 33.3 % | 603 |
| Changed a package manifest | 573 | 100 % | 431 |
| Changed no manifest | 1,907 | 15 % | 172 |
| Ten files or more | 337 | 95 % | not counted |
| One file | 628 | 1.7 % | 138 |

- **What still runs much:** dependency changes, wide changes, and projects where most tests load the same core. Without manifest changes the
  median is still 95 % for redux-toolkit, 79 % for h3, 76 % for excalidraw and 49 % over the Rust projects. That a shared core is the cause is guessed.
  This matters for us: many of our tests start the same kernel and plugins.
- **Where Land is slower:** 3 of the 30 projects marked as running the same tests as their own CI: ruff 452.5 s against 176 s, t3code 136.3
  against 88, cheerio 26.3 against 18. The median of the 30 is 2.9 times faster. The machines differ and waiting time is left out, so this
  does not say how much comes from skipping.
- **Skipping is not the same as speed:** one axios commit ran 3 of 78 tests and still took 73.6 s.
- **"0 of 506 planted bugs missed"** is Land's own statement, in a post and the proof's README. We found no list of the bugs, how they were made, in
  which projects, or how a miss was decided. If the 506 were a fair random sample, zero misses would allow a true miss rate up to about 0.6 %
  (95 % confidence). It says nothing on kinds of change that were not planted (new files, configuration, child programs, two branches that only
  fail together), and nothing on our repository.

## What Land's proof shows

Read line by line; we did not run the checker. Its README reports 43 declarations, no axioms, accepted by both kernels.

- **It proves a small step.** If every read is unchanged, the old result still holds. But `carry_sound` takes as a given (`det`) that every tree
  that agrees on the recorded paths gives the same result. That given carries all the weight: it already says the recording is complete, the
  test is deterministic, and nothing outside the files matters. The README admits the first part ("Honest Trust Boundary") and not the other two.
- **Clock, network and machine cannot appear.** A test is modelled as a function of the file tree alone.
- **The product is not checked against it.** The model is a hand-written copy of rules from closed Rust code.
- **One sentence in the README is too broad.** A flaky mark goes away only when *every* clean pass had read the changed path, not when "any" read changes.

**Rattle for our rule: not now** (`CANDIDATE`). Our misses come from reads nobody saw and from tests cut for time, and a proof would take both as
given. Property tests give most of the value: generate small trees, recordings and time limits, and compare the real rule with a
20-line version that is obviously right. A proof becomes worth it if the rule stops changing and starts deciding landings alone.

## What a recorder can see

Measured by the recorder's thread on tiny examples, 22 planted changes that each should turn a test red:

| Way of recording | Missed of 22 | Cost |
| --- | --- | --- |
| Our present recording alone | 7 | Already paid |
| Ours, with "a child ran = unknown" | 1 (the linked file above) | Already paid |
| Library preload on Linux | 6 | Not compared |
| `strace` on files and folders, Linux, no root | 0 | 31 to 46 ms more per small Node command (with its filter); 47 to 71 ms without |

The same thread then ran real Vitest under `strace` on Linux, one test file per process, without network: 31 faults, none skipped wrongly so
far. Child programs, a new `config.ts` and new files in globbed folders were all seen, and a lost, cut or old log ended as "run". With two
test files in one worker nobody can say which of them made a read, so such a run counts as unknown. The cost on real test files is still
being measured, and none of this proves completeness.

Running the whole suite under Land's own recorder stays rejected ([TS30](../15-inspiration.md)): in November each Vitest start read all test
files, so any test edit would rerun everything. Today `vitest run <file>` opens one test file; `vitest related` still opens thousands. Start-up reads must not be subtracted for everyone either: `config-inputs.test.ts` reads them on purpose.

**How many files are unknown today** (measured on the landers' recording as copied on 2026-12-25):

| Unit files | Files | Test time |
| --- | --- | --- |
| Recording says complete | 124 | 105 s |
| Recording says incomplete | 106 | 250 s |
| Older recording, does not say | 3,277 | 8,036 s |

The 230 that say are the ones gates picked since 2026-12-24, not a random sample. If the rest look the same, reuse without seeing child
processes can save at most about 30 % of unit test time.

## Steps

Each is `CANDIDATE`, useful alone, and stops there if its number is bad.

- [ ] **1. No silent cut.** The gate's verdict line says how many picked tests were cut and names them, and those run first on main after the push. Today it counts them and names three; cut `system` tests are only counted, and the run after the push waits for the hold on main-check to be lifted. The time limit stays (5 to 10 minutes, 15 at most) and a cut test does not block the landing. *Gain:* the six known cut cases become visible at once. *Risk:* such a red still reaches main, but is found first. *Proof:* replay the six cases; drop a share and hit the time limit in a test, and see each cut file named and then run first ^qf4n8wzt state:open owner:agent #internal
- [x] **2. Shadow rule.** Write down, beside each gate, what the strict rule would skip: a trusted green pass, a complete recording, every content, listing, missing path, link, tool version and variable the same. Missing, old or incomplete means run. **Correction: the gates already skip on this rule; removing picks is not built.** The check of 30 landings found no wrong skip, see the results below. *Gain:* the real number of tests and seconds saved, without risk. *Proof:* all 18 known cases and at least 200 gates; **one red it would have skipped stops the plan** ^h7c2xv9m state:built owner:agent #internal
- [ ] **3. Record child processes.** In the recording run on main (Linux), not in gates, trace the files marked incomplete with `strace`, and note network use and reads outside the checkout: those files always run. *Gain:* raises the 30 % ceiling; replaces name guesses. *Risk:* lost events and a slower recording run. *Proof:* the recorder's 22 changes, plus dropped events on purpose: each must turn into "unknown" ^k3p9sd6j state:open owner:agent #internal
- [ ] **4. Let it remove guesses only.** For a file with a complete recording, drop picks that rest on a name match alone; keep every import and read. Then reuse passes for those files. *Gain:* the picks behind the cases of too many tests (up to 1,090 in one gate). *Risk:* a wrong skip. *Proof:* the planted bugs below, zero misses; run one in 50 skipped tests anyway, and switch off at the first that is red ^w8t5rb2g state:open owner:agent #internal
- [ ] **5. One signed record per landing**, only if someone needs to check a landing without our logs: exact tree, tests run, reused, left out and removed. *Gain:* a removed test can no longer go unnoticed. *Risk:* a record reused after a rebase. *Proof:* change the tree, a result or the list, and see it refused ^n6y4jq7c state:open owner:agent #internal

**The 18 known cases against these steps.** On paper only; step 2 has to show it on the real commits.

| Known case | Answered by | Left open |
| --- | --- | --- |
| Six picked tests cut for time | Step 1 | The time itself: a 508 s file still needs its own run |
| New file in a globbed folder | Step 2, with the glob's folders as declared inputs | Nothing on paper |
| Changed script; program named here, started there | Step 2 (a child ran = unknown = run), exact in step 3 | Nothing on paper |
| Operation added to a phase | Step 2, if the test loaded the changed module | Not checked whether it did |
| Too many: five kinds of false name match (`main.ts`, `features.json`, documents, text between strings, small words) | Step 4, for files with a complete recording | Files with children, until step 3 |
| Too many: modules only an earlier test loaded | One test file per process while recording | What that costs |
| Too many: a manifest's `extends`; the runner's setup files | **Not answered.** Every test did read them, so the strict rule runs them all | The selection's own queued repairs |

**Step 2, results so far (orchestrator, 2026-12-27; the owner may veto).**

*Correction.* The gates already skip on this rule: a picked test with a valid stored pass and unchanged inputs is not run again
(`tooling/cache`, AGENTS.md Toolchain 11). So step 2 describes a rule that is on, not a shadow. The further step, letting the rule remove
picks (step 4), is **not built**.

*Known cases.* Each was run once on m1, unchanged version first, with the tool of main `5f567642cd7b`. "Skip" is what the rule would do on the changed version.

| Known case | Skip? | Why |
| --- | --- | --- |
| 1 operation added to a phase; 2 recorded output of all settings; 8 changed script; 18 doctor | no | never stored: a child process or native module ran |
| 3 scene without picture; 4 reading-kept | not covered | system tests |
| 5 new plugin with panel metadata | no | the tests walk the whole tree, which has new files |
| 6 landing 3890; 7 landing 3913 | no | files they read changed; one test of 6 was never stored |
| 9 program named here, started there | unknown | the exact form cannot be rebuilt; the nearest one is never stored |
| 10, 13 picked needlessly | no | never stored |
| 11, 14, 15 picked needlessly | no | a manifest or barrel they read changed |
| 12, 16 picked needlessly | **yes**, wanted | no input changed, and the test was green |
| 17 picked needlessly | unknown | not run |

*Gates.* In 215 gates on m1 since 2026-12-26 04:01, unit files only: 18,503 of 94,978 picks (19 %) were skipped. Of 89 red files in 66
versions none would have been skipped. The recorded test time saved per gate with a skip is 30 s in the middle and 64 s on average; on the
clock about a quarter of that (calculated for 4 workers).

*Decision.* The gates keep skipping as they do today, because no wrong skip was found in
these 215 gates, which all ran after the repair of the two proven ones above. Removing picks waits for one more check: for the next
30 landings with a skip, the skipped files (at most 100 per landing, a random sample above that) run once by name on another host, on the
revision the gate tested. Red on m1 too, with a valid stored pass, is a wrong skip: the store then stops serving that kind of file until the
cause is fixed. Red only on the other host is looked into first, because an input the key lacks (a variable, a file outside the checkout)
shows up the same way; only without such a cause is it listed apart as a difference between hosts.

*The 30 landings (2026-12-27, 04:58 to 09:20).* **1,174 file runs on another Linux host, all green: no wrong skip and no difference between
hosts.** These gates skipped 1,313 files; 139 of one landing were left out by the limit of 100, and every landing could be checked. Four more
landings in that time skipped nothing. What this does not show:

- 1,053 of the runs are guards, which nearly every gate skips again. Only 121 runs are ordinary unit files (91 different ones), 172 different
  files in all. So the check says much about guards and little about the rest.
- A skipped file was run on Linux, while its stored pass came from macOS.
- Time and system tests are not covered.

The skips saved at least 504 s of recorded test time over the 30 gates, 9 s in the middle one and 164 s in the largest; 106 of the 1,313
skips have no recorded time and count as zero.

**How step 4 plants bugs.** Take real landings. In a scratch checkout, run the named tests without cache and see green, plant one fault in the
changed code, and see which tests turn red. Then ask the rule. A red test it would skip is a miss. Count apart: never picked, wrongly reused,
cut, no result. A fault that turns nothing red says nothing and is not counted as a success. Kinds to cover: changed code, a new file in a globbed folder,
a new `config.ts` that hides `config.js`, a deleted file, a setting, a link, a child program, a removed test, and two branches that fail
only together. Zero misses in 300 independent faults allows a true rate of up to 1 %; the number goes in the result. The kill map of
[TS31](../15-inspiration.md) can supply the faults.

**Not part of this:** reuse for `system` files, functions instead of files, and a model that predicts failures. A prediction may order optional tests, never drop one.

## What the reviewers said

One round, read only, on a neutral description of the rule. Two of three seats answered: Opus and Astra. DeepSeek Flash failed twice on a spent
allowance, so the council is incomplete. Both approved with changes, and both named Bazel's isolated test actions as the best existing example.

- **Opus:** a new broken `config.ts` hides the `config.js` that was read before. So failed lookups count as inputs (step 2), tests are listed from both the old and the new tree, and an optional test that was cut is shown as "not run" (step 1).
- **Astra:** a test that finds its dependencies while running can have a valid signature and still miss a new one. So an incomplete recording means run, whatever the signature says; and correctness and time limit are two separate answers.

The selection's owner agreed on "unknown = run" with two conditions, both taken over: the time limit must stay visible (step 1), and the
rule starts in the shadow (step 2).
