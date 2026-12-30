# pull-requests-github — GitHub pull requests for the code viewer and the Pull requests page

Off by default. Over the official `gh` CLI it reads GitHub pull requests: a pull request's refs for the code viewer
(`vcs.pullRequest.refs`) and a repository's pull requests for the Pull requests page (`vcs.pullRequest.list`). It writes
nothing to GitHub and needs no workstream: GitHub Issues are `workstream-github`'s.

Only its own switch turns it on. `workstream-github` does not switch it on or off: with GitHub Issues on and this plugin off,
`notre vcs pullRequest list` is refused with the hint `notre plugins enable pull-requests-github`.

## Configuration

```jsonc
{
  "plugins": {
    "builtin": {
      "pull-requests-github": {
        "enabled": true,
        "config": {
          "command": "gh", // or an absolute path
          "args": [], // prefixed to every gh call
        },
      },
    },
  },
}
```

## Pull request refs (`vcs.pullRequest.refs`)

Slice 5 of [plans/work/code-viewer.md](../../plans/work/code-viewer.md). The workspace plugin defines the operation and a
`default` implementation that reads GitHub and GitLab with a token; this plugin wraps it (`around`, `github`) and answers
GitHub remotes through `gh`, so no token is needed there. Any other remote goes on to the workspace plugin. Its CLI command (`notre vcs pullRequest refs <number>`), agent tool and MCP tool come from the
workspace plugin's exposure row, the operation's owner.

1. Locate the repository through `vcs.log` (`root` or the thread's workspace), and its git directory: the common dir
   of a git checkout, `.jj/repo/store/git_target` of a jj one (colocated or not).
2. Pick the remote: the one named, else `origin`, else the only one. Its configured URL (not the `insteadOf`
   rewrite) must name a GitHub repository; `gh` gets it as `--repo owner/name` (or `host/owner/name` on Enterprise).
3. `gh pr view <n> --repo … --json number,title,url,state,author,isCrossRepository,headRefName,baseRefName,headRefOid,baseRefOid,headRepository,headRepositoryOwner`,
   through the shared runner (`makeGithubGh` in `@notrecode/host/github-cli`), so every GitHub call shares one runner.
4. The workspace plugin's fetch (`@notrecode/workspace/pull-request-fetch`): one `git fetch --no-tags --no-write-fetch-head <remote> +refs/pull/<n>/head:refs/pr/<n>/head +refs/heads/<base>:refs/pr/<n>/base`.
   No branch, bookmark, tag or working copy moves. A deleted base branch falls back to `baseRefOid` when that commit
   is already present.
5. The fetched head must equal GitHub's `headRefOid`; on a mismatch (a push in between) it asks and fetches once more,
   then refuses with `PullRequestUnfetchable`.
6. `git merge-base refs/pr/<n>/base refs/pr/<n>/head` is the answer's `mergeBaseCommitId`.

Errors, each with the next command in its hint: `PullRequestNotFound` (`gh pr list --repo …`),
`PullRequestUnfetchable` (the remote serves no `refs/pull/<n>/head`: a wrong remote, or a deleted or private fork;
the hint names `--remote upstream` or the `git remote add` to run), `PullRequestForgeFailed` (gh missing, signed out,
rate limited, the remote is not GitHub), `GitCommandFailed` and `JjCommandFailed`. The run leaves one span,
`pull-request fetch`, with the number, attempts and ref count only.

The fetched refs are recorded and swept by the workspace plugin (leftover kind `pull-request-ref`).

### The list (`vcs.pullRequest.list`)

The same implementation lists a repository's pull requests for the page `plugins/workspace` draws: steps 1 and 2 above,
then one `gh pr list --repo … --state open|closed --limit 51 --json …` through the same runner. Fifty rows are kept and a
51st only says there are more. One answer per repository and state is kept for 30 seconds. gh missing, signed out, offline or
rate limited comes back as `PullRequestForgeFailed` with the one command to run; no answer, hint or span carries a token.

## Operations

The plugin implements `vcs.pullRequest.refs` (a wrap) and `vcs.pullRequest.list` (an implementation). Both are the
workspace plugin's operations; this plugin answers GitHub remotes only.

## Tests

`test/pull-request-refs.test.ts` covers the pure half: gh's JSON into what the fetch takes, the remote URL
shapes, and every gh refusal mapped to its typed error with the hint asserted.
`test/pull-request-refs.system.test.ts` (system project, fleet only) runs real git and jj against a bare repository
serving `refs/pull/7/head` and `test/fixtures/fake-gh-pr.mjs`: the refs land, the merge base stays at the fork point
after the base advances, a pull request with no ref is unfetchable, a GitLab remote goes on to the workspace plugin, and a
colocated jj repository works.
