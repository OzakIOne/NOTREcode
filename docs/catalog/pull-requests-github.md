---
readme: plugins/pull-requests-github/README.md
---

Reads GitHub pull requests through the official `gh` CLI: a pull request's refs for the code viewer, and a repository's open or closed pull requests for the Pull requests page. It writes nothing to GitHub. Off by default, with its own switch: turning GitHub Issues on does not turn it on, and it needs no workstream.

## Use cases

1. **Read a pull request in the code viewer**: open a pull request's changed files from its number; the refs under `refs/pr/N/{head,base}` let the viewer show both sides.
2. **List pull requests**: the Pull requests page lists a repository's open or closed pull requests, read with the person's own `gh` login.
3. **Switch it on by itself**: `notre plugins enable pull-requests-github`; while it is off, the Pull requests page has a button that does the same.

## Key settings

1. `pull-requests-github.command` / `pull-requests-github.args`: the `gh` executable and arguments before every call (a wrapper or a fake in tests); the default is `gh` on the PATH.
