---
work: plan
id: dbspacew
workstream: rcjhw814
short: Dbspace
audience: internal
---

# What the database keeps, and how much space it takes

The owner's request, 2026-12-24: "lets giga optimize every db we have in all the different ways possible". This file is the storage half: rows,
columns, archives and compaction. Statements, indexes and how often things are written are the other half; what still writes is in
[disk-writes](disk-writes.md). The decision for the first slice is in [09-decisions](../09-decisions.md), "What runs repeat is stored once".

Figures: a copy of the owner's database, 2026-12-24 at about 10:33, 3,687 MiB in pages. Sizes in MiB.

| Table | Size | What fills it |
| --- | --- | --- |
| `messages`, with its indexes | 2,352 | parts 1,608: tool results 1,010, tool calls 195, step markers 179, reasoning 108, subagents 60, text 44 |
| `run_records` | 279 | the same plugin and tool lists again; about 48 once `runs.shareLists` is on |
| `run_events` | 226 | not split further yet |
| `run_activities` | 218 | step results, moved to an archive after 7 days |
| usage | 195 | one row per model call |
| thread search | 143 | a second copy of the text it indexes |
| `runs` | 85 | the same plugin lists again; 31 once `runs.shareLists` is on |

The parts of messages grew by 144 to 361 a day from 2026-12-20 to 2026-12-23. The archive of old runs is only written so far: 0 of 167 archived
runs and 0 of 45 usage segments were ever restored. Its readers are fork, replay, inspect and `usage.restore`.

The change of the lists survives a kill: on a copy (2026-12-25, a real server without a network) it was killed halfway there and halfway back,
and each next server went on from the stored place. All 141,769 rows were the same after each round.

Left, largest gain first. Every item comes from the owner's request above:

- [ ] Switch `runs.shareLists` on for the owner's server: the orchestrator does it once a build with the reader has been live for a day without trouble and the build before it has the reader too (09-decisions, "What runs repeat is stored once"). It takes 351 to 79 MiB on a copy. Longest stop on a busy host: 56 and 790 ms there, 195, 191 and 392 ms back; cause open: disk or low priority. 50 ms is not proven: measured again only on a quiet disk, when the orchestrator asks ^dbshr9wn state:open owner:agent #internal
- [ ] Message parts are stored compressed once a thread is quiet. On a 28 MB sample zstd left 48% per row, 37% with a shared dictionary, 33% in 32 KB blocks: an estimated 830 to 1,150 MiB saved. Built and tested (bookmark `db-space-messages-compressed`), on hold until ^dbshr9wn has been on for a week: a stop of 4,066 ms was seen without the pass beside 1.5 GB files, so the measurement cannot yet tell the pass from the disk ^dbzp4rts state:open owner:agent #internal
- [ ] A message's `chain` and `author` are stored once per distinct value: 140 MiB of text, 2,796 and 3,704 distinct values ^dbchn3a7 state:open owner:agent #internal
- [ ] Search over past sessions keeps an index without its own copy of the text (`sessions_fts`); its rows also get a key, see ^dbfts8k2 in [database-speed](database-speed.md). The thread search half is done: e50ae1b49a4e on main, 150 to 84 MiB on a copy ^dbftsx2n state:open owner:agent #internal
- [x] A read-only operation reports the size of each table, its free space and its growth per day, so the next large writer is seen without a copy. Done 2026-12-24: b3c21ae903b9 on main ^dbszrpt4 state:landed owner:agent rev:b3c21ae903b9 #internal
- [ ] The freed pages go back to the disk: one `runs.compactDatabase`, which needs the owner's OK and twice the database in free disk, 7.5 GB, where the Mac had 11 GB free. Run it after the slices above, once ^dbvacm5k state:open owner:agent #internal
- [ ] The one-time compaction (`runs.compactDatabase`) does not stop the server for its whole length: on a 3.45 GB copy nothing answered for 93 s. Try on a copy: compact a second file beside the running server, carry over what was written meanwhile, then swap in one short stop. Done with the longest stop, extra disk and cost in normal use measured, every table compared, and a kill halfway leaving the old file in use; or refused with those numbers ^dbswap4c state:open owner:agent #internal
- [ ] The output file of a warm session that ended with unacknowledged lines is removed once all its turns are settled and nothing in it is unposted; the start-up sweep skips every `session-` file (`sweepSpools`, `plugins/agent-runtimes/src/plugin.ts`). Measured 2026-12-25: 514 files, 854 MB; 470 (420 MB) had no keeper record. First a preview (files, MB, unposted answers), removal off by default; test: a dead session with an unposted answer keeps its file ^spq7dk4x state:open owner:agent #internal
- [ ] An option, off by default, deletes the output of old tool calls, with a preview of what would go. Only if compression is not enough ^dbtrm6wq state:open owner:agent #internal
- [ ] `run_events` (226 MiB) split by kind of event, then the largest kind made smaller ^dbevt8hj state:open owner:agent #internal
- [ ] Backups take 1.3 GB, and a 188 MiB copy of the usage table from 2026-12-17 looks left over. Ask the owner before deleting it ^dbbkp9cy state:open owner:agent #internal
- [ ] Not measured yet: browser storage outside one Chrome profile, Durable Object storage, and the landing and fleet ledgers ^dbmsr3ve state:open owner:agent #internal
- [ ] The `sql-plans` check misses a statement put together from a function's fragment: the search check grouped by `m.id`, so every piece of 200 walked the ids of all 798,746 messages (120 ms instead of 1.6), and the check stayed green. Read such statements too, or name them as unread ^dbgrp5wk state:open owner:agent #internal
- [x] A stop named the wrong work: after a traced call ended, what ran next untraced, its statements too, was counted for the span around that call until traced work ran again. Found on the stop of 646 ms at 04:14:32 on 2026-12-26, read as `shell-hook check`. The recorder now looks after each step whether the fiber is still under its tracer; time that belongs to nobody is `unnamedMs` ^dbstpw7k state:landed owner:agent rev:17d8bb9d906a #internal
- [ ] Spans of a plugin's background work never reach `traces.list`: the store's tracer is given to operation calls only, so `runs convert lists` and `threads search check` are kept nowhere. Shown by a test (2026-12-26). The stop recorder does use their names as the sender of a statement ^dbbgsp4n state:open owner:agent #internal
- [ ] Drop `decode_ms` and `decode_tokens` from `usage_hours` and `usage_thread_sums`: no figure is made from them since the speed under the message box has its own time (`023_usage_output_ms`), and new rows hold 0 there. Not started. To prove first: what the archived hours lose for good, because their calls are gone; how long the drop holds the server on a database of the live size, since it rewrites both tables; and the owner's yes (ask hn3zs4c5) ^dbdecms4 state:open owner:agent #internal
- [x] A verified backup every day with the free space a small disk has: today it asks for 3 times the database, and the clean-up that needs it was refused unseen. Hold one read, clone the file and its log (a stream where the disk has no clones), check the copy, keep two checked ones (a setting). An old one goes only after a newer one passed. Health names a pass that keeps failing. The proof comes first. Proof: `plugins/backup/src/daily-backup.ts` ^dbbkpfw7 state:landed rev:084395dcce62 owner:agent #internal
- [ ] Find out why `messages` grows so fast. It is the largest part of the database, so removing old runs will not stop the growth. On the first clone of ^dbbkpfw7 only, sizes and counts, no contents: size per table, bytes per day and per kind of part, the largest threads. Then propose what is stored smaller or not at all, with an estimate. Deletes nothing ^dbmsggr7 state:open owner:agent #internal
- [ ] Many folders of finished threads whose change titles are all on main are still refused by the ordinary removal. Compare their content with main, read only: one list "content is on main", one "differs". Folders with pictures or notes nobody reviewed stay out of the command for the owner. Starts after ^dbbkpfw7 has landed ^dbfdr91c state:open owner:agent #internal
- [ ] The database keeps for good only what a person needs later: usage, what people wrote, final answers, titles, asks. Working detail of finished turns (tool output, tool inputs, reasoning) moves to compressed files after a few days and goes for good after two weeks, both as settings. The owner said yes to deleting after 14 days (2026-12-28); waits until ^dbbkpfw7 has made a checked backup ^dbkeep7t state:open owner:agent #internal
- [ ] Start the shared jj repository afresh from GitHub, so its old steps and views end. Only once everything needed has landed or is pushed, and with the owner's go: every workspace has to be made again. See ^gkpr7n4c for the time until then ^jjfrsh7k state:open owner:agent #internal
- [ ] The backup's reading of free space gives up after 10 seconds and tries once more; no test shows a reading that hangs. Add one with a program that never answers ^dbdfhng4 state:open owner:agent #internal
- [ ] Two servers of one home at the same moment: the loser can overwrite the winner's gate record, because the record is written in place. Write it beside and rename it, and look again at who owns it afterwards. Found by reading, not seen ^dbgtrc2w state:open owner:agent #internal
- [ ] A person's `notre backup create` that is killed leaves its unfinished archive in a hidden folder nobody names or removes; only the daily backup clears its own. Say so on the Health page or clear it by its recorded name ^dbmnk7pt state:open owner:agent #internal
- [ ] Between the last look at a backup's name and its rename lie a few milliseconds in which another program could make that file; it would be replaced. The same holds for its `.verified.json`. A hard link refuses that, but needs another way on disks without links ^dbrnm4gp state:open owner:agent #internal
- [ ] The daily backup is kept out of short commands only by its start delay of ten minutes. Start it only in a process that serves ^dbsrv6dy state:open owner:agent #internal
- [ ] A recorded backup is trusted by size and time alone, and a scratch folder named by the caller is removed with everything in it even when it was there before. No caller does either wrong today ^dbtrs9kz state:open owner:agent #internal
- [ ] A disk that writes under about 20 MB a second never finishes the daily copy in its time limit; the Health page then names the failed copy each week. Measure the disk's speed instead of a fixed limit ^dbsnd3kq state:open owner:agent #internal
- [ ] A person's `notre backup create` in the build for Bun still writes the copy on the server's own connection and is not held to the small-disk way. Needs a Bun run to prove either ^dbbvn8hx state:open owner:agent #internal
- [ ] Guards of the new backup that no test reaches yet: `clone-refused`, `fold-incomplete`, `log-replaced`, `copy-too-old`, `counts-differ` and the 2 hour limit in the product (the proof in `poc/backup-held-read` covers some of them on its own code) ^dbgvt5mn state:open owner:agent #internal
- [ ] The new backup reads its archive back right after writing it, so the system may answer from memory and not from the disk. Two kept backups are the protection today; reading past the cache would prove more, once a way exists on macOS and Linux ^dbrdbk6c state:open owner:agent #internal

## Open work from the December 7 list

- [ ] **NOT STARTED** One planned full repack of the owner's shared repository `~/dev/maocode`, together with packing the old jj views: it waits for the owner's answer on those views and is not scheduled (orchestrator, 2026-12-24). Until then git leaves the big pack alone, see "Git does not rewrite the owner's shared repository by itself" in [09-decisions](../09-decisions.md) ^gkpr7n4c
  - Steps, at a quiet hour: stop if less than 5 GB is free; remove the `.keep` file; `git -C ~/dev/maocode repack -d -l --cruft --cruft-expiration=never --write-midx`; put a new `.keep` next to the new big pack; check that `main@origin`, one old jj operation and a `jj git fetch` still work.
- [ ] **PARTIAL** Free 40 GB on the owner's Mac (ask e3gv1k11) — 4.9 GB free became about 20 GB on 2026-12-24 by removing 58 landed thread workspaces and 9 landed hand-made folders; what is left is in use, unlanded or younger than 3 days: go through it again once those threads end ^d8kfr40g
- [ ] **PARTIAL** A session moved to another account no longer stays on the disk twice (ask e3gv1k11). Built 2026-12-24: `plugins/ai-accounts/src/session-carry.ts` clones the transcript (^carr7cpy), its side folder and its plan files on APFS, so a new carry takes no disk and the way back stays. Left: the copies made before it. ^c4rryd8p
  - [x] Scratch proof in `plugins/ai-accounts/test/session-carry.test.ts` (9 passed on Darwin). A staged clone with a divergent suffix preserves the older bytes, mode, access and modification times and owns fewer private bytes. Both originals keep their contents. Real copies still require owner approval.
  - On the owner's Mac on 2026-12-24, 170 sessions stood in several account folders and 284 older copies held 5.25 GiB of their own; each can become a clone of the newest copy, cut at the last shared byte with its own last bytes added, with the same checksum, mode and times (5.24 GiB back, tried on scratch copies only). It runs on the real folders only after the owner says yes, never on a session with a running turn
- [ ] **NOT STARTED** Test output in a finished thread's `.tmp` ends by itself (ask e3gv1k11): `leftovers.list` only knows workspaces of archived or gone threads, so a finished thread that nobody archives keeps its source archives, web builds and test homes. About 4.2 GB of `.tmp` was written between midnight and 09:15 on 2026-12-24. Decide which folders a thread may declare as made again, and offer those in Leftovers a day after its last run ^tmp7scr8
