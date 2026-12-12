# agent-workspace

One jj workspace per agent, so parallel agents stop editing, snapshotting and installing into the same working copy.

```sh
pnpm run agent:workspace <name> [--base <revset>] [--no-install]  # create <repo-parent>/agent-<name>
pnpm run agent:workspace --list                                   # agent workspaces and the changes each holds
pnpm run agent:workspace --remove <name>                          # forget + delete, refused while it holds work
node --run agent:workspace -- <name>                              # same, without pnpm's startup (see plans/25)
```

`<name>` creates the jj workspace `agent-<name>` at `<parent of the current workspace root>/agent-<name>`, prints its
absolute path and the base it starts from (`<revset> <change id> <commit id> <description>`), then runs
`pnpm install --frozen-lockfile --prefer-offline` in it when it has a `pnpm-lock.yaml`.

## Base revision

The base is `main@origin` when that bookmark exists, else jj's `trunk()`; `--base <revset>` overrides both. It used to
be `agent-<name>@-`, the parent of the caller's `@`, so an agent launched from a local integration commit started several
commits behind `main@origin` and failed on bugs already fixed there. `--base` replaces the former `--revision` flag: that
one picked a revision instead of the trunk, so it could not fix the default.

`--list` shows every workspace whose name starts with `agent-`, its `@` and the changes it **holds**: non-empty commits
reachable from its `@` and from no bookmark, remote bookmark or other workspace's `@`. That is exactly the work that
would be lost from view if the workspace were forgotten: uncommitted edits (its `@`) and commits made there that nobody
landed yet.

`--remove <name>` refuses while the workspace holds a change and names each one (`<change id> <description> [uncommitted,
in @]` or `[not on any bookmark]`) with the way out: land it (squash or rebase onto a bookmark, or let another workspace
build on it) or abandon it, then remove again. With nothing held it runs `jj workspace forget` (jj abandons the empty
working-copy commit) and deletes the folder, but only the `<repo-parent>/agent-<name>` folder this tool creates.

## When to use it

Up to about four agents can share one working copy if they keep to disjoint directories. Beyond that, measured on this
machine, the shared copy costs more than a workspace does:

1. Every `pnpm run` waits on the install that one agent's dependency edit triggers (plans/25, appendix: 8 concurrent
   runs, 6.2–8.3 s of waiting each instead of 1.4–2.1 s); the shared `pnpm-lock.yaml` changed 61 times on 2026-11-25.
2. Snapshots mix every agent's edits into one `@`, so splitting them into one revision per change is manual work for
   the lead.
3. Shared files (`package.json`, `vitest.config.ts`, `tsconfig.json`) are edited concurrently.

Use a workspace per agent when more than ~4 agents run, when an agent changes dependencies, or when its work must land
as its own revision.

## Caveat: each workspace is its own `@`

1. Edits in `agent-a` are invisible to `agent-b` and to the lead's working copy until they are committed and the other
   side rebases onto them (`jj rebase -d`) or the lead squashes them in. Two agents editing the same file conflict at
   that point, not while they type.
2. `jj` commands run inside the workspace act on its `@` (`jj diff`, `jj commit`, `jj squash`); `<name>@` names it from
   anywhere (`jj log -r agent-a@`).
3. A workspace whose base the lead rewrites becomes stale; `jj workspace update-stale` inside it fixes that.
4. Servers and caches are per folder: a dev server started in one workspace serves that workspace's files.

## Cost (measured 2026-11-25, Apple Silicon, 10 cores, load average 27–37 from 12 agents)

| Step                                              | Time                                        | Disk                                                          |
| ------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------- |
| `jj workspace add` (2,616 files)                  | 5.4 s (load 27), 14.4 s (load 37)           | 44 MB                                                         |
| `pnpm install --frozen-lockfile --prefer-offline` | 6.6 s (load 27), 10.0 s (load 37)           | `du` 1.6 GB apparent, 33 MB of new blocks (`df` before/after) |
| whole `node --run agent:workspace -- <name>`      | 31.4 s wall, 1.7 s user CPU (load 37)       | 77 MB of new blocks (`df`; other agents were writing too)     |
| `node --run typecheck` in the new workspace       | 8.3 s (load 27), 17.8 s (load 37), 0 errors | —                                                             |
| `--remove` (forget + delete)                      | 26.4 s (load 37)                            | frees the above                                               |

The install is cheap because the user's pnpm config imports packages with `packageImportMethod: clone-or-copy`: on
APFS each file is a copy-on-write clone of the store's, so `node_modules` shares its blocks with every other checkout.

### Why a real install and not a `node_modules` symlink

The thread setup script (`$DSH_HOME/plugins/memory/projects/Users-astahmer-dev-maocode/setup.sh`) runs the same
`pnpm install --frozen-lockfile --prefer-offline`; this tool runs that command itself so it does not depend on a
user-local path. A symlink to the source checkout's `node_modules` is rejected: pnpm links workspace packages relatively
(`packages/sdk/node_modules/@notrecode/kernel → ../../../kernel`), and there are 11 package-level `node_modules` beside
the root one. Shared through a symlink, they resolve to the **source** checkout's `packages/kernel`, so a typecheck or
test in the agent workspace would read the other checkout's sources: per-workspace builds break silently. The real
install costs 33 MB and under 10 s, so the symlink saves nothing worth that risk.

## Tests

`test/agent-workspace.system.test.ts` (system project: it spawns jj and the compiler) builds scratch jj repositories
with their own `JJ_CONFIG`:

1. a created workspace is in `jj workspace list`, sits beside the repository, starts from `main@origin` (a fake
   remote: a second jj repository fetched into it), and typechecks with `tsrs`; the same check fails after a type error
   is written into it;
2. two workspaces are isolated: an edit in one is held by it, the other's files, `@` and diff stay untouched;
3. `--remove` refuses an uncommitted change and names it; the folder and workspace remain;
4. `--remove` refuses a committed change no bookmark keeps, then succeeds once a bookmark holds it;
5. with the caller's `@` on a side commit, a workspace still starts from `main@origin` (the trunk's files, not the side
   commit's), and `--base` starts one from another revision;
6. without a `main@origin` bookmark the base falls back to `trunk()`, the root commit of a repository with no remote;
7. a name that is not a slug (`../escape`) is rejected before jj runs.

Mutations checked: dropping the `main@origin` default fails test 5; always using `main@origin` (no existence probe) fails
test 6; disabling the refusal fails tests 3 and 4; counting only `@` (not committed work) fails test 4.

## Progress

1. Done: create, list, remove, tests, measurements above.
2. Not done: an operation exposed on every channel (`notre`, MCP, palette). This is repository tooling for the agents
   that build notrecode, like `tooling/lint-ratchet`, not a product feature; a product version belongs to the VCS/threads
   plugins (thread workspaces), not here.
