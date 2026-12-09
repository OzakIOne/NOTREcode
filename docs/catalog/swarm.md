---
readme: plugins/swarm/README.md
---

A swarm is a DAG of cheap tasks that share one prompt prefix: the packet's `spec` is the byte-identical head of every
task's first message, and each task's own prompt is the tail. `swarm.plan` validates a packet and answers the canonical
packet, one SHA-256 digest, the task layers and start order, and a token estimate. It starts nothing and spends nothing:
this is slice S1 of [swarm](../../plans/work/swarm.md), and `swarm.start` is a later slice.

The packet pins the tree it was planned against — the repository, the landing bookmark and the full expected commit — so
a packet planned on another tip is refused instead of landing on files nobody planned. Each task claims exact POSIX
files in `own`, and two tasks on one file (or a file inside another task's path, or two paths that differ only by case)
are refused before anything starts.

## Use cases

1. **A fan-out with a join**: two independent tasks plus a writing join that assembles their changes:
   `mao swarm plan --version-value 1 --repository /path/to/repo --landing swarm/demo --base <commit> --spec '…' --tasks '[{"key":"api","prompt":"…","own":["src/api.ts"]},{"key":"web","prompt":"…","own":["src/web.ts"]}]'`.
2. **A stale packet is refused**: the landing bookmark moved past the commit the packet pinned, so the plan names the
   live tip and the re-plan that fixes it.
3. **A conflict the planner catches**: two tasks that own `src/api.ts` fail with the paths named, not a merge conflict.
4. **An item link, read-only**: `itemId` must be a backlog item and every `workItems` id must be held by a work file;
   both are read, never linked, so planning an item writes nothing.

## Key settings

1. `swarm.maxAgents`: tasks one swarm may plan at once, 1–15, default 5. The plugin itself is off by default
   (`plugins.builtin.swarm.enabled: false`), because `swarm.start` will spend a model turn per task.
