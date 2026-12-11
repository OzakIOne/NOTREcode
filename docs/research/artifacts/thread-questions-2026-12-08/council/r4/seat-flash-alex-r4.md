## Pair 1 — S1 vs Reference A (GitHub “Jump to conversation”)

Judging structure, not the reference’s crop resolution.

| Side            | Layout | Density | Type | States | Polish | Overall |
| --------------- | -----: | ------: | ---: | -----: | -----: | ------: |
| Ref A — image 1 |    8.5 |     8.5 |  8.0 |    8.5 |    8.0 | **8.3** |
| Ours S1         |    7.6 |     6.8 |  7.3 |    7.7 |    7.5 | **7.4** |

**Three biggest remaining gaps in ours**

1. **The row reads too thin for a 48 px row.** Title is ~12 px, meta ~11 px, and the state word is the _last_ small item in the meta line. It is technically present, but it no longer reads “beside the title” in scan order; “Needs you” is easy to miss.
2. **The 720 px lane has too much dead weight.** Four rows leave most of the content area empty, and the only rhythm is a hairline separator. The list feels like a sparse settings list rather than a triage panel.
3. **“New since Mon” is detached and the dots do too little.** The line floats at the lane’s right edge above the list, while every row gets the same 6 px blue dot. It tells you _something changed_, not _what changed_ or _which change matters_.

**Round 3 over-correction:** yes, slightly. Moving state into the meta line made the row cleaner, but over-corrected it into the smallest, last-read item. The “New since Mon” treatment is also too quiet and spatially disconnected from the dots.

**Ship:** **Reference A.** It wins on unresolved/resolved structure and status pill clarity; ours is cleaner, but less decisive for scanning.

---

## Pair 2 — S2 vs Reference B (Linear activity/comments panel)

| Side            | Layout | Density | Type | States | Polish | Overall |
| --------------- | -----: | ------: | ---: | -----: | -----: | ------: |
| Ref B — image 3 |    9.2 |     9.1 |  9.2 |    9.0 |    9.3 | **9.1** |
| Ours S2         |    7.5 |     7.0 |  7.2 |    7.6 |    7.0 | **7.3** |

**Three biggest remaining gaps in ours**

1. **The 320 px Questions card is cramped.** Titles wrap, the right-side “now” creates a second alignment point, and most rows lose the state word entirely. Only the last row gets “You asked · Open,” so state scanning is inconsistent.
2. **Hierarchy inside the card is weak.** “Latest answer” and `commit 373bd54b` are quiet, but so is the answer content. The Work section below reads as another small module rather than a clearly subordinate block.
3. **Newness is over-muted.** “New since today” barely registers, every row has a dot plus “now,” and there is no aggregate “what is new” read. The thread-side scrollbar/overlay also adds visual noise near the messages.

**Round 3 over-correction:** yes. “New since today” was muted to the point of near-disappearance, and the “Latest answer” rule became so quiet that the answered row does not read as a distinct change event.

**Ship:** **Reference B.** It has far stronger grouping, rhythm, and scannable activity hierarchy. Ours is competent but still feels like a compressed sidebar, not a settled activity card.

---

## Standalone scores — S3 to S8

| Screen                       |   Score | Judgment                                                                                                                                                                                                                                                                                                 |
| ---------------------------- | ------: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S3 — open row expanded       | **7.2** | Radio choices are understandable, but they read as bare radios rather than full choice rows. The vertical gap between choices is large; the disabled Answer state is clear; no selected/hover state is visible in this capture, so the accent-border treatment cannot be credited.                       |
| S4 — Answered tab            | **7.3** | The answered row, reply, and quiet commit link are coherent, and the folded-section removal helps. Still very empty; the answer and commit link are almost too quiet relative to the question.                                                                                                           |
| S5 — “You asked” filter      | **7.1** | The filtered row is clear, with state and age visible. But the counted tabs collapse to 1/0/0, which makes the “one counted control” feel less stable, and the screen is mostly empty space.                                                                                                             |
| S6 — phone panel             | **6.9** | Layout is tidy and titles are not clipped, but **44 px targets fail**: tabs ~37 px, direction dropdown ~40 px, search ~36 px, top-bar icons smaller. Rows themselves are comfortable.                                                                                                                    |
| S7 — phone thread            | **7.2** | The one-line context strip works and the latest turn stays visible above the composer. No obvious text clipping, but the strip is roughly 40 px and top/composer icon targets are under 44 px.                                                                                                           |
| S8 — phone sheet, first stop | **7.1** | The sheet leaves the newest turn visible above it, which is the key win. No obvious clipping. But sheet rows are ~37–39 px, “Open in Questions” is ~32 px, and the close control is smaller than 44 px. The second-stop capture, `ours-thread-sheet-tall-390.png`, is not attached, so it is not scored. |

---

## Returning to a thread after days

Neither side fully solves the returning-user job. A person coming back after days needs a durable **“since your last visit” boundary**: what changed, what kind of change it was, who changed it, and a way to clear or mark seen. Reference A gives age and status well; ours gives dots and “New since Mon/today,” but not the event type.

The per-row dots plus “New since <day>” are **enough to spot that something is new, but not enough to triage a busy thread**. They answer “where should I look?” but not “what happened?” or “can I clear this?” I would add a compact aggregate such as “4 new since your last visit · 2 need you · 1 answer,” plus event-type wording on the row and a mark-as-seen affordance.
