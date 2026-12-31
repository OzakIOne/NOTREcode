# The recorded `gh issue …` output `github-recorded.test.ts` replays

`plugins/backlog/src/github-tracker.ts` makes two kinds of call, and the field lists below are exactly the ones in that
file:

```
gh issue list --repo <repo> --state all --limit 500 --json number,title,body,state,labels,updatedAt,url,comments
gh issue comment <number> --repo <repo> --body <text>
```

`issue-list.json` is the first call's output, verbatim; `issue-comment.txt` is the second one's, verbatim (gh prints the
issue's URL, ending in `#issuecomment-<id>`, which is the id the tracker stores so a pushed comment is not re-imported).
Nothing here is hand-written or hand-shaped: if the files are not the output of those commands, they are wrong.

## Recording them

```sh
gh auth status                       # must show a login
gh --version                         # 2.102.0 (2026-09-30) on the machine that wrote this file
gh issue list --repo cli/cli --state all --limit 3 \
  --json number,title,body,state,labels,updatedAt,url,comments \
  > plugins/backlog/test/fixtures/gh-recorded/issue-list.json

# The same repository, an issue of that list that is OPEN — the test comments on the first open one:
gh issue comment <open issue number> --repo cli/cli --body 'recorded by notrecode: backlog push shape' \
  > plugins/backlog/test/fixtures/gh-recorded/issue-comment.txt
```

`--limit 3` keeps the file readable: the limit is not a field, so a shorter list is still a verbatim document of the
call the tracker makes (and one closed issue in it proves the `state` mapping — pick a list that holds both an open and
a closed issue). The comment's URL must name one of the issues in the list, because the test comments on the first open
one it imported.

## Status

**Not recorded yet.** The machine that wrote the test has `gh` 2.102.0 but no login (`gh auth status` exits 1), and a
recording is never hand-shaped: the two files are written by the commands above or they do not exist. Until they do,
`github-recorded.test.ts` skips and the row `plans/17-verification-debt.md` BL1 stays unproven.

The periodic check `backlog/github-sync` (`verification/src/checks/gh.ts`) does not read these files: with
`NOTRECODE_VERIFY_GH_REPO=owner/name` it runs the same test live against the real CLI, and only ever writes (a comment, a
close, a reopen) to that scratch repository.
