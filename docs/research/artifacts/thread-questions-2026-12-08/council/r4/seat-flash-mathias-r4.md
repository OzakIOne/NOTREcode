## Pair 1 — S1 vs image 1 (GitHub reference A)

| Side                  | Layout | Density | Type | States | Polish | Overall |
| --------------------- | -----: | ------: | ---: | -----: | -----: | ------: |
| Image 1 / reference A |    8.5 |     9.0 |  8.0 |    8.8 |    8.4 | **8.5** |
| S1 / ours             |    8.0 |     7.5 |  7.2 |    7.4 |    7.7 | **7.6** |

**Three biggest remaining gaps in S1**

1. **State is buried in metadata.** `Needs you` / `Open` sits as the last token in an 11-ish px `who · where · when · state` line. It does not read beside the title or as a status. The reference’s `Outdated` pill and section counts are much more scannable.
2. **Newness is not triageable.** Every row has the same 6 px dot, and `New since Mon` floats above the list with no clear relationship to the dots. The user cannot tell whether the dot means “new for you,” “changed by someone,” “new answer,” or simply “recent.”
3. **The row type scale is thin.** The 48 px two-line rows are clean but low-contrast: title, meta, date, and state all collapse into one small grey line. A slightly stronger title/status hierarchy, or a trailing state pill, would scan faster.

**Round-3 over-correction:** yes — the “state beside the title / one meta line” treatment over-compressed. State became just another dot-separated metadata token. Also, the per-row dot was applied so uniformly that it stops distinguishing new work.

**Which side I would ship:** Image 1’s structure. Ours is cleaner-looking, but the reference is better at sectioning, status, and rapid scanning.

**Returning-user note:** Neither side gives a real “what changed since your last visit” digest. GitHub gives unresolved/resolved counts and a status pill; ours gives a day label and dots. Dots plus `New since Mon` say _something is new_, but not _what happened_ or _what needs me_. Not enough for a days-later return.

---

## Pair 2 — S2 vs image 3 (Linear reference B)

| Side                  | Layout | Density | Type | States | Polish | Overall |
| --------------------- | -----: | ------: | ---: | -----: | -----: | ------: |
| Image 3 / reference B |    8.8 |     8.5 |  8.5 |    8.0 |    8.8 | **8.5** |
| S2 / ours             |    7.8 |     7.4 |  7.0 |    7.3 |    7.3 | **7.4** |

**Three biggest remaining gaps in S2**

1. **State language is not carried through the card.** The person’s own ask reads `You asked · Open`, but the three open questions show no `Needs you` / `Open` word. The panel says `Needs you`; the card drops it. That breaks the “one state word in both places” goal.
2. **The right sidebar is over-compressed.** The Questions card is doing a lot in a narrow rail: small titles, small ages, faint `commit` link, and a `New since today` caption that is very quiet. The hierarchy is there, but it reads more like metadata than an actionable return surface.
3. **The card’s newness/hierarchy is soft.** The blue dot is tiny and the latest-answer rule is faint; `New since today` is muted enough that it reads like a caption. The `Open in Questions` control is also visually secondary for the card’s main action.

**Round-3 over-correction:** yes — especially in S2. “Muted” `New since today` became almost invisible; the one-accent idea left the card without a clear return target. The choice to keep everything in a narrow rail also over-corrected density: the card is compact but not comfortably scannable.

**Which side I would ship:** Image 3 / reference B. Our card has the right bones, but the reference has clearer spacing, readable type, and stronger hierarchy.

**Returning-user note:** Again, neither gives a compact “while you were away” summary: new answers, newly resolved items, and what is waiting on me. Our dots plus `New since today` help, but the state and dot semantics are not consistent enough to replace a real unread/last-seen model.

---

## Standalone cells S3–S8

No reference pair; scored as product screens.

| Cell                          | Layout | Density | Type | States | Polish | Overall |
| ----------------------------- | -----: | ------: | ---: | -----: | -----: | ------: |
| S3 — open row expanded        |    8.0 |     7.6 |  7.6 |    7.2 |    7.8 | **7.6** |
| S4 — Answered tab             |    8.1 |     7.4 |  7.7 |    7.8 |    7.8 | **7.7** |
| S5 — “You asked” filter       |    8.0 |     7.4 |  7.6 |    7.8 |    7.8 | **7.7** |
| S6 — mobile panel             |    7.6 |     7.8 |  7.5 |    7.4 |    7.3 | **7.5** |
| S7 — mobile thread            |    8.0 |     7.8 |  7.8 |    7.4 |    7.5 | **7.6** |
| S8 — mobile sheet, first stop |    8.2 |     7.9 |  7.9 |    7.2 |    7.7 | **7.8** |

**Notes**

- **S3:** Radio rows read as choices, disabled Answer is clear, and Skip sits correctly. No selected/hover state is demonstrated, so I cannot credit the accent border. The first choice has helper text and the second does not, which makes the rhythm slightly uneven.
- **S4:** The answered row is clean and the quiet commit link fits the brief. The answer quote is readable. The section is sparse and the commit link is almost too quiet.
- **S5:** The direction filter works and the row state/age are present. Counts become filter-scoped (`Open (1)`), which is coherent but easy to misread as a total.
- **S6 mobile panel:** No visible text clipping; titles wrap rather than truncate. Rows are roughly 48 px, but the tabs, search field, and direction dropdown read closer to 38 px, below the 44 px target.
- **S7 mobile thread:** No clipping; latest turn is visible; the context strip is a good one-line summary. The strip and composer controls are smaller than 44 px.
- **S8 mobile sheet:** The first stop clearly leaves `Behind a flag for one release.` visible above it — the core requirement is met. Sheet rows are around 44–47 px, but the close affordance and bottom `Open in Questions` control read below 44 px. No obvious clipping. The new-dot/`New since today` ambiguity persists.
- **11th capture:** `ours-thread-sheet-tall-390.png` is not attached, so the sheet’s second stop is not scored.

## Bottom line

Current pixels are still short of the 8 bar on the two reference pairs: **S1 7.6 vs 8.5**, **S2 7.4 vs 8.5**. S8 is closest to the bar at **7.8**, mostly because it preserves the latest turn and handles phone layout cleanly. The common blocker is not raw layout; it is **state/new-work semantics** — the state word and unread dot are present, but not reliable enough to tell a days-later returner what changed or what needs them.
