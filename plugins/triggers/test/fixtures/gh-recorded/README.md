# The recorded `gh pr view` document `github-pr-recorded.test.ts` replays

`plugins/triggers/src/sources/commands.ts` asks the GitHub CLI for exactly these fields:

```
state,url,title,mergedAt,reviewDecision,headRefOid,comments,statusCheckRollup
```

`merged-pr.json` is one PR's output of that call, verbatim. Pick a **merged** PR: its `state` and `mergedAt` never change
again, so the recording does not drift, and a merged PR is what the test's claim is about (the first observation of a
terminal state fires `merged`, so a wake on an already-merged PR wakes at once).

## Recording it

```sh
gh auth status                       # must show a login
gh --version                         # 2.102.0 (2026-09-30) on the machine that wrote this file
gh pr view <merged PR number> --repo cli/cli \
  --json state,url,title,mergedAt,reviewDecision,headRefOid,comments,statusCheckRollup \
  > plugins/triggers/test/fixtures/gh-recorded/merged-pr.json
```

Any merged PR of any repository works: the test reads the repository and the number back from the document's `url`, so
nothing here is hand-written or hand-shaped. Keep the file as `gh` printed it — one line or pretty-printed, either.

## Status

**Not recorded yet.** The machine that wrote the test has `gh` 2.102.0 but no login (`gh auth status` exits 1), and the
recording is never hand-shaped: `merged-pr.json` is written by the command above or it does not exist. Until it does,
`github-pr-recorded.test.ts` skips and the row `plans/17-verification-debt.md` TR2 stays unproven.

The same file is read by the periodic check `triggers/github-pr` (`verification/src/checks/gh.ts`) only when
`NOTRECODE_VERIFY_GH_PR` names a merged PR (`owner/name#12`): then the test runs the identical assertions against the real
CLI and this fixture is not read at all.
