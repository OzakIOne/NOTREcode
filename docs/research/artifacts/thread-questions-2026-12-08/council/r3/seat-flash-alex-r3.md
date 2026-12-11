Read-only scores. I ignored reference crop sharpness and scored the product pixels.

## Pair 1 — GitHub “Jump to conversation” vs ours S1

| Criterion   | Ref A / image 1 | Ours S1 / image 2 |
| ----------- | --------------: | ----------------: |
| Layout      |             8.5 |               7.3 |
| Density     |             8.5 |               6.6 |
| Type        |             8.0 |               7.1 |
| States      |             8.5 |               7.5 |
| Polish      |             8.0 |               7.4 |
| **Overall** |         **8.3** |           **7.2** |

**Three remaining gaps in ours**

1. **Rows are not scannable enough.** A 48 px row gives title + generic meta, but no asker, snippet, or reason the item exists. GitHub’s rows carry actor/time, excerpt, and status in one glance. Ours forces opening each row.
2. **The fixed 110 px state column is too detached.** “Needs you” floats far from the title, and the middle is mostly dead space. In the 720 lane this reads as a spreadsheet column more than a triage list.
3. **The open-list semantics are muddy.** Open (4) mixes question rows with the person’s workstream ask; three rows say “Needs you,” one says “Open,” but the difference is not explained. “New since Mon” is too quiet and section-level only.

**Round-2 over-correction?** Yes: the quieting of rows over-corrected. The section counts, chevron left, and folded Answered/History are good, but the list became too terse and too airy. The state column and “New since” treatment look tidy but weaken scanning.

**Ship:** Ref A. Better triage density and clearer item state, especially for unresolved work.

**Neither side gives a returning person enough:** neither shows “what changed since _my_ last visit” per item. Ours’ “New since Mon/today” marks a cohort, not the change, and all rows read “now.” That is not enough after days.

## Pair 2 — Linear activity panel vs ours S2

| Criterion   | Ref B / image 3 | Ours S2 / image 4 |
| ----------- | --------------: | ----------------: |
| Layout      |             8.6 |               7.2 |
| Density     |             8.4 |               6.9 |
| Type        |             8.4 |               6.9 |
| States      |             8.6 |               7.4 |
| Polish      |             8.8 |               7.3 |
| **Overall** |         **8.6** |           **7.1** |

**Three remaining gaps in ours**

1. **The Questions card is too narrow for its content.** “Show the last answer inline without opening the thread” wraps into a cramped two-line row; age “now” repeats down the right rail; “New today” fights the title. The card feels packed into a metadata sidebar rather than designed as a thread object.
2. **The answered state is not confirmed strongly enough.** “Latest answer” plus a thin rule and commit link is directionally right, but it still reads like another metadata block. A settled answer should feel closed/confirmed: explicit answered state, answer summary, and commit link in one block.
3. **Type scale and hierarchy split between thread and card.** The main thread is large and readable; the card drops to very small text and weak contrast. The relationship between “3 questions wait” and the rows below is good, but the card’s internal hierarchy is flatter than the thread’s.

**Round-2 over-correction?** The label removal on agent questions and “You asked” on the ask are good. Quieting the commit link is fine. The over-correction is density: too much metadata squeezed into the narrow card, with repeated “now” and a tiny “New today.”

**Ship:** Ref B on visual/activity hierarchy. Ours has the right product-specific card and the reply duplicate is gone, but it is not yet at the reference’s legibility or composition.

**Neither side does enough for a multi-day return:** neither has a true last-seen boundary, per-item change reason, or “mark seen” affordance. Section-level “New since” is a start, but it does not tell the person who answered what, or which row actually changed.

## Standalone scores: S3–S8

| Cell                      |   Score | Why                                                                                                                                                                                                      |
| ------------------------- | ------: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **S3 expanded open row**  | **7.5** | Clear choices above typed answer, helper and Answer/Skip line work. Choice rows do not read like selectable radios, and the disabled Answer button is not strongly disabled.                             |
| **S4 Answered tab**       | **7.6** | Clean settled state, answer quote, commit link, folded Open/History. Slightly too quiet: confirmation is implied rather than clearly affirmed.                                                           |
| **S5 “You asked” filter** | **7.2** | Filter works and the one ask row is unambiguous. Still a lot of blank space, detached right status, and weak filter-context beyond the dropdown.                                                         |
| **S6 panel 390**          | **6.4** | Responsive structure is fine, but Open/Answered/History and Everyone are below 44 px; row titles are ellipsized (“Which mockup…”, “Show the last answer…”) because the fixed state column squeezes them. |
| **S7 thread 390**         | **7.0** | Good: the one-line context strip keeps the latest turn visible above the composer. Targets are borderline/small: strip, plus, select, and send are under 44; “scripted/default” truncates.               |
| **S8 sheet 390**          | **6.5** | Sheet is legible, has drag handle and clear Context header. But the first 60% stop covers the latest turn, so it fails the “latest turn visible” test. Rows and “Open in Questions” are under 44 px.     |

The 11th capture, `ours-thread-sheet-tall-390.png`, is not attached, so the second stop cannot be scored.

**Overall read:** Ours is cleaner and more systematic than the round-2 median, especially in section folding and the answered-state treatment, but it is still below 8 because of row scannability, narrow-card density, and phone target/clipping issues.
