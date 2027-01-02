# Plugin merge: how often a person's change survives the author's update

`plugins/edit.incoming` and `plugins.edit.integrate` (`plans/work/plugin-source.md`, step 4) keep a person's change of an
installed plugin and merge the author's newer version into it with `Incoming.mergeTrees`
(`plugins/plugin-manager/src/incoming.ts`). This bench measures that merge on this repository's own plugin histories
instead of on invented files: it takes real plugin commits as the person's change, puts each one beside the plugin as it
stood 1, 5 and 20 commits later, and counts how often the merge holds exactly the tree the history really had.

```sh
node verification/bench/plugin-merge/run.ts                                  # 60 jobs per K on main@origin
node verification/bench/plugin-merge/run.ts --jobs 200 --at 453a7ecc13ce    # the numbers below, on that revision
node verification/bench/plugin-merge/run.ts --plugins runs --ks 1 --jobs 5   # a quick look
```

Every output line is one job and one summary line per K, so a number here can be traced back to a commit pair. It also
prints the revision it read and each plugin's commit count, because the sample moves with `main@origin`; `--at` pins it.
Run it from a jj workspace (that is the repository it reads), or name one with `--repo <path>`.

## What one job is

- **Histories**: the six plugins with the most commits under `plugins/<id>/src` on `main@origin` — threads 1080,
  plugin-manager 847, agent-loop 763, agent-runtimes 640, ai-accounts 478, runs 430 at the revision below. Their commits
  that change `plugins/<id>/src`, oldest first, are read with `jj log` / `jj file show` and `--ignore-working-copy`
  (never git, never a checkout).
- **The person's change**: one of those commits `C`, taken as it was applied to its parent `P`: `base` is the plugin's
  `src` tree at `P`, `edited` is the tree at `C`.
- **The author's version**: the plugin's tree `K` commits further on, with `C`'s own change reversed back out of it —
  the state of a line that never received `C`, which is how the earlier replay at 60e5fa3f simulated two people who
  worked apart. The reversal is `Incoming.mergeTrees` run the other way (base `C`, sides the later tree and `P`); where a
  later commit rewrote the same lines, it refuses, the job is skipped and counted.
- **The merge**: `Incoming.mergeTrees({ base, edited, author })`, imported from the manager itself, on trees held in
  memory. No file is written, no plugin is loaded, nothing is installed.
- **Sampling**: `K` in {1, 5, 20}; a fixed seed (`7 217 551`) picks the jobs out of every position that has `K` later
  commits, capped by `--jobs`. The same seed and revision give the same jobs.

## The numbers

2027-01-02, `main@origin` at `453a7ecc13ce`, 200 jobs per K (600 jobs), seed `7 217 551`. Apple M4, 10 cores, 24 GB,
macOS, Node 24.22.3, jj 0.48.0, one process, no other load of note. 173 s.

| K   | jobs | clean | conflict | skipped | equal to the history | differs |
| --- | ---- | ----- | -------- | ------- | -------------------- | ------- |
| 1   | 200  | 178   | 0        | 22      | 176                  | 2       |
| 5   | 200  | 136   | 0        | 64      | 135                  | 1       |
| 20  | 200  | 112   | 0        | 88      | 112                  | 0       |

The default sample of 60 jobs per K on the same revision, 42 s: clean 50, 38, 38; conflict 0 everywhere; skipped 10, 22,
22; equal 49, 38, 38; differs 1, 0, 0.

"Clean" is the merge holding no conflict. "Equal" is what it holds being byte-for-byte the tree the history really had
`K` commits later — the person's change and the author's own commits together, which is where the plugin ended up.

1. **The merge reaches about as far as the old replay's patch check, and lands on the real outcome when it does.** The
   earlier replay at 60e5fa3f cleared 265 of 320, 218 of 309 and 140 of 289 three-way file merges (83 %, 71 %, 48 %).
   Here 176 of 200, 135 of 200 and 112 of 200 jobs end as the tree the history had (88 %, 68 %, 56 %), and every clean
   merge but three reproduces that tree exactly. The counts are not the same measurement — the old one asked for "no
   textual conflict", this one asks for the history's own result — so read the two as the same order, not as a delta.
2. **A skipped job is not a hidden clean merge.** All 174 skipped jobs of the 200-job run conflict as well once the
   author's tree is built leniently (the author keeps their own later version of the files the strict reversal refused):
   174 of 174. A skip therefore means the author rewrote the very lines the person changed — the pair a person has to
   look at — which is why the conflict column is empty: the reversal emits those jobs before the merge can.
3. **The three differs cases are the merge keeping the person's work over an author who undid it.** `runs` at K 1
   (commit 124 of 430) and `agent-loop` at K 5 (commit 188 of 763) are a change that added `runsHandover` and a change
   that removed it again a few commits later; the merge holds the person's version, so the tree is the history's minus
   the author's counter-change. Read as a product: a person is never silently robbed of their change, and a later
   deletion of what they edited has to be noticed.
4. **The reach falls off with distance** — 11 % of jobs skipped at 1 commit, 32 % at 5, 44 % at 20 — because a change
   and a later one collide more often the further apart they are. Nothing here suggests a merge that fails for its own
   reasons: at every K, what is not skipped is merged, and what is merged is the history.

## What "still works" means here, and what it does not

The measure of "the kept change still works" is **the merged tree being the real later tree**: the history is the one
outcome we know both a person and an author accepted, so a merge that lands on it kept everything and broke nothing. It
is exact, and it needs no test suite per job.

Its limit is that it does not prove the plugin _runs_: no plugin is loaded, no test is run, no type is checked. A merge
that reproduced the tree is as good as that commit was, and no better. A `differs` result is not a bug either — case 3
above is a real disagreement about intent, not a merge that lost bytes. Reading the product's own behaviour (loading,
operating, undoing) is the manager's tests' job, not this bench's.

Other limits, so nobody over-reads the numbers:

- Only `plugins/<id>/src` is compared. A change to `package.json`, a fixture or a README of the same plugin is not in
  the job.
- The sample is by position in the plugin's line, so a rewritten history re-picks it; `--at` names the revision a
  recorded run came from.
- Merge commits are left out of the line (11 of the 16 884 commits of main's ancestry at this revision): with `K`
  counted over a line that merges, "K commits later" would be ambiguous.
- File modes are compared (`jj file show` reports them) but nothing else of the tree: a symbolic link is read as its
  target's text, and a file whose bytes are not text is a conflict, never a merge.
- A tree whose bytes contain the two-byte marker the read uses is counted as unreadable and skipped. None did in the
  runs above.

## Evidence kept

Raw runs, with one line per job: `.tmp/plugin-merge/2027-01-01/` in the workspace the bench ran from (`run.txt`,
`run-60.txt`, `run-200.txt`). They are ignored by the repository and are not needed to re-run: the revision, the seed and
`--jobs` reproduce them.
