# @maocode/swarm

A swarm is a DAG of cheap tasks that share one prompt prefix: the packet's `spec` is the byte-identical head of every
task's first message, and each task's own prompt is the tail. This plugin is slice S1 of
[plans/work/swarm.md](../../plans/work/swarm.md): it plans a packet and starts nothing.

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

## Settings

`plugins.builtin.swarm.config.maxAgents` — tasks one swarm may plan at once, 1–15, default 5.

The plugin is off by default (`plugins.builtin.swarm.enabled: false`): a swarm spends one model turn per task once
`swarm.start` exists, so an installation opts in. S1 spends nothing.
