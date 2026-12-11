Scored the current pixels, not a diff. The reference crops are judged for structure/hierarchy, not resolution.

## Pair 1 — S1 Questions panel vs GitHub “Jump to conversation”

| Criterion   |   Ref A | Ours S1 |
| ----------- | ------: | ------: |
| Layout      |     8.6 |     7.4 |
| Density     |     8.7 |     6.8 |
| Type        |     8.2 |     7.3 |
| States      |     8.5 |     7.2 |
| Polish      |     8.5 |     7.6 |
| **Overall** | **8.5** | **7.3** |

**Three biggest remaining gaps in ours**

1. **Row model is too thin for a “jump to conversation” list.** Ours is title + single metadata line + right-edge state. GitHub gives actor/avatar, time, snippet, file context, and a status pill in the same row. At 1280 ours leaves most of the row’s horizontal capacity and most of the page blank.
2. **State and newness are detached from the row.** `Needs you` / `Open` sit in a fixed 110 px right column, and `New since Mon` sits at the section header’s far right. There is no per-row unread/new/pill/icon, so after days the user still has to read every row to find what changed.
3. **The 720 px lane plus folded sections underuses the screen and flattens hierarchy.** `Open (4)` gets the space, while `Answered (1)` / `History (1)` become tiny folded rows with no preview or reason. The result is clean but under-informative compared with the reference’s compact dense panel.

**Round-2 over-correction:** yes — quieting the state into a fixed right column and moving newness to a section-level marker solved the “too busy” problem by making status too ambient. The 48 px row is not wrong, but paired with thin content it reads under-dense, not focused.

**Which I’d ship:** **Ref A**. For a jump menu, GitHub’s row density and local status pills are better at answering “what needs me here?” Ours is cleaner but slower to triage.

## Pair 2 — S2 thread Questions card vs Linear activity/comments

| Criterion   |   Ref B | Ours S2 |
| ----------- | ------: | ------: |
| Layout      |     8.8 |     7.6 |
| Density     |     8.6 |     7.1 |
| Type        |     8.8 |     7.5 |
| States      |     8.5 |     7.3 |
| Polish      |     8.9 |     7.7 |
| **Overall** | **8.7** | **7.5** |

**Three biggest remaining gaps in ours**

1. **The right rail is too uniformly small-type.** Three agent questions, the person’s ask, `Latest answer`, the answer, and the commit link all compete at nearly the same weight. `3 questions wait` is the one accent, but the commit link and “Latest answer” rule are so quiet they can be missed. Linear gives activity rows and embedded cards much clearer hierarchy.
2. **Agent questions are unlabeled, and the answered row is not strongly paired to its question.** `You asked` correctly labels the person’s ask, but the agent’s rows have no equivalent actor/role cue, and the latest-answer block reads as a separate mini-section rather than “this question got this answer.” S4 confirms the answer exists, but S2 does not make the pairing obvious at a glance.
3. **Density is imbalanced between the main thread and the rail.** The main chat is wide and sparse while the rail is compressed into small rows. Linear uses the activity panel as a composed column with breathing room; ours feels like a dense mini-list attached to a mostly empty chat.

**Round-2 over-correction:** yes — the “one accent” treatment over-corrected the secondary confirmation layer. `New today` and `3 questions wait` are good, but the commit link, answer rule, and row-level state are now too faint. Quiet is not the same as scannable.

**Which I’d ship:** **Ref B as the pattern** — its hierarchy and density are stronger. Ours S2 is the right information architecture for this product, but it is not yet at the reference’s polish.

## S3–S8 scored on their own

| Screen                              | Layout | Density | Type | States | Polish | Overall | Note                                                                                                                                                                                                                                                                                                  |
| ----------------------------------- | -----: | ------: | ---: | -----: | -----: | ------: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **S3 expanded open row**            |    8.0 |     7.4 |  7.6 |    7.2 |    7.7 | **7.6** | Clear stack of choices, textarea, disabled Answer, Skip. But the two choices look like plain outlined buttons, not selectable radio/option rows; no selected/focus state is visible.                                                                                                                  |
| **S4 Answered tab**                 |    7.5 |     6.9 |  7.4 |    7.4 |    7.6 | **7.4** | Answer appears once; good. Inline answer + commit link is understandable but small and low-weight; the `Answered` header and right state repeat rather than add. Very sparse.                                                                                                                         |
| **S5 direction filter “You asked”** |    7.3 |     6.8 |  7.4 |    7.2 |    7.5 | **7.2** | Filter is legible, but one row under `Open (1)` with vast emptiness gives no summary/reset cue and makes the filter feel like the list disappeared.                                                                                                                                                   |
| **S6 panel 390**                    |    7.3 |     7.1 |  7.5 |    7.0 |    7.4 | **7.2** | Fits, but the fixed right state column forces early title truncation. Tabs/dropdown are ~36 px high, below 44 px; chevrons are small. Row targets are okay; text is ellipsized, not clipped.                                                                                                          |
| **S7 thread 390**                   |    7.8 |     7.4 |  7.6 |    7.4 |    7.7 | **7.6** | Good single-column chat, latest turn visible above composer, context strip clear. `3 questions wait · 0 of 1 landed` is slightly jargon-y; strip/plus/send targets look borderline under 44 px.                                                                                                       |
| **S8 sheet 390**                    |    7.2 |     7.3 |  7.4 |    7.2 |    7.4 | **7.3** | Sheet is readable and dense. But at the 60% stop it covers the latest turn (`Behind a flag for one release.` is not visible above the sheet); it shows middle history instead. Some small controls/split button are under 44 px. No tall second-stop image is attached, so I cannot score that state. |

## What neither side gives a returning user

Neither gives a true **“since your last visit” delta**: last-seen time, per-row unread/new dots, what specifically changed — new question, new answer, withdrawn, now needs you — and a resume point. GitHub gives unresolved/resolved counts; Linear gives chronology; ours gives `New since Mon` / `New today` plus `now` timestamps. That is useful freshness, but not enough for triage after several days: the marker is at section/title level, not on the rows, and it does not say whether a row is new, newly answered, or merely old and still open. A per-row new/changed indicator plus a one-line digest would be the missing layer.
