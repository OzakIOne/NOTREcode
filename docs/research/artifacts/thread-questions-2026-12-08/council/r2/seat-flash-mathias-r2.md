## Pair 1 — S1 vs Reference A

| Side        | Layout | Density | Type | States | Polish | Overall |
| ----------- | -----: | ------: | ---: | -----: | -----: | ------: |
| Reference A |    8.5 |     8.5 |  8.0 |    9.0 |    8.5 | **8.5** |
| Ours S1     |    6.5 |     5.8 |  6.5 |    6.3 |    6.7 | **6.4** |

**Three biggest remaining gaps in S1**

1. **Row scan path is weak.** The question is far left and “Needs you” floats at the far right edge; there is no avatar, asker identity, or compact state token near the content. Reference A keeps avatar, name, time, snippet, path, and status in a tight cluster.
2. **States are too quiet.** “Needs you” / “Open” are bare colored text; the active tab is subtle; Answered/History folded rows are just label + count + chevron. They read like navigation links, not settled groups with status.
3. **The list is under-dense for a queue.** Row height itself is not enormous, but the full-width runway and repeated one-line metadata make each row feel sparse. A returning user gets no preview of the folded groups, no last item, no “new since” cue.

**Over-correction?** Yes. The move to quiet two-line rows went too far: removing avatar/status/pill weight improved calmness but cost scanability. Keep the two-line model, but add back one identity element and one restrained state token per row.

**Ship:** Reference A today. S1 has the better fit for a persistent Questions surface, but its hierarchy and state language are not yet at the reference’s level.

---

## Pair 2 — S2 vs Reference B

| Side        | Layout | Density | Type | States | Polish | Overall |
| ----------- | -----: | ------: | ---: | -----: | -----: | ------: |
| Reference B |    9.2 |     9.0 |  9.0 |    9.2 |    9.3 | **9.1** |
| Ours S2     |    7.2 |     6.4 |  6.6 |    5.9 |    6.8 | **6.6** |

**Three biggest remaining gaps in S2**

1. **The answered question is not visually distinct from the three open ones.** “Asked you → ‘No: keep it one more release.’” is rendered at nearly the same weight as metadata. The card says “3 questions wait” but does not clearly show which three are waiting and which one is answered.
2. **No asker/time provenance per row.** “Asked you” repeats four times, but there is no avatar, no per-question age, and no answer author/time. The commit link is useful, but it does not replace “who answered, when.”
3. **The answer is subordinate to the commit link.** The blue commit link has more visual pull than the answer itself. The newest answer should be readable as an answer, with the commit link secondary and clearly attached.

**Over-correction?** Yes. The “one quiet card” direction is right, but it over-corrected on accent: the answered row now reads like another metadata line. A single small check/“Answered” token and a slightly clearer answer line would fix it without making the card noisy.

**Ship:** Reference B. Ours is legible and fits the context-rail role, but it under-informs: the user cannot tell at a glance what changed, what is unanswered, or who answered what.

---

## S3–S8 standalone scores

| Cell                    | Layout | Density | Type | States | Polish | Overall | Note                                                                                                                                                                                        |
| ----------------------- | -----: | ------: | ---: | -----: | -----: | ------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **S3** open expanded    |    6.8 |     5.5 |  6.5 |    6.3 |    6.4 | **6.3** | Choices look like fields, not selectable options; no radio/check. Answer/Skip are small and the confirmation model is weak. Full-width form is over-wide.                                   |
| **S4** Answered tab     |    7.1 |     5.8 |  6.6 |    7.1 |    6.6 | **6.6** | Answer and commit are present and clear enough, but no answerer/time; “Answered” is disconnected at far right; huge empty canvas.                                                           |
| **S5** direction filter |    6.8 |     5.0 |  6.4 |    6.1 |    6.4 | **6.2** | Filter selection is clear, but the one row drops its age, and there is no summary/clear-filter affordance.                                                                                  |
| **S6** phone panel      |    7.0 |     6.5 |  6.5 |    6.3 |    6.3 | **6.5** | No clipped text; list rows are ~47–52 px. Search/tabs/select are ~41–42 px and top-bar close/overflow are well under 44 px.                                                                 |
| **S7** phone thread     |    7.5 |     6.8 |  6.7 |    6.6 |    7.0 | **6.9** | No clipping; strip does not cover the conversation. Context strip is ~41 px and several composer icons are <44 px.                                                                          |
| **S8** phone sheet      |    5.5 |     6.4 |  6.5 |    6.2 |    6.3 | **5.9** | Fails the sheet criterion: it starts below the thread header and covers the conversation and composer. Close/question rows are below 44 px. Text is not clipped, but the context is hidden. |

**Phone target verdict:** S6 rows largely pass 44 px; controls do not consistently. S7 is the best phone cell, but still misses 44 px on the strip and some controls. S8 fails the “does not cover the conversation” requirement outright—it should be a half-sheet/inline expansion or leave the thread visible.

---

## What neither side does well for a returning user

Neither side gives a durable **“since you last looked”** baseline: unread/new markers, “what changed since Tuesday,” or a compact summary of answered-since-last-view versus still-waiting. A person returning after days also needs **answered-by / answered-at** and a direct link from the answer to the exact thread/commit. Relative ages alone are not enough; absolute timestamps plus a last-seen marker would prevent re-reading the whole list.
