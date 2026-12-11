OUGABOUGA Both maocode desktop views are below the 8 bar. Overall scores average the five criteria.

## SHOWCASE

### Pair 1 · Questions panel

| Image           | Layout | Density | Type | States | Polish | Overall /10 |
| --------------- | -----: | ------: | ---: | -----: | -----: | ----------: |
| #2 · maocode S1 |    7.0 |     8.0 |  7.0 |    7.0 |    7.0 |     **7.2** |
| #1 · GitHub     |    8.5 |     8.0 |  8.5 |    8.5 |    8.5 |     **8.4** |

1. The 48 px rows scan well. Across the 720 px lane, short titles sit several hundred pixels from their states. Bring search onto the list toolbar and tighten the distance from title to status.
2. The quiet treatment went too far on hierarchy. `Open (4)` reads like metadata, and `Needs you` describes urgency without showing where to answer. Give the section heading more weight and make the row action visible.
3. Tabs and counted folds repeat `Open`, `Answered`, and `History`. #6 also moves `Open` below `Answered`. One set of state controls with stable section order would make settled items easier to find.

**Ship #1’s list treatment.** The unresolved count gives a clear starting point, the file names ground each item, and resolved work folds to one counted row.

**Returning after days.** Both views leave the last-read boundary implicit. `New since Mon` gives a calendar cutoff. A returning reader needs to see which questions arrived, which were settled or withdrawn, and which still need their answer.

### Pair 2 · Thread Questions card

| Image           | Layout | Density | Type | States | Polish | Overall /10 |
| --------------- | -----: | ------: | ---: | -----: | -----: | ----------: |
| #4 · maocode S2 |    7.5 |     7.5 |  7.0 |    6.5 |    7.0 |     **7.1** |
| #3 · Linear     |    8.5 |     8.0 |  9.0 |    8.0 |    9.0 |     **8.5** |

1. The three waiting prompts sit on roughly 28 px centers and read like plain text. Removing repeated labels went too far here. Give the three a shared action cue and keep `You asked · In progress` on the person’s own row.
2. The recorded answer is easy to skim past. The answer text and gray commit recede, and the single flag reply reads as ordinary chat beside a still-waiting flag question. Give the answer more weight and visibly link the confirmation to its question.
3. Blue `New today` competes with amber `3 questions wait` in the narrow header. Put freshness on the rows it applies to so the header count can carry the urgency.

**Ship #3’s side-panel treatment.** Author and time anchor the prompt, the result has clear typographic weight, and the linked work reads as a distinct item.

**Returning after days.** Both views leave the reader to reconstruct what happened since their last visit. #3 timestamps events. #4’s `New today` covers one day, and `Latest answer` surfaces one decision. A returning reader needs the intervening decisions, anything still blocking work, and a jump to each source turn.

### S3–S8 · Standalone scores

| Image                | Layout | Density | Type | States | Polish | Overall /10 |
| -------------------- | -----: | ------: | ---: | -----: | -----: | ----------: |
| #5 · S3 Answer form  |    7.5 |     7.0 |  7.5 |    7.0 |    7.0 |     **7.2** |
| #6 · S4 Answered     |    7.0 |     7.5 |  7.0 |    8.0 |    7.0 |     **7.3** |
| #7 · S5 Direction    |    7.0 |     7.5 |  7.0 |    7.5 |    7.0 |     **7.2** |
| #8 · S6 Phone list   |    7.5 |     8.0 |  6.5 |    7.0 |    7.0 |     **7.2** |
| #9 · S7 Phone thread |    8.0 |     8.0 |  7.5 |    8.0 |    7.5 |     **7.8** |
| #10 · S8 Phone sheet |    6.0 |     7.5 |  7.5 |    7.0 |    7.0 |     **7.0** |

1. **#5.** The disabled `Answer` and helper explain the prerequisite. The outlined choices look like fields. A radio or check affordance would make selection clearer.
2. **#6.** The named commit gives the decision a traceable outcome. The answer itself should be easier to pick out than the commit. This frame shows the API decision.
3. **#7.** `You asked`, one matching row, and `Open (1)` agree. The row’s generic `Open` loses the `In progress` detail visible in #4.
4. **#8.** Search and filters appear at least 44 px tall, with roughly 49 px question rows. The mockup question and the person’s ask both end in ellipses.
5. **#9.** The context strip appears 44 px tall. Its label and the latest reply fit. The model name truncates, and an earlier bubble is cut by the scroll viewport.
6. **#10.** Question rows have roughly 44 px of space, the split footer action appears 44 px tall, and the card text fits. **The sheet fails the latest-turn check.** It starts around y339 and covers the reply visible around y493 in #9.

⚠ Actual tap bounds, submit-to-confirmation behavior, and the second sheet stop are unverified from the supplied frames.
