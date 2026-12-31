# 41 — Moving the duplicates onto the building blocks

Status: building, read-first slices only (orchestrator, 2026-12-31). Runs after the building block each slice moves onto
(owner, 2026-12-30: refactor the duplicates once the building blocks are done). Audit in [plan 34](34-duplicate-systems.md).

Resume here: the reads R10 (invitations), R11 (fan-outs and outboxes) and R13 (display diffs) run as executors (threads cd49e30b, 15892f0f, a63913f9); their verdicts fold in here. Every other slice waits for plans 35–40. Council rounds 1–2 folded in (two seats, Flash skipped by decision).

## Order of the plans

1. [35](35-sync-engines.md) sync engines (name by megacook, then S1–S5; E1–E3 in parallel)
2. [36](36-presence-channel.md) presence channel (independent of 35; may run in parallel)
3. [37](37-anchored-comments.md) anchored comments (independent of 35; may run in parallel)
4. [38](38-shared-history.md) history and undo (after 35 S2)
5. [39](39-shared-text.md) shared text (after 35 S3, T2 after 36 P1/P6; then 35 S6–S7)
6. [40](40-plugin-storage.md) plugin storage (independent)
7. this plan, once plans 35–40 have all landed (owner, 2026-12-30: "whenever we done with the primitives stuff"); only the read-first slices R10, R11 and R13 may start earlier, since they change nothing

## Slices

Each slice copies the old rows in a migration, moves every caller in the same change and deletes the old table and
code (pre-release rule: no shims).

| Slice | What moves                                                                                                                                                             | After                  | Proof                                                                                                                                                                            |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1    | `drafts.cursor` → presence room `draft/<id>`; the caret leaves the edit stream                                                                                         | 36 P1, P5              | drafts web test: two tabs see each other's caret; `drafts.cursor` gone from `notre ops list` and from `remote-drafts.ts`                                                         |
| R2    | `sharedPanels.look`/`show` and `rooms.ts` → presence rooms `panel/<kind>/<id>`                                                                                         | 36 P1, P6              | board and pages tests green on rooms; `plugins/shared-panels/src/rooms.ts` deleted                                                                                               |
| R4    | `backlog_comments` → comments, anchor `backlog-item`; `external_id` kept as metadata, unique per source; restartable copy                                              | 37 C1–C3               | migration test: every old row lists under its item with author and time; killed halfway and run again, no row twice; two concurrent tracker imports of one comment store it once |
| R6    | `team_comments` → owner-hosted comments; restartable copy                                                                                                              | 37 C6                  | team tests green; killed halfway and run again, no row twice and each keeps its author; system test: a teammate's comment is stored on the thread's owner                        |
| R7    | Spaces page revisions → engine history; each move is a restartable migration (a crash halfway resumes, never duplicates)                                               | 35 S6, 38 H4–H5, 39 T1 | migration test: every old revision restores to the same text; killed after half the rows and run again, the count matches                                                        |
| R8    | Old notreui and board tables: carried by `^pgntab7x` and `^pgsc3ne8` (linked, not repeated)                                                                            | —                      | their own lines                                                                                                                                                                  |
| R10   | Invitations: one code seam (hashed, shown once, expiry, uses, revoke, audit) for members, team and invites                                                             | none (read first)      | first a read-only comparison of the three stores; then one contract test runs the same cases against each before and after                                                       |
| R11   | Plugin `PubSub` fan-outs that must cross processes → `@notrecode/events-bus`; the two server outboxes (plan 34 D18) read in the same pass                              | none (read first)      | a list of each with "in-process only" or "crosses processes"; a moved one gets a two-process test on a fleet host                                                                |
| R12   | Tiny plugin stores (a few keys, no queries) → plugin storage; the copy migration stays until the owner's release cut and does nothing when the old table never existed | 40 K1–K3               | per plugin: migration test reads the same values back; a fresh install runs the copy migration without error; the old table's create migration deleted                           |
| R13   | Display diffs (backlog LCS, memory word diff) → one diff, if plan 34 D20's read finds the same job                                                                     | none (read first)      | the read's verdict; if merged, both views' tests green on the one diff                                                                                                           |

## Out of scope

Workstream building on backlog (plan 34 DS4, its own slices, not a refactor of a duplicate); runners, notifications, rosters and federation vs
multiplayer (kept, plan 34 D8, D13–D15); iframe panels (another thread).

## Council

Seats Claude Opus 5.6 and GPT 6.3 Astra, read-only, invented data only; rounds kept in `.tmp/council/2026-12-30/r1` and
`r2` of the planning workspace (`council:check` passed both). Two seats: the DeepSeek Flash seat was skipped by the
orchestrator's decision (2026-12-30), and the owner read the plans on these two.

| Round                 | Opus | Astra | Median |
| --------------------- | ---- | ----- | ------ |
| 1 (first draft)       | 5    | 6     | 5.5    |
| 2 (round 1 folded in) | 7    | 7     | 7      |

Every round-2 finding was checked against the code and folded in this revision. Open: no round 3 was run on this last fold. The read-first slices (R10, R11, R13) decide their own verdicts.
