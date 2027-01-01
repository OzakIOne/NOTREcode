---
work: plan
id: vnscr1pt
workstream: rcjhw814
short: Scripts
audience: internal
---

# Scripts outside the repository that still drive something

Owner ask `^6rwndw2c` (2026-12-24): "we DONT EVER want to have "random" scripts that are not versioned driving stuff when it
could just be done as plugins". The decision is in [09-decisions](../09-decisions.md). Read on every fleet host and on the
orchestrator's machine on 2026-12-24, without changing anything there. No host has a crontab.

Done: the landing scripts. The queue installs `land-git.sh`, `land-project.sh` and the `landq.sh` launcher on every host
itself, which retires the hand-run `install-lander.sh`.

## Items

- [ ] Put the fleet job runner (`fj`: detached jobs that wait for a slot and give way to a landing) into the heavy-work queue plugin code, so agents stop running a loose copy in each host's scratch folder ^fjrvnner
- [x] Point the queue's `retake_main` setting at `retake-main.ts` under node: it named the removed `.sh`, so every retake after a push failed since 16 December. Proven by the run after the push of 3282 on 24 December 2026, stopped after 6 minutes and commented out again: see `^retakegn` ^retakecf
- [ ] Make `retake-main.ts` wait while a landing gate or main's check runs on its host, between two groups and before its push: today it checks neither ^retakeyd
- [ ] Decide whether the retake commit goes through the queue: today it goes straight to main with pictures and stamps only, and a batch that is gating then gates again ^retakepb
- [ ] Switch `retake_main` on again in landq.conf once the hot reload, composition, landing plan and sync lines are in, the queue is idle, and `^retakeyd` and `^retakepb` are done; its first run retakes everything stale since 16 December, about 30 s a group on a fleet host ^retakegn
- [ ] Refuse or name a `retake_main` command whose script is gone, as `main_check` and `delete_landed` already are when the consumer starts ^retakeck
- [ ] Write the shard host table from landq.conf or a flag of `setup-lander.ts`: it is edited by hand on each lander, and the copies disagree on workers and speed ^shardtbx
- [ ] Prune old `.bak-` copies of the land script when a new one is installed, keeping the last few: over 30 sit on each lander ^bakprvne
- [x] Not built: a line that shares only prose with the other lane running beside it (ask e111fc74; the lead closed it on 24 December as not worth it). Over the last 400 landings 13 of 186 waiting lines shared only prose, 188 of 4637 waiting minutes; ignoring generated files as well adds 24 lines and 431 minutes; 94 lines shared code ^prsewayt
- [x] Count again how often a gate repeats after the other lane pushed first (ask 8be59a12; approved in 4ad972f5, with no lane rule: the repeated gate already asks the signed keys of `tooling/cache` on a selection made again). The planted case is a line of its own, `l-plan-regate-case` (`tooling/land-queue/test/moved-main.system.test.ts`). After 100 landings: over 10 repeated lane 2 gates (5 on 24 December), look at the passes one `package.json` ends ^regatekz
  - Counted 24 December 18:15, over the 108 lines pushed since 06:48: lane 2 gated again in place 10 times, so not over 10. 9 of them came before the first gate on top of another batch (13:02), 1 in the 49 pushes after it.
- [x] Take the "next push" wait out, counted as not worth it (ask 1dbea83f; approved in mail 4931f26e) ^nextpvsh
  - Built and on main as 0b0edae90109, seq 3356, 24 December.
  - When: after about 100 landings, counted from the consumer's first start on that commit or a later one, not from seq 3356.
  - What to count: the lines that lost twice or more, the minutes the other lane waited, and the second gates that wait caused.
  - Before it: 29 lines lost twice or more in the last 400 landings, 3 of them in the last 100.
  - Counted 24 December 18:15, over the 108 lines pushed since 06:48. Lines that lost twice: 4 (3387, 3389, 3403, 3404), all before the first gate on top of another batch (13:02). Waits: 1, of 256 s. Second gates it caused: 0.
  - That one wait protected nothing: the held lane had already pushed its commit a0fed37b9a98. A line that loses its push and is requeued never claims the next push, which is how 3403 and 3404 lost twice.
  - Since 13:02: 49 pushes, 2 lost pushes, no line twice, no wait. The gates on top of another batch seem to do its work.
  - Decided (mail 555ca5f1): take it out. Agree the files with the thread that changes the queue's code first (thread a01e41c2), and land it with the other queue-code changes, after the ten gates that thread counts.
  - Counted again 26 December, over the 430 lines pushed since 24 December 06:48: 5 waits, 1,080 s together (3383, 3647, 3651, 3736, 3842). 4 of the 5 held lines were green, waited, then had to gate again (3 min 19 s to 7 min 43 s).
  - Taken out in the commit that ticks this line: `src/next-push.ts` is gone, the lane tests are in `plugins/integration-queue/test/fleet-lane-decisions.test.ts` and `lane-stack.test.ts`.
- [ ] Decide on the loose cleanup scripts in the landers' script folder (`gc-remote.sh`, `sweep-remote.sh`, `vibe-cleanup.sh`): nothing found starts them, so delete them, or move what is still needed into the leftovers plugin ^sweepbjn
- [ ] Find where the thread server units and helpers on the Linux host come from (`notrecode-serve`, the busy inhibitor, the coordinator and live helpers under the product's old name, the VNC pair) and version the ones in use ^hstvnts0
- [ ] Delete the executor-era scripts and old queue copies beside the thread workspaces, after a person confirms: no launch agent names them and their last writes are from 2 to 18 December ^deadmacs
- [ ] Retire the lead's private folder (`land-runner.sh`, `land.sh`, `land-after.sh`, `deploy-lander`, `flash-seat.sh`, `cascade-keeper.sh`, `clean-stale-pkgdirs.sh`, `after-lander-fixes.sh`) with the old queue entry points, R8 of [one-landing-path](one-landing-path.md) ^eadtxxs0
- [ ] Run `tooling/land-queue/test/system-deadline-stub.sh` to its end in a test: `stub-watch.test.ts` only cuts it off, so its 23 checks run by hand alone (found with the 3280 restore fix, ask `^6rwndw2c`) ^stbrdwn2
- [ ] Cancelling or replacing a queued line asks for its reason, `replaced by <line>` or `dropped because …`, and `landq.sh status` lists the cancelled lines that have neither (the lead's request, mail f99e2cc4, 24 December 2026) decided: B — required reason on cancel/replace; prevents new unexplained cancels. ^cancwhy5
- [ ] A batch that ends in HOST_FAILED leaves a row in gates.jsonl on its lander: today `land-git.sh` sends that row to /dev/null, so the failed host's minutes are missing from every count (found with `^b7t3nw9r`, asked in mail a877ebe9) ^hstfrxw4
- [ ] The queue's status says "gated again" when a whole batch runs again without a withdrawn line, not "bisecting", and a withdrawn line's row says "withdrawn" with its word, `hold` or `replaced` (found with `^b7t3nw9r`, asked in mail f74f1962) ^bsctsay5
- [ ] Withdraw a line whose gate runs on a shared queue (`hold` or `replaced`, as ask `^b7t3nw9r` has it for one host): the store needs a word on the line that every host reads before its push, and the deployed worker an update. Until then `cancel` refuses a running line there and says so ^shrdwdrw
- [ ] Show one clean OpenCode seat, then use it again. The clean way is `ask-clean.sh` (ask-council skill), shown on a fake provider on 28 December 2026 with OpenCode 2.6.6; an empty XDG_CONFIG_HOME alone was not enough. One more real question, invented text, goes through the script once, on 29 December 2026 or later, with no provider and no subscription; the seat stays off until an answer has come through. "`opencode run` stays unused, by everybody, until a run is shown clean". ^pcdrnsd4

## Resume here

Start with `^fjrvnner`, the only loose script agents run every day. The retake is off until `^retakeyd` and `^retakepb` are done.
