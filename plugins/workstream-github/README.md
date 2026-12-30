# workstream-github — GitHub Issues for the work files

Off by default. Over the official `gh` CLI it registers one tracker backend on the workstream seam
([plans/work/workstream-backends.md](../../plans/work/workstream-backends.md) B9, owner decision 1), so a sync projects
the work hierarchy onto GitHub Issues:

| work file | tracker object                   |
| --------- | -------------------------------- |
| phase     | milestone                        |
| plan      | issue                            |
| task      | task-list line in the issue body |

The repository owns a node's title, checklist and status; an assignee, a priority and comments belong to the tracker.
A tracker edit to a repository-owned field becomes a proposal (`workstream.proposals`, written by `workstream.intake`),
never an overwrite. The sync runs from the main line after a landing, never from an agent.

Reading GitHub pull requests (the code viewer's refs and the Pull requests page) is a different plugin:
`pull-requests-github`. It needs no workstream, and turning this plugin on does not turn it on.

## How it talks to GitHub

Through the official `gh` CLI, through the shared runner (`@notrecode/host/github-cli`): the user's
own login, no extracted token. `command` and `args` let a test point at a fake `gh` script, so the adapter's tests run
entirely offline.

- read: `gh issue list --state all --json number,title,body,state,updatedAt` and
  `gh api repos/<repo>/milestones?state=all&per_page=100`, mapped to the engine's entities with `issue:<number>` /
  `milestone:<number>` as the remote id (a GitHub number never changes, and every `gh` command takes it);
- write: `gh issue create|edit|close|reopen` for a plan, `gh api -X POST|PATCH .../milestones` for a phase;
- a created issue carries `<!-- notre-sync:<idempotency key> -->` at the end of its body, so a create whose answer was
  lost is found by its marker instead of being sent twice; the marker is stripped from the checklist a sync reads back;
- a milestone create reuses an open milestone of the same title (milestones have no body to carry a marker).

## Configuration

```jsonc
{
  "plugins": {
    "builtin": {
      "workstream-github": {
        "config": {
          "repo": "astahmer/NOTREcode", // owner/name; the default
          "id": "github:astahmer/NOTREcode", // the binding id; default `github:<repo>`
          "command": "gh", // or an absolute path
          "args": [], // prefixed to every gh call
        },
      },
    },
  },
}
```

## Operations

The Issues backend registers no operation of its own: it implements the workstream seam (`workstream.backend.pull`,
`workstream.backend.write`) and is driven by `workstream.sync`, `workstream.proposals` and `workstream.intake`.

## Tests

`test/github-backend.test.ts` drives the whole adapter against `test/fixtures/fake-gh.mjs` (issue and milestone verbs,
a state file the test owns): a preview plans without writing, a real pass creates the objects, the second pass plans
nothing, a lost create is found by its marker, and a milestone is reused by title. No network, no real account.
