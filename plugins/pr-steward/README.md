# @notrecode/pr-steward

The flagship automation: a steward watches one GitHub PR for a thread. When a reviewer comments or requests changes, or
CI starts failing, it posts the context to the thread and wakes the thread's agent; when the PR falls behind its base it
runs `gh pr update-branch`; it keeps a one-line status and an action log. **It never merges on its own**:
`prSteward.merge` refuses every caller that is not a person and needs `approved: true`.

Built on existing seams, not a parallel stack: the `github.pr` trigger source (and optionally a GitHub `webhook`
trigger) fires `Invoke prSteward.check`; waking is `messages.send` + `agent.run`, the same pair the triggers `Wake`
action uses; `gh` is the only GitHub client (no token handling here — `gh auth login` owns the credential).

## Operations

| Id                 | Kind     | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `prSteward.watch`  | mutation | `StewardConfig` plus optional `also: [{ repo, number }]` → creates (or resumes) the steward `owner/name#N`, its `github.pr` trigger (`pr-steward-<owner>-<name>-<N>`, looking every `every`; with `pullRequestEvents: auto` it also hears GitHub's events through `gh event listen` where gh 2.105.0 or later and the account allow it), a webhook trigger when `webhookSecret` is set, then checks once. Each `also` target starts or resumes its own steward under the same thread and options, so a project that spans repositories is watched in one action; the result's `also` summarizes them. Idempotent per PR. |
| `prSteward.check`  | mutation | Reads the PR now (`gh pr view --json …`) and acts on what changed since the last check. The triggers call it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `prSteward.status` | query    | Config, the PR as last seen (review, checks, failing check names, merge state, feedback count), `summary`, the last 20 actions.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `prSteward.list`   | query    | Every steward, most recently updated first.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `prSteward.stop`   | mutation | Stops watching: disables its triggers, keeps history. `prSteward.watch` resumes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `prSteward.merge`  | mutation | `{ id, approved: true, method? }`; destructive, human callers only, refuses a PR that is not open. Then checks (the steward stops once GitHub reports it merged).                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

Every operation is a tool (agents, MCP, the web palette) and a `notre pr-steward …` command
(`notre pr-steward watch owner/name 12 --thread <thread>`; the number is converted per the input schema, `status <id>`, `list`, `check <id>`, `stop <id>`,
`merge <id> --approved --yes`). Recorded output: [plugins/runs/artifacts/runs-inspector-session.txt](../../plugins/runs/artifacts/runs-inspector-session.txt).

The pull request page (Projects › a project › Pull requests › one of them) shows the steward too: its phase, its summary, when
it last checked and its last three actions, with Check now while it watches and Watch when it is stopped. For a pull request
nobody watches it shows the command above to copy, because a steward needs the thread it wakes.

## Configuration (data)

`StewardConfig` is plain data: `also` (more `owner/name` + number pairs, one per repository), `repo`, `number`, `threadId`, `wakeOnReview` (default true), `wakeOnChecks` (default
true), `keepBranchUpdated` (default true), `every` (look interval, default `2m`; with `pullRequestEvents: auto` the trigger also hears GitHub's events through `gh event listen` where gh 2.105.0 or later and the account allow it), `webhookSecret` (`secret:ALIAS`), `agent`, `gh`. The
built-in entry (`plugins.builtin.pr-steward.config`) sets installation defaults for `gh` and `every`. The built-in is
**off by default** (it wakes agents, which spends tokens, and runs `gh` on its own): `notre plugins enable pr-steward`.

## Rules (`src/decide.ts`, pure)

1. `MERGED` / `CLOSED` stops the steward and disables its triggers.
2. Feedback = reviews with a body or `CHANGES_REQUESTED`, plus comments, in gh's order. After the first look, every item
   beyond the last seen count wakes the agent once (author, state, body bounded to 400 chars, at most 10 items). On the
   first look only a standing `CHANGES_REQUESTED` wakes (old discussion is history).
3. Failing checks (`FAILURE`, `TIMED_OUT`, `CANCELLED`, `ACTION_REQUIRED`, `STARTUP_FAILURE`, `ERROR`) wake the agent once
   per head commit, with the failing check names.
4. `mergeStateStatus: BEHIND` runs `gh pr update-branch` once per head.
5. Merging is never planned. The wake message tells the agent so.

## Decisions

1. **Build, not port**: no reference project has a steward over notrecode's triggers; the GitHub side is `gh` (adopted),
   the scheduling is the triggers plugin (adopted), the wake is the triggers' Wake pair (reused through operations).
2. One check at a time per process (a semaphore): a trigger fire and a manual check cannot act on one change twice.
3. The memory between checks (`seen`: last snapshot, the head that already woke for checks, the head already updated)
   lives in SQLite (`pr_stewards`, `pr_steward_actions`), so a restart neither repeats nor loses a wake.

## Tests

`test/pr-steward.test.ts`: one `prSteward.watch { also }` call starts a steward and a `github.pr` trigger for each repository in a multi-repo project (both listed, both enabled), the pure rules (once per fact, stop on merge, never merge), and one end-to-end session on the
local runtime with the real triggers, threads and a scripted agent loop against a **fake `gh`** (a POSIX `sh` script
using builtins only, reading `pr.json` and logging every call): watch → the agent is woken on failing CI → a review
lands, firing the steward's trigger wakes it with the review and updates the behind branch → an agent's merge is
refused → stop disables the trigger, watch resumes it → a person merges → the next check stops the steward.

## Not built

1. Rebasing or resolving conflicts: `update-branch` merges the base; a conflict is logged as an `error` action with the
   recovery step.
2. Reading review threads' resolution state or inline comment positions (gh's `reviews`/`comments` only).
3. A web view: the steward is reachable from the palette (exposed tools); a dedicated card is future work.
