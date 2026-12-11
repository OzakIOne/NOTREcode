# Improve, built (r85 forms round, 2026-12-07)

The owner's decisions for Settings › Improve and how the screen now reads. Design and references are in
[settings-forms-2026-12-07.md](settings-forms-2026-12-07.md) (§ Improve); this note records what was built, the captures,
and the visual council rounds.

## Decision (owner, 2026-12-07)

1. One primary, **Fix with an agent**, on every finding: starts a thread whose first message is the finding as a task.
2. One secondary, **Dismiss**, with a reason chosen inline.
3. **Apply this patch** only on a finding that carries a patch, diff shown inline before it applies, no dialog.
4. A finding's thread does not open by itself (several may be started in a row); the row's Open link is enough.
5. Thread titles are plain prose, no `fix:` prefix.

## What the section shows

| Element       | Now                                                                            | Reference                            |
| ------------- | ------------------------------------------------------------------------------ | ------------------------------------ |
| Row order     | target word (TEST, PLUGIN FIX…), title, facts, one example + "N more", actions | Dependabot (badge then title)        |
| Title         | the proposed change, never the raw key                                         | Dependabot, Sentry (issue title)     |
| Evidence      | one example and the count; the other quotes, events and proof behind Show all  | Sentry (one representative event)    |
| Primary       | Fix with an agent                                                              | Dependabot "Create security update"  |
| Secondary     | Dismiss → four reasons in the row                                              | Dependabot, Sentry dismissal flow    |
| Patch finding | Apply this patch… folds the diff out; "Write these files" applies it           | — (no reference: no-dialog decision) |
| Dismissed     | notice keeps Undo                                                              | Linear's undo toast                  |

## Captures

`apps/web/artifacts/improve-r85/`, one scratch instance (scripted model, scratch home), findings seeded with real
`improve.record` + `improve review`:

| File                           | Viewport | State                            |
| ------------------------------ | -------- | -------------------------------- |
| `improve-findings-desktop.png` | 1280×800 | three open findings              |
| `improve-findings-phone.png`   | 390×844  | the same, actions full width     |
| `improve-dismiss-desktop.png`  | 1280×800 | one row's dismissal reasons open |
| `improve-dismiss-phone.png`    | 390×844  | the same                         |

The **Apply fold is not captured**: only a model-refined review makes a patch-carrying finding, so no rule-made finding
in a scratch run has one. The fold is proven by `plugins/self-improve/test/improve-decisions.effect.test.ts` ("a patch
folds out in the row and the second click writes it"). A `?improve-states` proof page was written to capture it and
dropped the same day: the page rendered empty under the dev server, and its cost outgrew its value.

## Visual council

References, downloaded from the products' public docs (saved in `.tmp/refs/`, not committed):

| File                             | Source                                                                                                                                                                                 |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sentry-issues-list.png`         | <https://docs.sentry.io/product/issues/> (`/mdx-images/issue_page-JGVV74ZR.png`)                                                                                                       |
| `dependabot-alert-list.png`      | <https://docs.github.com/en/code-security/how-tos/manage-security-alerts/manage-dependabot-alerts/view-dependabot-alerts> (`dependabot-alerts-filters-checkbox-with-reachability.png`) |
| `dependabot-dismissal.png`       | same page (`dependabot-alerts-dismissal-comment.png`)                                                                                                                                  |
| `dependabot-security-update.png` | same page (`create-dependabot-security-update-button-ungrouped.png`)                                                                                                                   |
| `vscode-settings-editor.png`     | <https://code.visualstudio.com/docs/configure/settings>                                                                                                                                |
| `linear-triage-1..3.png`         | <https://linear.app/docs/triage> (AVIF on the site, converted to PNG)                                                                                                                  |

### Round 1 (invalid)

Seats: Flash (mathias), Flash (alex), Sol. Each got "a" and "b" folders. All three saw an empty "Reading settings…"
pane as "a": the reference cell was captured before its section finished loading, so the comparison was ours (7, 7, 7)
against nothing. The per-seat scores are not counted.

### Round 2 (real references)

Pairs: (1) `a-issues.png` = Sentry's issue list, `b-findings.png` = ours; (2) `c-alert.png` + `c-dismiss.png` =
Dependabot's alert and dismissal, `d-actions.png` = ours. Seats: Flash (mathias), Flash (alex), Sol. Our side and the
reference side are named after the answer, by the counts each seat gave.

| Seat          | pair 1 (list)  | pair 2 (actions)   | our scores (1) / (2)  | median (ours) |
| ------------- | -------------- | ------------------ | --------------------- | ------------- |
| Flash mathias | shipped Sentry | shipped Dependabot | 5 6 7 9 5 / 5 7 7 7 5 | 6 / 7         |
| Flash alex    | shipped ours   | shipped Dependabot | 6 5 6 8 5 / 6 6 7 7 6 | 6 / 6.6       |
| Sol           | shipped Sentry | shipped Dependabot | 6 6 6 7 6 / 6 6 6 7 6 | 6 / 6.2       |

Named by all three: "2 more" wandering onto its own line and being clipped (fixed: one inline paragraph), the sidebar
and Settings chrome competing with the list (kept: the section lives inside the Settings shell), and the four dismissal
reasons reading as four submit buttons (fixed: one compact reason row, a one-line question, a quiet Cancel, the
consequence last).

### Round 3 (after those fixes)

Same pairs, same seats, fresh answer:

| Seat          | our scores (1) / (2)  | median (ours) |
| ------------- | --------------------- | ------------- |
| Flash mathias | 7 7 8 8 7 / 6 6 7 7 6 | 7 / 6.6       |
| Flash alex    | 6 6 7 8 5 / 7 7 7 8 6 | 7 / 7         |
| Sol           | 6 6 7 7 6 / 7 8 7 6 6 | 6.6 / 7       |

Arena scores are pair-relative: every seat scored one side higher on each pair. Our median stays under 8 (best 7), so
with the board at three rounds the Improve screen stops at the brief's stop rule (rule 11) and the scores go to the
lead; the remaining gap is named by the seats: (1) the Settings shell around the list (sidebar, search, filter) takes a
third of the width and all seats read it as clutter, which a section cannot remove; (2) the dismiss reasons are four
equal buttons where Dependabot offers a select plus a comment, and the owner's decision bans the dialog a select needs.

## Left

1. A bulk action over several findings ("Dismiss all duplicates") — not asked, not built.
2. A dismissal note: the CLI takes an optional reason note, the page stores the chip only.
3. Keyboard shortcuts on rows (Enter = Fix, D = Dismiss); the buttons are keyboard-reachable, the verbs are not bound.
