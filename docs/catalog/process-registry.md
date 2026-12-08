---
readme: plugins/process-registry/README.md
---

See every maocode process running on this machine, whatever home it serves: servers, daemons, keepers, fleet workers and test servers each keep a small record outside every home, and `mao ps` lists them with their owner, parent, build, last heartbeat and whether the process table still confirms them. Leftovers say why nobody needs them, and `mao ps stop` / `mao ps reap` stop them after a preview.

## Use cases

1. **What is still running?**: `mao ps` lists every maocode process of this host across the live home and every scratch home, with the ones that no longer write a record marked unregistered.
2. **Clean up after a crash**: `mao ps reap` previews every leftover (owner gone, parent gone, no heartbeat, idle keeper); `mao ps reap --confirm` stops them, re-checking each pid's start time first.
3. **Stop one server**: `mao ps stop <id>` previews it and the children registered under it; `--confirm` stops them.

## Key settings

1. `process-registry.staleAfterMinutes`: a process silent this long is a leftover (default 10).
2. `process-registry.idleAfterMinutes`: a keeper or daemon idle this long is a leftover (default 30).
3. `process-registry.goneRetentionDays`: how long an ended process stays listed (default 7).

The records live in `MAOCODE_REGISTRY_DIR` when set, else under the per-user state directory.
