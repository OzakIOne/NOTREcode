# @notrecode/host-monitor

The Host panel and its operations: this machine's CPU, memory, load, disk and network with a short history, what
notrecode causes on it, and every process with the NOTREcode owner that started it (golden rule 13). Built from Activity
Monitor, btop, htop, Stats and Grafana's node dashboards: summary tiles with a history graph (Stats, btop), load
against cores (Grafana), a sortable process table with one text filter (htop) and a notrecode / All scope (Activity
Monitor's View). What none of them do: attribute each process to the notrecode owner that started it, read a paired
host through the same operation, and end only processes notrecode owns, person-only, confirmed inline. Per-core meters,
temperatures, disk I/O and per-process network need per-platform tools the sampler does not run.

## Operations

| Operation              | Kind     | What it does                                                                                                                                                                                   |
| ---------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `host.metrics`         | query    | CPU, load against the cores, memory used (macOS: app + wired + compressed, as Activity Monitor), the home volume, network rates, the history, and notrecode's usage per owner, heaviest first. |
| `host.processes`       | query    | Every process with CPU (htop's delta of CPU time over the interval), memory, CPU time and its owner; `scope: notrecode`, `sort`, `query`, `limit`.                                             |
| `host.targets`         | query    | The machines the two readings can read: this one, each paired host it holds a grant for, and each fleet worker with why it cannot be read.                                                     |
| `host.kill`            | mutation | SIGTERM to one process notrecode owns, checked again against a fresh reading; never the server or the supervisor. Person-only, `confirm: true`. Not offered for a paired host.                 |
| `peers.host.metrics`   | query    | Internal: answers `host.metrics` for this machine to a peer holding a `host` grant.                                                                                                            |
| `peers.host.processes` | query    | Internal: the same for `host.processes`.                                                                                                                                                       |

`host` on the two readings names a paired installation (`notre://<its key>/host/<name>`): the call goes through
federation's `peers.call` and the peer's own sampler answers, so the fleet view reads every machine through the same
operations. This plugin adds both peer operations to `peers.operations` when federation is loaded.

The panel's header picks the machine (Grafana's instance picker, Netdata's node filter) from `host.targets`, and the pick
is in the URL (`p.host-monitor.host`). A paired host that does not answer shows "not reachable" with its error and
Retry, and polling stops until Retry. A fleet worker boots no kernel, so nothing there answers a reading: the panel says
so, with the free disk and memory it last reported and the pairing step that makes it readable. End is offered only on
this machine.

## Owners

`attributeOwners` walks the process tree from what notrecode is known to start: this server (`server`), the processes
supervisor (`supervisor`) and each process it records with its thread (`supervised`), fleet workers (`worker`), other
`notre` titles (`notre`), and, anywhere under them, harness CLIs (`harness`: claude, codex, opencode) and test runners
(`test`: vitest, playwright, jest). A plain child of the server is `child`. Everything else is the person's own and has no
owner. A harness CLI's thread is unknown (null) until the runtime that starts it records one.

## Sampling

No background work: a reading is taken when somebody asks and shared for `intervalMs` (default 1 s); the history (default
120 points) grows only while somebody reads. macOS reads `ps`, `sysctl`, `vm_stat`, `netstat -ibn`, `df`; Linux reads
`ps`, `/proc/stat`, `/proc/meminfo`, `/proc/loadavg`, `/proc/net/dev`, `df`. A probe that does not answer is listed in
`unavailable` with the step that would make it answer.

## Not yet

Per-core meters, temperatures, disk I/O rates and per-process network (btop, Stats) need per-platform tools; sort and
filter are not in the URL; `host.kill` on a paired host and a `host` grant issued by pairing are not built.
