# @maocode/swarm

A swarm is a DAG of cheap tasks that share one prompt prefix: the packet's `spec` is the byte-identical head of every
task's first message, and each task's own prompt is the tail. This plugin is slices S1 and S2 of
[plans/work/swarm.md](../../plans/work/swarm.md): it plans a packet, and starts one layer of it in isolated workspaces.

## `swarm.plan`

One read-only operation, exposed on every channel (agent tool, MCP tool, `mao swarm plan`, web palette). It takes a
packet and answers the canonical packet, one SHA-256 digest, the task layers and start order, and a token estimate.

A packet binds the tree it was planned against:

```json
{
  "version": 1,
  "repository": "/path/to/the/jj/repo",
  "landing": "swarm/my-task",
  "base": "<the full 40-hex commit `landing` points at>",
  "spec": "the shared head of every task's first message",
  "tasks": [
    { "key": "api", "prompt": "Change src/api.ts and prove it.", "own": ["src/api.ts"] },
    { "key": "web", "prompt": "Change src/web.ts and prove it.", "own": ["src/web.ts"], "dependsOn": ["api"] }
  ],
  "join": { "prompt": "Assemble both changes and run the checks.", "own": ["README.md"] },
  "itemId": "b:example",
  "workItems": ["abcde123"]
}
```

The refusals, each naming the fix:

1. a cycle or a task that depends on one outside the packet;
2. two tasks sharing a key, an empty `own`, or ownership that is not exact and disjoint (a glob, a directory, a
   traversal, a reserved `.git`/`.jj`/`.maocode` segment, two tasks on one file, a file inside a directory another task
   owns, two paths that differ only by case);
3. more tasks than `plugins.builtin.swarm.config.maxAgents` (default 5, ceiling 15);
4. a **stale packet**: the landing bookmark no longer points at `base`, so the digest would name a tree nobody planned;
5. an `itemId` no backlog item holds, or a `workItems` id no work file holds — both read, never linked.

Nothing is read for a packet that fails rules 1–3, and the live reads are queries: no thread, workspace, run or token is
spent by a plan.

## `swarm.start`

Starts the packet's first layer. Every task gets its own thread and its own JJ workspace from the packet's `base`, and
its own agent turn whose first message is the packet's `spec` byte for byte followed by `task <key>: <prompt>`. The
tasks' turns are **child runs of one `swarm.run` run**, so the whole fan-out is one run tree (`runs.children`), and the
next task starts once the previous one's first model response arrived, so the provider has cached the prefix they share.

One layer only: a packet with a `dependsOn` or a `join` is refused, because a dependent's accepted input and the join
need the stack and the landing (S3). Everything `swarm.plan` refuses is refused here too, before a run, thread or
workspace is made.

## `swarm.status`

Reads one `swarm.run` from what it left: each task's thread, run state and attempt, its workspace, the paths it actually
changed against its input revision (a rename's two endpoints kept apart, `workspaces.paths`), the paths outside its
`own` claim, its tokens and cost, its frozen prefix hash and its first model call's cached tokens. A claim is a
declaration, not a sandbox: an escape is reported here and refused at the merge in S3, never blocked mid-write.

`prefixProof` is the cache contract, not a hope: every task's `agent.context.prefix.hash` must be equal, and the
**second task's first call** must serve the shared prefix from cache — its `cachedTokens / inputTokens` at or above
`prefixShareThreshold` (0.9: the shared head is all of the call but a ~40-token tail). The proof does not pass on a
nonzero count, and a run whose prefix hashes differ fails it.

Two things the first real run measured (2026-12-08, DeepSeek 4.1 Flash through OpenCode Go, three tasks):

1. **Spacing on the first streamed element is too early.** The provider commits a prompt prefix to its cache when the
   call finishes, so the third task's first call read 98 % of its prompt from cache while the second task's, started
   ~200 ms after the first began, read 0 %. The swarm therefore waits for the previous task's call to **complete**
   (`releaseOn: 'call-completed'`, a `@maocode/fanout` stagger option; delegation keeps the first-response default).
2. **The plan's arithmetic threshold cannot be met literally.** `tokens(system + tools + spec)` estimated with four
   characters to a token (7 379) exceeded the provider's whole measured call (6 654), so a 98 % hit still "failed" it.
   The pass rule reads the call's own measured input instead; the estimate is still reported as `atLeast`.

## Settings

1. `plugins.builtin.swarm.config.maxAgents` — tasks one swarm may plan and start at once, 1–15, default 5.
2. `plugins.builtin.swarm.config.executor` — the agent every task that names none runs, default the short `executor`
   preset (files, shell, report), never the whole catalog.
3. `plugins.builtin.swarm.config.stagger` — `{ enabled, maxWaitMs }`: whether starts wait on the previous task's first
   model response (default on, bounded at 3 s).

The plugin is off by default (`plugins.builtin.swarm.enabled: false`): a start spends one model turn per task.
