# VISION gaps, 2026-12-05

Every `○` / `◐` VISION row whose plan row is `DECIDED` (or that the owner asked for in a round) and that nothing
currently builds, ranked by value over cost. Read against `main@origin` at `omvrxysw` (2026-12-05 evening).

Sources for "decided": [fleet-priorities](fleet-priorities.md) (owner, 2026-12-01), the owner rounds in
[web-thread-ux](web-thread-ux.md), [plans/23](../23-dshfiles-review.md) ADAPT rows and
[dsh-gap-2026-12-04](dsh-gap-2026-12-04.md). Skipped as deferred or undecided: rows in [31-deferred](../31-deferred.md),
the fleet-priorities "deferred until core" list (1.30 slots everywhere, 10.56 dialog API, 10.57 mention providers), its
"never without the owner" list (1.21, 1.23, 8.3, 11.9, 11.11, 12.6, 13.10), rows with open owner decisions (2.24, 2.25:
six each), and areas other helpers own today (6.24 / 6.28 chat bridge, 13.12 secrets, 10.79 the rail, code mode).

Value: owner's daily use (H, M, L). Cost: S a day or less, M a few days, L a week or more.

## Ranked

| Rank | VISION | Gap (what nothing builds)                                                                                                        | Decided in                       | Value | Cost | Status after this pass                         |
| ---- | ------ | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | ----- | ---- | ---------------------------------------------- |
| 1    | 5.17   | Changed images in the review show "Binary file" instead of the picture                                                            | plans/23 ADAPT, dsh-gap rank 11  | M     | S    | Built: Review panel draws them (`yvklokpy`)    |
| 2    | 16.42  | Load evidence is written beside each red case, but nothing reads it across runs to name load-sensitive tests                      | fleet-priorities "agreed fleet"  | H     | S    | Built: `load-sensitive-main.ts` (`owtrlzly`)   |
| 3    | 5.18   | Land the thread's work from the end of the turn that finished it (a turn-footer action over `workspaces.integrate`)                | plans/23 ADAPT; b-header-plan S4 | H     | S–M  | Built: the turn footer reuses the header Land |
| 4    | 9.16   | Quota-aware scheduling: pick an account with capacity, skip exhausted ones, across machines                                       | fleet-priorities (high priority) | H     | M    | Open                                           |
| 5    | 5.16   | Filter the review diff by turn (per-turn change sets from checkpoints)                                                            | plans/23 ADOPT (`diffs-review`)  | M     | M    | Open                                           |
| 6    | 5.28   | Integration queue: regenerate generated files, union-merge compatible changes, rerun timeouts                                     | fleet-priorities                 | H     | M    | Open                                           |
| 7    | 10.19  | A button for a disabled plugin's feature is hidden or enables the plugin in one step                                              | VISION interfaces (owner)        | M     | M    | Open                                           |
| 8    | 16.12  | Every UI feature has a screenshot, checked automatically (`features:check` warns, cap 152, does not fail)                         | fleet-priorities item 5          | M     | M    | Open                                           |
| 9    | 16.11  | One user-facing vocabulary and design tokens only, both checked                                                                   | fleet-priorities item 5          | M     | M    | Open                                           |
| 10   | 9.9    | CPU, disk and concurrency budgets                                                                                                 | fleet-priorities item 6          | M     | M    | Open                                           |
| 11   | 5.20   | Where each thread's workspace sits in the change graph (the VCS graph exists; workspaces are not placed on it)                    | fleet-priorities item 6          | M     | M    | Open                                           |
| 12   | 10.83  | AI accounts, Agent directory and Agent toolkit panels as DSH's, each drawn by its plugin                                          | owner round (web-thread-ux)      | M     | M    | Open                                           |
| 13   | 10.81  | Audit that every web piece is drawn by the plugin owning its data, and the fixes                                                  | owner round; ui-ownership audit  | M     | M    | In progress elsewhere (web-ui-ownership-audit) |
| 14   | 3.30   | Planner → executor → lander as one product workflow                                                                               | fleet-priorities                 | H     | L    | Open                                           |
| 15   | 7.19   | Host-crash recovery across long and remote jobs without repeated side effects                                                     | fleet-priorities                 | H     | L    | Open                                           |
| 16   | 15.6   | maocode developed through maocode (the executor half failed on a real worker, 2026-12-01)                                         | fleet-priorities item 4          | H     | L    | Open                                           |
| 17   | 3.18   | An isolated, worker-local browser shown next to the thread                                                                        | fleet-priorities item 6          | M     | L    | Open                                           |
| 18   | 12.10  | Move a whole installation from local to cloud, keeping identities                                                                 | fleet-priorities item 6          | L     | L    | Open                                           |

## Status drift: VISION says not built, the code says otherwise

These rows read `○` (or a `missing:` that is now false) but `main@origin` builds them; each needs its line rewritten by
the lead, not new work.

| VISION | Row says              | Evidence on main                                                                                     |
| ------ | --------------------- | ---------------------------------------------------------------------------------------------------- |
| 2.16   | ○ What's new          | `plugins.whatsNew` (`plugins/plugin-manager/src/whats-new.ts`, `ui/whats-new.ts`)                    |
| 9.12   | ○ default effort      | `models.reasoningEfforts` per model id or provider prefix (`plugins/models/src/settings.ts`)         |
| 9.17   | ○ 5xx retry / switch  | `server`, `overloaded`, `rate-limited` are retryable and move along `fallbacks` (`models-plugin.ts`) |
| 13.16  | ○ sign-in default     | `web-auth` default: a loopback page opens straight in (`plugins/web-auth/src/settings.ts`)           |
| 10.26  | ○ processes view      | the `processes` panel kind (`plugins/processes/src/ui-metadata.ts`)                                  |
| 10.90  | ○ update offer        | the status-bar update chip with "N new revisions" (`plugin-manager/src/ui/update-chip.ts`)           |
| 10.92  | ○ goal above composer | `goals.row` dock item, edit, pause, stop (web-thread-ux J3)                                          |
| 10.93  | ○ fold long messages  | Show all N lines, older messages on scroll up, `timestamps` plugin (J2)                              |
| 10.95  | ○ @ chips             | composer and sent-message chips (K3, R13-D)                                                          |
| 10.96  | ○ effort and bell     | header route chip with effort and routes, the inbox notification center (K1)                         |
| 10.98  | ○ VCS look, confirms  | inline confirm card under each history move (K2)                                                     |
| 10.99  | ○ image menu          | Copy image, Download, Show in Finder (M3)                                                            |
| 10.100 | ○ plain git           | "VCS graph" reads and writes plain git (M4)                                                          |
| 10.101 | ○ any project folder  | `projects.browse` and the new-thread start bar (M7, R13-I)                                           |
| 10.102 | ○ tab spinner, bar    | docklayout `busy` tab and the one reconnect bar (M6)                                                 |
| 10.84  | ○ Settings like DSH   | Modified filter, sections, search (G6, R13-A); check what is still missing before rewriting          |

Rewritten 2026-12-06 after checking each against code and tests: 13 rows are `✓`; 10.84, 10.93 and 10.98 are `◐`
with what is still missing (inherit or override marks and the shared model picker; no fold for a message without line
breaks; graph lanes through expanded details and a drag label).

## Notes from the two builds

1. The scene viewer draws the Review island squeezed into a narrow right column at 1280
   (`scene-reviews-thread-diff-1280-dark.png` on main shows it too); the real panel is fine
   (`desktop-review-panel-04-image.png`).
2. `apps/web/test/scene-captures.system.test.ts` is stale on main: its name list holds 50 of the 111 declared scenes,
   and one phone scene before `reviews` times out in `scrollIntoViewIfNeeded`, so a full capture run never reaches the
   later plugins. `tooling/ui-scenes/index.json` had drifted too and is regenerated in `yvklokpy`.
