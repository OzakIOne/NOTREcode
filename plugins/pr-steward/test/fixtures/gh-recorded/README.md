# The recorded `gh pr view` document `gh-recorded.test.ts` replays

`plugins/pr-steward/src/gh.ts` asks the GitHub CLI for exactly these fields:

```
state,title,url,reviewDecision,mergeStateStatus,headRefOid,statusCheckRollup,comments,reviews
```

`closed-pr.json` is one PR's output of that call, verbatim. Pick a **closed** (or merged) PR: its `state` never changes
again, so the recording does not drift, and the ledger's row `plans/17-verification-debt.md` PS1 is about the two shapes
a rollup mixes — pick a PR whose `statusCheckRollup` holds **both** a `CheckRun` (`name`/`status`/`conclusion`) and a
legacy `StatusContext` (`context`/`state`), and that carries at least one entry in `reviews`.

## Recording it

```sh
gh auth status                       # must show a login
gh --version                         # 2.102.0 (2026-09-30) on the machine that wrote this file
gh pr view <closed PR number> --repo cli/cli \
  --json state,title,url,reviewDecision,mergeStateStatus,headRefOid,statusCheckRollup,comments,reviews \
  > plugins/pr-steward/test/fixtures/gh-recorded/closed-pr.json
```

The test reads the repository and the number back from the document's `url`, so nothing here is hand-written or
hand-shaped. Keep the file as `gh` printed it.

## Status

**Not recorded yet.** The machine that wrote the test has `gh` 2.102.0 but no login (`gh auth status` exits 1), and a
recording is never hand-shaped: `closed-pr.json` is written by the command above or it does not exist. Until it does,
`gh-recorded.test.ts` skips and the row `plans/17-verification-debt.md` PS1 stays unproven.

The periodic check `pr-steward/check` (`verification/src/checks/gh.ts`) does not read this file: with
`NOTRECODE_VERIFY_GH_PR=owner/name#12` it runs the same assertions through the real CLI on that PR.
