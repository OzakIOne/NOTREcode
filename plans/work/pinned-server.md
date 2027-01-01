# The installed server on `notre serve --pinned` (2026-12-24)

`notre serve --pinned` takes landed plugin and page changes without a restart ([hot-reload.md](../../docs/guide/hot-reload.md)).
It is off by default. This page holds what decides whether the installed server moves to it: the pause of a reload, a day of
real updates with its limits written down first, and the way there.

## 1. The pause of a reload

A reload was first reported to leave the server without an answer for 0.8 to 1.2 s. That number was wrong: the probe's first
request was also the first request for the page that server ever got, and that one reads and compresses the whole built page
(`plugins/web-app/src/assets-source.ts`). All six slow answers were that first request; no later one took over 200 ms.

Checked with no update running (a fleet host, five fresh servers, load 28 to 48): the first request for the page took 2114 ms
(median, 1279 to 2521), each later one 7 ms (4 to 11).

One trace of a real `notre serve --pinned` on a fleet host (2026-12-24, three updates of one plugin, a request every 20 ms, a
CPU profile, load 19 to 28):

| Update | The reload took | Longest time without an answer while it ran | What ran then                                                                       |
| ------ | --------------- | ------------------------------------------- | ----------------------------------------------------------------------------------- |
| 1      | 2139 ms         | 300 ms                                      | 169 ms the first load of Vite, 92 ms the scan for packages that hold another's file |
| 2      | 1205 ms         | 208 ms                                      | About 150 ms the same scan: reading each source file and finding its owner          |
| 3      | 1242 ms         | 188 ms                                      | The same scan                                                                       |

Before the reload, while the update fetched and installed, one garbage collection held the third update for 303 ms.

No small fix removes a pause a person would feel. The scan (`packages/runtime/src/hot-holders.ts`) could remember the owner of
each folder and save 50 to 80 ms of those 200 (calculated from the profile). It is left as it is. What a person can feel is
the first page after a start; a `--pinned` server now compresses the page in the background once it runs, and a restart hands
over only once the next server has answered its own page (`^warmpage`). Not traced: an update that changes the page.

## 2. A day of real updates (`^p1nn3dda`)

`DECIDED` (orchestrator, 2026-12-24, the owner may veto): on a fleet host, once `--pinned` is on main, not before 08:00 and on the
orchestrator's word. A scratch home, a folder of its own, an ephemeral port, no provider account. A system unit named after
the thread that owns it, low priority, with a memory limit and an end after 24 hours; it stops itself when memory is short or
the disk has less than 15 GB left. Nothing by replay. The restart cascade still needs is one of the cases: a server killed in
the middle of an update.

`DECIDED` (orchestrator, 2026-12-24, the owner may veto), written down before the run:

| What is counted                                | Passed when                                                                                                             |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Landings taken without a restart               | Every landing that changes only plugin sources, the page, documents or tests. The share of all landings is reported, not judged |
| Landings that needed a restart, each with why  | Each names a changed kernel, runtime, shared package, dependency or a file another package holds. No other reason       |
| Landings the server did not take, or half took | None. After each update every loaded plugin and the page name the revision the server says it serves                    |
| Longest time a page stayed old                 | 5 minutes while memory is free. Time waited for memory is reported on its own, with the kernel's reading                |
| Longest time without an answer                 | 2 seconds, and never while no update runs                                                                               |
| The first page after each start                | Reported on its own, not judged: how many starts the day had, the median and the worst time                             |
| An open page during an update                  | At least three times in the day, a page with an unsent draft, an open terminal and a running turn of the test agent keeps all three |
| Memory, against the bundle                     | The server grew by less than 200 MB from its first hour to its last, and by no fixed amount per reload. A bundle server runs on the same host over the same hours, and both numbers are reported |
| An update with a broken plugin                 | The old version keeps answering, and the message says what to do                                                       |
| The host's restart in the middle of an update  | The next start finishes the update or says what to fix; no mixed revision is served                                     |
| Left behind                                    | No process, no staging folder and no unit once it ended                                                                 |

One row that fails is a no; it is fixed and the day starts again.

## 3. How the owner's own server gets there

**Today.** The installed checkout already holds the whole source at the landed revision. The installed `notre` launcher runs
the built bundle from it when that bundle was built from the checked-out commit, else the source. A bundle cannot change while
it runs, so each update that touches code needs a build and a restart. No service unit starts the server.

| Way                                                            | What it needs                                                              | Verdict                                                                                       |
| -------------------------------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| A. The same checkout, the server from source with `--pinned`   | One flag in the launcher's configuration, one setting, one restart         | Deferred, see the end of this section. The command stays the fast bundle; only the server runs the source |
| B. A second checkout only for the server                       | A second workspace, its dependencies, its own updates                      | More disk, and two revisions to keep equal. The pin already covers what it would protect from |
| C. The bundle learns to load plugins from the checkout         | A second way to load every plugin, sharing the bundle's copy of each package | Rejected: large, and the same package could run twice                                         |

Steps for A, each one taken back by leaving out the flag and restarting:

1. The launcher runs the source when it sees `--pinned`, as it does for `--hot`. It lives in the owner's machine configuration,
   not in this repository. Until then `notre serve --pinned` reaches the bundle, which refuses it and says why.
2. `plugin-manager.updates.buildCommandLater` on: the bundle is still built, for the command, after the update.
3. `notre serve --restart --pinned`, once. Its runs are handed over like on any restart.

Risks:

1. **An update from outside the server.** `notre-update` moves the checkout and installs without telling the server. The server
   now notices such a move and takes it like its own update, once the install has ended (`plugins/plugin-manager/src/outside-moves.ts`),
   so `notre-update` needs no change. What stays: pnpm clears packages nothing uses any more only when its last clean-up is over
   a week old; an install from a shell that does so can take away a package the server has not loaded yet, until it restarts.
2. **A slower start:** about 4 s from source against 2.5 s for the bundle, at each restart.
3. **Memory:** a server from source, with old generations until they drain, against the bundle. Section 2 measures the growth;
   and compares both on one host.
4. **Not pinned:** a child process started from a source file reads the checkout as it is now.
5. **An old page on a machine short of memory,** for as long as it is short. The server says why, with the numbers,
   and since when.
6. **The way back needs the bundle:** it is built at low priority after an update, so a return in that minute runs the source.

`DEFERRED` (orchestrator, 2026-12-25, mail d996e9c3; the owner may veto): the installed server stays on the bundle, and
`--pinned` stays as it is, off by default. In the 8.2 h part of the trial the server moved to newer code 8 times, for 14
updates: 7 times by a restart and once by a reload in place. A start from source takes about 4 s against 2.5 s, and each
plugin reloaded for the first time keeps about 20 MB until the next restart. Reopen when most updates can be taken without a
restart.

[Runtime hardening](runtime-hardening.md) tracks the launcher (`^b00tmrkr`) and compression at build time (`^c0mpr3ss`).
The restart measurement (`^warmpage`) and Linux memory check (`^m3mshrt0`) landed. See the December 7 ledger at `e4ba541b`.
