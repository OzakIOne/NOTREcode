# 41 — Moving the duplicates onto the building blocks

Status: building, read-first slices only (orchestrator, 2026-12-31). Runs after the building block each slice moves onto
(owner, 2026-12-30: refactor the duplicates once the building blocks are done). Audit in [plan 34](34-duplicate-systems.md).

Resume here: the reads R10, R11 and R13 are done and folded in below (reports in `.tmp/plan41/2026-12-31/` of the planning workspace). R11b is done too: thirteen store-backed watches miss writes from another server process on the same home (slice R11c). R10a, R11c and R13a are building slices and wait like the others. Every other slice waits for plans 35–40. Council rounds 1–2 folded in (two seats, Flash skipped by decision).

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

| Slice | What moves                                                                                                                                                                                                                                                 | After                  | Proof                                                                                                                                                                            |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1    | `drafts.cursor` → presence room `draft/<id>`; the caret leaves the edit stream                                                                                                                                                                             | 36 P1, P5              | drafts web test: two tabs see each other's caret; `drafts.cursor` gone from `notre ops list` and from `remote-drafts.ts`                                                         |
| R2    | `sharedPanels.look`/`show` and `rooms.ts` → presence rooms `panel/<kind>/<id>`                                                                                                                                                                             | 36 P1, P6              | board and pages tests green on rooms; `plugins/shared-panels/src/rooms.ts` deleted                                                                                               |
| R4    | `backlog_comments` → comments, anchor `backlog-item`; `external_id` kept as metadata, unique per source; restartable copy                                                                                                                                  | 37 C1–C3               | migration test: every old row lists under its item with author and time; killed halfway and run again, no row twice; two concurrent tracker imports of one comment store it once |
| R6    | `team_comments` → owner-hosted comments; restartable copy                                                                                                                                                                                                  | 37 C6                  | team tests green; killed halfway and run again, no row twice and each keeps its author; system test: a teammate's comment is stored on the thread's owner                        |
| R7    | Spaces page revisions → engine history; each move is a restartable migration (a crash halfway resumes, never duplicates)                                                                                                                                   | 35 S6, 38 H4–H5, 39 T1 | migration test: every old revision restores to the same text; killed after half the rows and run again, the count matches                                                        |
| R8    | Old notreui and board tables: carried by `^pgntab7x` and `^pgsc3ne8` (linked, not repeated)                                                                                                                                                                | —                      | their own lines                                                                                                                                                                  |
| R10   | Invitations: read done (2026-12-31), verdict **partly**, see below                                                                                                                                                                                         | —                      | read report R10                                                                                                                                                                  |
| R10a  | One code library (mint, hash, single-use claim with expiry, revoke flag, optional audit sink) used by members, team and invites; each plugin keeps its table and grant                                                                                     | plans 35–40            | the 16 contract cases of the R10 report run against the three stores before the move and give the same results after                                                             |
| R11   | Fan-outs and outboxes: read done (2026-12-31), verdicts below                                                                                                                                                                                              | —                      | read report R11                                                                                                                                                                  |
| R11b  | Read done (2026-12-31): who writes the store behind the 20 unknown fan-outs, verdict below                                                                                                                                                                 | —                      | read report R11b                                                                                                                                                                 |
| R11c  | The store-backed watches R11b found not covered publish each committed write where another process hears it (the plan 35 engine's change feed where it covers the data, else `@notrecode/events-bus`); a short re-read stays only where the bus may be off | plans 35–40            | per moved watch, a two-process test on a fleet host: a write in one server process reaches a watch in the other                                                                  |
| R12   | Tiny plugin stores (a few keys, no queries) → plugin storage; the copy migration stays until the owner's release cut and does nothing when the old table never existed                                                                                     | 40 K1–K3               | per plugin: migration test reads the same values back; a fresh install runs the copy migration without error; the old table's create migration deleted                           |
| R13   | Display diffs: read done (2026-12-31), verdict **merge**, see below                                                                                                                                                                                        | —                      | read report R13                                                                                                                                                                  |
| R13a  | Backlog line diff and memory word diff → one wrapper over Effect `TextDiff` with a `maxEdits` bound; both old LCS copies deleted                                                                                                                           | plans 35–40            | backlog history tests and memory word-diff tests green on the wrapper; a new test shows a long input stays bounded                                                               |

## Read verdicts (2026-12-31)

**R10, invitations (plan 34 D9): partly.** The three stores share code minting, hashing (SHA-256 hex), the
single-use claim with expiry (the same `UPDATE … WHERE claimed IS NULL AND revoked IS NULL AND expires_at > ?` in
members and team), a revoke flag and an audit sink. What a claim grants, what revoke undoes, re-showing the secret
and the multi-use count stay in each plugin. Seam: a small library package with no operations (minting and hashing
are not business logic; each plugin's operations stay the entry points). Share links and relay pairing keep their
tables and may use the hash function. The findings for R10a are in the read report.

**R11, fan-outs (plan 34 D12): no move yet.** Of the plugin `PubSub` sites, about half are in-process only; four
cross processes and each already has a poll or store read that covers a miss (relay revoke, three runs signals);
the rest are store-backed and their writers in other processes were not traced (R11b). None is a cross-process bus.

**R11b, the unknown fan-outs: thirteen not covered.** A watch subscribes to its plugin's `PubSub`, reads once,
and never hears a write another server process on the same home makes: agent mail, backlog, `questions.watch`,
comments, task collab, participants, triggers' listed view, goals, thread notifications, watchtower, the workstream
board, plain landing-queue entries and pull-request badges (partly). Covered already: budgets (5-minute tick),
portals (5-second row check), triggers' supervisor (5-second reconcile), the asks stream (file watch); in-process
only: the fleet coordinator, panel rooms, pull-request refetch signals. Separate finding: the fleet host roster is
read from its file once and written back whole, so one process can overwrite another's pause or note
(`plugins/fleet/src/host-roster.ts`, checked by the planner); it is a bug to fix on its own, not part of R11c.

**R11, server outboxes (plan 34 D18): keep apart.** Chat mirroring is at-least-once with per-row backoff and a
give-up; email holds a lease and marks a lapsed send `uncertain` rather than sending twice; the routed relay table
is an event log with a cumulative ack, not a send queue. Two opposite duplicate policies, one shared piece of
arithmetic (a capped doubling delay). No seam. Findings:

- `chat_outbox` posts before it settles and has no sending state: a crash between the two posts the message twice;
- no prune of settled `chat_outbox` rows was found (unknown);
- the routed relay table drops its oldest rows past its per-server cap without saying so.

**R13, text diffs (plan 34 D20): merge the display diffs, keep the drafts diff.** Backlog and memory run the same
LCS over lines and words for a person to read; Effect `TextDiff` (already in the tree, no caller yet) replaces both
with one bounded script. Drafts' span diff turns one edit into one CRDT span and must stay linear: keep it, and keep
its join helper. The checkpoints LCS and the notreui prefix-and-suffix diff may move to the same wrapper later.
Unknown until run: whether Effect's tie-breaking keeps the memory test's exact run lists.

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

Every round-2 finding was checked against the code and folded in this revision. Open: no round 3 was run on this last fold. The read-first slices R10, R11 and R13 gave their verdicts (above) without a council round: they are reads with file and line citations, checked by the planner.
