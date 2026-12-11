Read-only. Scored current pixels; ignored the low resolution/crop of the reference screenshots. Overall scores are screen-level judgments, not arithmetic averages.

## Pair 1 — S1 (`ours-panel-1280.png`) vs reference A (`pair1-a.png`)

| Side        | Layout | Density | Type | States | Polish | Overall |
| ----------- | -----: | ------: | ---: | -----: | -----: | ------: |
| Reference A |    8.0 |     8.5 |  7.5 |    8.5 |    7.5 | **8.0** |
| Ours S1     |    7.0 |     5.5 |  6.5 |    6.5 |    6.0 | **6.4** |

**Three biggest gaps in ours**

1. **Row rhythm is too airy.** A two-line question row is ~68 px tall, and the list ends with a very large dead tail. Reference A keeps the same information tighter, so scanning two unresolved items and a folded resolved row is faster. The folded `Answered 1 >` / `History 1 >` lines are also too tall and too detached from the list.
2. **Status hierarchy is under-resolved.** `Needs you` is repeated as orange right-aligned text, `Open` is faint grey text, and the active tab is only a light fill. Reference A’s `Outdated` pill shows how a status can be compact but unmistakable. Ours needs a clearer state token, not just color/position.
3. **Folding is semantically weak.** The settled groups read like ordinary rows with a count floating far right; they lack a section-header/chevron treatment or icon. The `Open` tab also carries no count while `Answered` and `History` do, so the counting logic feels partial.

**Round-1 over-correction?** Yes: the “quiet” treatment went too far. The folded groups and statuses became too plain, so the screen reads flat rather than calm.

**Which side I’d ship:** Reference A’s structure. Ours is a usable product screen, but the compact grouped-count list and status pill are the better pattern. I would not ship ours at the 8 bar until the density and state language are tightened.

**Neither side does:** neither gives a returning user a clear “new since your last visit” divider/unread count. Both rely on age and state; a person back after days still has to infer what changed.

---

## Pair 2 — S2 (`ours-thread-1280.png`) vs reference B (`pair2-a.png`)

| Side        | Layout | Density | Type | States | Polish | Overall |
| ----------- | -----: | ------: | ---: | -----: | -----: | ------: |
| Reference B |    9.0 |     8.5 |  9.0 |    8.5 |    9.0 | **8.8** |
| Ours S2     |    7.0 |     6.8 |  6.4 |    6.5 |    6.8 | **6.8** |

**Three biggest gaps in ours**

1. **The Questions card is not visually a card.** It sits in the right rail as an indented section with dashed rules, no boundary/background, and competes weakly with `Where` and `Work`. The “one quiet card” fix was over-corrected into “no card.” Reference B’s context card has a clear container and internal hierarchy.
2. **Per-row state is missing.** The card says `3 questions wait`, then repeats `Asked you` under every row. It does not show which row is open/answered/waiting, and the newest answer is a nested grey line rather than a distinct answered state. The count is the only accent, but the rows need a second level of status.
3. **Rail type and focus hierarchy are too small/flat.** Context text is roughly 11–12 px and low contrast; spacing is tight. Meanwhile the main composer’s bright blue focus ring is the strongest element on the screen, pulling attention away from the Questions context. Increase rail type slightly, define the card, and quiet the composer focus until active.

**Round-1 over-correction?** Yes: the “quiet card” instruction was over-applied. It now needs a quiet boundary, not zero boundary, and a per-row state cue.

**Which side I’d ship:** Reference B for the panel treatment. Ours has the right information and product continuity, but B’s hierarchy, card containment and density are shippable; ours still reads as an under-styled sidebar section.

**Neither side does:** neither shows “new answer since you last opened this thread” or a last-seen divider. Linear gives chronology, ours gives a wait count; neither tells a returning person what specifically changed while they were away.

---

## S3–S8 standalone scores

| Cell                  | Layout | Density | Type | States | Polish | Overall |
| --------------------- | -----: | ------: | ---: | -----: | -----: | ------: |
| S3 expanded answer    |    8.0 |     7.4 |  7.7 |    7.8 |    7.8 | **7.7** |
| S4 Answered tab       |    7.0 |     6.5 |  7.0 |    7.2 |    7.0 | **6.9** |
| S5 “You asked” filter |    7.0 |     6.8 |  7.0 |    7.3 |    7.1 | **7.0** |
| S6 phone panel        |    7.3 |     7.3 |  7.3 |    7.2 |    7.2 | **7.2** |
| S7 phone thread       |    7.5 |     7.4 |  7.3 |    7.2 |    7.4 | **7.4** |
| S8 phone sheet        |    6.8 |     7.0 |  7.1 |    6.9 |    7.0 | **6.9** |

**S3:** strongest standalone cell. The expansion is clear and the disabled `Answer` plus `Skip` is understandable. Main gap: the two option tiles are just outlined blocks with no radio/check/selected state, so the confirmation model is less obvious than the disabled button suggests.

**S4:** answered content is readable, commit link is clear, but it is very sparse. Current pixels show folded `Open 4`, not the described `Open 3`; that count inconsistency should be checked. The answered row and folded rows need a tighter rhythm.

**S5:** filter state is clear and the single-row result is honest. It is sparse by nature, so not much to fault; the dropdown is doing most of the work.

**S6 phone panel:** no clipped text; search and rows are comfortable. But the `Open / Answered / History` tabs and `Everyone` dropdown are about 39 px high, below 44 px. The round-1 fit was over-compressed to keep everything on one row.

**S7 phone thread:** the one-line context strip is ~45 px, does not cover the conversation, and is a good pattern. But the composer’s model chip truncates to `s scripte...`, and composer icon targets are around 40 px rather than 44. The strip also lacks a `Questions` label/icon, so it reads more like a status line than a Questions entry point.

**S8 phone sheet:** text is not clipped, but the sheet opens below the thread header and runs effectively full-height, covering the conversation. That fails the “sheet that does not cover the conversation” check. Close and `Open in Questions` controls are ~38–40 px, and question rows are ~42 px, so it also misses 44 px targets.

**Bottom line:** no current cell reaches 8. S3 is closest at 7.7; S7 is the best phone cell at 7.4. S1 and S2 remain below the bar mainly because of density/hierarchy and the over-quieted card/state treatment, not because the flow is missing.
