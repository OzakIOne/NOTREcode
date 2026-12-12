# disk walk

How long one pass over this Mac's real thread workspaces takes, measured in its own process: no kernel, no SQLite, no
server, no `~/.maocode`. Roots come from `NOTRECODE_BENCH_ROOTS`; a missing variable is an error, so nothing reads a home
directory by accident. The walk is the same `walkRoots` the plugin serves (`plugins/disk/src/walk.ts`).

## Run

```sh
NOTRECODE_BENCH_ROOTS="$(ls -d /Users/me/dev/project-threads/*/ | tr '\n' ':')" node bench/disk-walk/measure.ts
```

`NOTRECODE_BENCH_MAX_FILES` raises the file budget (default 2 000 000, the plugin's default).

## Measured 2026-12-07 (Apple M4, macOS, APFS)

The 152 real thread workspaces of that day, one process, nothing else particular running (fleet agents were idle):

| Reading                              | Value                                                                   |
| ------------------------------------ | ----------------------------------------------------------------------- |
| Roots                                | 152                                                                     |
| Files                                | **9 559 806**                                                           |
| Folders                              | 842 216                                                                 |
| On-disk bytes                        | **194 047 254 528** (194 GB)                                            |
| Wall time                            | **293 386 ms** (4 min 53 s)                                             |
| Throughput                           | **32 584 files/s**                                                      |
| Hard-linked or externally held bytes | 0 (these workspaces' `node_modules` are copies, not links to the store) |
| Errors                               | 0                                                                       |
| Truncated                            | no                                                                      |

The same run with the default 2 000 000-file budget stopped at 2 M files and 39.7 GB in 50 s (39 927 files/s): the
budget is honest about being a floor, which is why a truncated snapshot says so.

## What this means for the plugin

- A full walk is a **5 minute background job** on this machine, not a request-path cost. `disk.usage` serves the last
  snapshot with its age and never waits for it.
- At 39 GB/min the first scan of a nearly empty installation is seconds; the cost is the 9.5 M files, not the bytes.
- The next win is directory-level reuse (a workspace whose top-level mtimes did not change), and it needs this number
  first: the deferral is recorded in `docs/research/disk-usage-2026-12-07.md` §6.7.
