---
work: plan
id: wfr00j48
workstream: rcjhw814
short: Friction
audience: internal
---

# What a week of friction still asks for (2026-12-26)

Owner's ask tp9ekv5r. The five most costly patterns are built as lines of their own; this is the rest of the ranked list. "In 58
threads" counts threads that met it. Counts come from the friction list, which held 23 to 26 December, unless a line names
seven days. The time lost was not measured.

- [ ] The shell answers "no matches found" when a pattern matches no file: 449 times in 58 threads. The fix of 24 December works in one shell tried; where the others come from is unknown. Starts with one such call and the shell it ran in (ask tp9ekv5r) ^wfr5zf62
- [ ] The shell answers "no such file": 392 times in 77 threads. Cause not looked into. Starts with sorting the paths by kind (deleted workspace, wrong folder, guessed name) (ask tp9ekv5r) ^wfr1vmht
- [ ] Slow answers over 30 s: `agents.send` 155 in 47 threads, `workspaces.create` 120 in 18, `agent.delegate` 94 in 18. Starts with one trace of each (ask tp9ekv5r) ^wfr5hq99
- [ ] Marking a request as built fails: 23 times in 7 threads, because it is a duplicate or its id is not found. The answer could name the request that holds it (ask tp9ekv5r) ^wfrvaj1e
- [ ] Pictures that no longer exist: 330 of 389 `fs.readImage` calls failed in seven days, and 39 `artifacts.copyNamed` in one thread. Starts with who asks for them (ask tp9ekv5r) ^wfrdt0be
- [ ] Noise in the friction list hides real signals: spent accounts counted as failures (`runs.body`, 148 in 25 threads), `runs.recover` counted as slow, `runs.get` for unknown runs 45,872 times in seven days (ask tp9ekv5r) ^wfr2j77j
- [ ] The weekly watchtower asks for a trigger that is not found (`triggers.get`; 551 calls in 24 hours). Starts with the caller (ask tp9ekv5r) ^wfr3cw0b
- [ ] The friction list keeps 5,000 events, about three days on a busy week, so a weekly look cannot cover its week. Keep counts per day for longer, or say in the answer how far back it reaches (ask tp9ekv5r) ^wfr70wve
- [x] What self-improve costs per call, measured on emi (run c9f345cca49422f9): 3.3 µs more on a mutation, nothing on a query, 186 µs more on a failed call it records (ask tp9ekv5r) ^wfryz1c6
- [x] Which written rules no longer help: Effect 5 and Toolchain 3 and 12 are shorter, each dropped sentence with a check shown to refuse the mistake (runs 0a27b5bd04c25f47, 9bfdb4c36c544078); the owner said yes on 26 December (ask tp9ekv5r) ^wfrsp8ed
- [x] The change that lets work items on main be linked, with the respelled ids (`feat/link-items-on-main`), is rebased, compared and checked: same words and ticks in the fourteen files, 131 unit tests (fleet run 5797e4eb93fd7564) and the typecheck (9db60523be5f3e79) green (ask tp9ekv5r) ^wfr7nk3h
- [ ] The word list that finds complaints was chosen on the messages it was measured on. On 2 January 2027, count hits and wrong hits on messages sent after 26 December only; if more than about one hit in four is wrong, narrow the list. The counts go here, never a message (ask tp9ekv5r) ^wfr2jan5
- [ ] Whether linking a thread to a work item is refused less in daily use: 149 of 464 calls were refused in the seven days before the change (`feat/link-items-on-main`). Count calls and refusals the same way on 2 January 2027, only from the moment the change is live, and say how many days that covers (asked by the orchestrator, mail bf02adab; ask tp9ekv5r) ^wfrzaag4
