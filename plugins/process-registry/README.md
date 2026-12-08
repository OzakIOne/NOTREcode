# @maocode/process-registry

Every maocode process on this host, whatever installation home it runs against: servers, daemons, keepers, fleet
workers, test servers. Each one writes a small record about itself; readers check each record against the process table
before they believe it. Design: [plans/03-harness.md](../../plans/03-harness.md).

## Where it lives

One directory per user per host, outside every home, so the live home, every scratch home and every test run meet in the
same place: `MAOCODE_REGISTRY_DIR` when set, else `<state>/maocode/registry`, where `<state>` is the per-user state
directory of `@maocode/host`'s home rule (`XDG_STATE_HOME`, `~/.local/state` on Linux, `~/Library/Application Support`
on macOS). One JSON file per process, `procs/<pid>-<startTime>.json`, replaced through a temporary neighbour and a
rename: no lock, and a crash leaves exactly one stale file. A record holds identities only (kind, home, owner, parent,
build, address, a command summary), never content or secrets.

## Operations

| Operation              | Kind     | What it does                                                                                                                                                           |
| ---------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `processRegistry.list` | query    | `mao ps`: each process with its state (`running`, `unresponsive`, `gone`, `unregistered`) and, for a leftover, why. `all` adds the ones that ended in the last 7 days. |
| `processRegistry.stop` | mutation | `mao ps stop <id>`: a preview without `confirm`; with it, re-checks pid and start time, SIGTERM, SIGKILL after the grace period, children included.                    |
| `processRegistry.reap` | mutation | `mao ps reap`: the same over every leftover.                                                                                                                           |

States: `running` is a live pid with the recorded start time and a heartbeat within two intervals; `unresponsive` is
alive with an older heartbeat; `gone` is a dead or reused pid, and the first reader moves its record to `procs/gone/`
(kept 7 days); `unregistered` is a process titled as a long-running maocode process (`mao serve`, `mao keeper`…) with no
record. A leftover is a live process whose owner (a test pid, an archived thread) or parent is gone, that stopped beating
for 10 minutes, or a keeper or daemon idle for 30. A kept process or a person's own is a leftover only when its owner is
gone.

## Writing a record

`register` from `@maocode/process-registry/register` needs no kernel (a keeper and a fleet worker have none): it writes
the record, rewrites the heartbeat on a scoped fiber, watches the parent (`onParentGone` lets a child exit instead of
outliving it) and deletes the record when its scope closes. A registry it cannot write is a warning naming
`MAOCODE_REGISTRY_DIR`, never a failed start.

## Three operation families, one concern each

1. `processes.*` (`@maocode/processes`): the processes a thread started, with their restart specs and logs.
2. `host.*` (`@maocode/host-monitor`): every process of the operating system, with CPU and memory.
3. `processRegistry.*` (this plugin): maocode's own processes, across homes.

Neither of the other two keeps a copy of the registry's data: the Host panel and the Leftovers panel read
`processRegistry.list`.
