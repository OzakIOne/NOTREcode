# How should a page of ~200 work items and asks show status, open an item and use its width?

Owner, 2026-12-08, on the live Work panel (four screenshots): it is "weird and not designed properly": named "Work";
titles start with raw Markdown (`**NOT STARTED**`, `**IN FLIGHT**`); opening an item squeezes the list into a narrow
column of truncated titles; no width handle; the board and the detail look off. This note studies how the best trackers
solve the same screen, records two outside answers to the need, and the decisions taken for the redesign.

Artifacts: [artifacts/workstream-panel-2026-12-08/](artifacts/workstream-panel-2026-12-08/) (`refs/` real reference
pictures, `ask-rephrased/` prompt and verbatim answers, `council/` the visual council's prompts, image pairs and answers).

## 1. Outside answers (ask-rephrased)

The need was sent without our screen, names or code ([prompt](artifacts/workstream-panel-2026-12-08/ask-rephrased/prompt.md))
to two DeepSeek 4.1 Flash seats (OpenCode Go, two accounts). Verbatim answers:
[flash-mathias.md](artifacts/workstream-panel-2026-12-08/ask-rephrased/flash-mathias.md),
[flash-alex.md](artifacts/workstream-panel-2026-12-08/ask-rephrased/flash-alex.md).

1. Both name **Linear** first, then **GitHub Projects** (commits, merged state, file and line), and Height or Jira.
2. Both say: strip the typed stage word **at ingest** into a real field; status is an icon (and label) beside the title,
   never inside it.
3. Both say: the detail is a **right-side peek over the list**, never a split that narrows it; a phone gets it full
   screen; Esc closes and focus returns.
4. Both: 36–44 px rows, board cards of two lines without a description, container width (not a fixed column).
5. Name: "Workstreams" (mathias), "Work & Asks" (alex). The owner suggested "Workstream". Taken: **Workstreams** (the
   page lists every workstream's items; the singular stays for the thread's card, which shows one thread's).
6. Ideas kept for later (not built): a close note that feeds the changelog (mathias); a keyboard-first Needs-you inbox
   where one key closes and focus moves on (alex).

## 2. References, as seen

All pictures are real product screenshots from the vendors' documentation, saved under `refs/`.

| Product      | Picture                                                                                                      | Source                                                                                                                                                                |
| ------------ | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linear list  | [linear-my-issues.png](artifacts/workstream-panel-2026-12-08/refs/linear-my-issues.png)                      | [linear.app/docs/my-issues](https://linear.app/docs/my-issues)                                                                                                        |
| Plane list   | [plane-list.png](artifacts/workstream-panel-2026-12-08/refs/plane-list.png)                                  | [docs.plane.so/core-concepts/issues/layouts](https://docs.plane.so/core-concepts/issues/layouts)                                                                      |
| Plane peek   | [plane-peek-hero.png](artifacts/workstream-panel-2026-12-08/refs/plane-peek-hero.png)                        | [docs.plane.so/work-items/work-item-details](https://docs.plane.so/work-items/work-item-details)                                                                      |
| Plane board  | [plane-board.png](artifacts/workstream-panel-2026-12-08/refs/plane-board.png) (a frame of their board video) | [docs.plane.so/core-concepts/issues/layouts](https://docs.plane.so/core-concepts/issues/layouts)                                                                      |
| GitHub table | [gh-table.png](artifacts/workstream-panel-2026-12-08/refs/gh-table.png)                                      | [GitHub Docs, best practices for Projects](https://docs.github.com/en/issues/planning-and-tracking-with-projects/learning-about-projects/best-practices-for-projects) |
| GitHub board | [gh-board.png](artifacts/workstream-panel-2026-12-08/refs/gh-board.png)                                      | same                                                                                                                                                                  |

### Linear (list)

1. Status: a 14 px circle glyph (dashed backlog, half-filled in progress, ring in review) before the title, coloured by
   category; the group band repeats the glyph, the name and a count. No status word on the row: the group says it.
2. Row: one line, ~36 px at 1×, id (muted mono) then glyph then title; properties at the right edge, quiet.
3. Group band: tinted band the row width, sticky while its rows scroll.
4. Detail: peek (Space) floats over the right of the list (_recall_, no doc picture; our backlog board replicates it,
   `plugins/backlog/src/ui/board.ts` "Linear's peek"); Enter opens the full page; j/k move and an open peek follows.

### Plane (list, peek, board)

1. Status: a state chip with its glyph and word on every row (`◌ Backlog`), plus a group band with glyph and count.
2. Peek: a right sheet over ~70 % of the list; the list keeps its layout underneath (rows cut off under the sheet, not
   re-flowed). Top bar of icon actions; id small and muted, then a 24 px title, then a property strip (state chip with
   its age, priority, assignees, dates), then the description and the sub-items.
3. Board: columns on a tinted lane, white cards: id, two-line title, chips; a count in the column head.

### GitHub Projects (table, board)

1. Status: its own column of coloured pills (`Planning`, `Review`, `Not Started`); title is clean text plus `#number`.
2. Density: ~40 px rows with hairlines, numbered rows, grouped with a band (`Squad 1 3`).
3. Detail: a side panel over the table (_recall_; GitHub's changelog of 2024 "side panel"); the table keeps its columns.
4. Board: tinted columns with a description line; cards show repo and number, title, then label chips.

## 3. Element → best → verdict

| Element         | Best                             | Before (owner's screenshots)                    | Verdict                                                                                                                   |
| --------------- | -------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Status on a row | GitHub (column) + Linear (glyph) | the ledger's `**NOT STARTED**` inside the title | **Copy**: a glyph (stage) plus a status column with the line's own word (`Not started`, `In flight`, `Open`, `Answered`). |
| Title           | all three                        | raw Markdown, cut at ~20 characters             | **Fix at the data layer**: `workstream.board` rows carry `title`, `label`, `note` (`WorkstreamHeadline.of`).              |
| Group           | Linear                           | grey band, not sticky                           | **Copy**: sticky band, glyph, name, count.                                                                                |
| Opening an item | Linear peek / Plane peek         | a 340 px pane beside a list that shrank to fit  | **Copy**: peek floats over the list's right, list unchanged; full body on a narrow pane and a phone.                      |
| Detail anatomy  | Plane peek                       | Back button, title, a `dl`                      | **Copy**: bar (stage, close ×), id · kind, large title, note, actions, properties, Threads, Commits.                      |
| Width           | DSH document column              | fixed 880 px lane                               | **Adopt**: the page is `panelClasses.page`, the shared column the shell's handle resizes (l-r87-width, r113-palette).     |
| Density         | Linear                           | 32 px rows, crumb repeated on every row         | **Copy**: 36 px rows (44 on a phone), plan on the right, project only when several.                                       |
| Board           | Plane / Linear                   | tall wordy cards, columns as wide as the text   | **Copy**: tinted columns that scroll, cards of a two-line title, the status and the plan.                                 |
| Keys            | Linear                           | none                                            | **Copy**: j/k (and arrows), Enter peeks, Esc closes, focus returns to the row; an open peek follows the caret.            |
| Name            | owner + seats                    | "Work"                                          | **Workstreams** (panel and palette), **Workstream** (the thread's card).                                                  |

## 4. Not copied, and why

1. Linear's Enter-opens-full-page: one level (the peek) is enough for a detail of seven facts; Enter peeks.
2. Plane's property chips row and GitHub's pill colours per status: our status words are the author's free words
   (`In flight`, `Partial`); a colour per word would be invented meaning. The stage glyph carries the colour.
3. Display options (grouping, ordering): every row has one stage; a second grouping is a later ask.

## 5. Visual council

Blind pairs (ours against Plane's list and peek and GitHub Projects' board, sides shuffled each round, the key in each
round's `.key.md`), plus our two phone captures alone. Prompt: [round-1/prompt.md](artifacts/workstream-panel-2026-12-08/council/round-1/prompt.md),
the same each round. Seats: DeepSeek 4.1 Flash on two OpenCode Go accounts (`flash-seat.sh --visual`, pixels attached),
GPT 6.2 Sol (`codex exec -m gpt-6.2-sol -i …`). The Opus seat runs as the lead's subagent on round 3's files
([round-3/opus-prompt.md](artifacts/workstream-panel-2026-12-08/council/round-3/opus-prompt.md)).

Our side's score per seat = the mean of its list, peek, board and phone scores:

| Seat          | Round 1 (list · peek · board · phone) | Round 2              | Round 3              | Round 4 (list · detail · board · phone)   | Round 5                                   | Round 6 (list · detail · board · phone) |
| ------------- | ------------------------------------- | -------------------- | -------------------- | ----------------------------------------- | ----------------------------------------- | --------------------------------------- |
| Flash mathias | 6 · 7 · 6 · 6 = 6.25                  | 6 · 6 · 6 · 7 = 6.25 | 6 · 7 · 6 · 8 = 6.75 | 5 · 5 · 6 · 6 = 5.5                       | 6.5 · 6.5 · 6.5 · 6.5 = 6.5               | 7 · 7 · 7 · 7 = 7.0                     |
| Flash alex    | 6 · 9 · 6 · 7 = 7.0                   | 6 · 9 · 6 · 7 = 7.0  | 6 · 6 · 6 · 7 = 6.25 | 6 · 6 · 6 · 6 = 6.0                       | 7 · 7 · 7 · 7 = 7.0                       | 7.5 · 7.5 · 7 · 7.5 = 7.375             |
| GPT Sol       | 8 · 7 · 7 · 7 = 7.25                  | 7 · 7 · 6 · 7 = 6.75 | 7 · 7 · 7 · 8 = 7.25 | 8.5 · 8.5 · 7 · 8 = 8.0                   | 7.5 · 7.5 · 7 · 7.5 = 7.375               | 7.5 · 7.5 · 7 · 7 = 7.25                |
| Claude Opus   | not run (lead)                        | not run              | pending (lead)       | lead's seat: council 6.5                  | lead's seat: council 7, "ship"            | lead's seat (round-6 prompt ready)      |
| **Median**    | 7.0                                   | 6.75                 | 6.75 (three seats)   | 6.5 with the lead's Opus seat (6.0 three) | 7.0 with the lead's Opus seat (7.0 three) | 7.25 (three seats, Opus pending)        |

The references scored 8–9 throughout. After three rounds under 8 the work stops (helper rule 11) and the scores go to
the lead; rounds 3–6 all stayed under 8, with round 6 up a quarter point on round 5 (mathias 6.5 → 7.0, alex 7.0 →
7.375, Sol 7.375 → 7.25; median 7.0 → 7.25).

### What each round changed

1. Round 1 → 2: an id column (Linear's `ENG-416`, Plane's `MOB-46`); a property strip under the peek's title and
   dividers between its sections; board cards led by their id, lanes that keep an empty stage narrow; on a phone, rows
   of a title over a status · plan line, Refresh as an icon beside the search, the toolbar hidden while the peek is open.
2. Round 2 → 3: the status column became a chip holding the stage's glyph and the status word (GitHub's Status
   column); titles in medium weight; a stage draws 30 rows then "Show N more" (Plane's Load more; j/k skip hidden rows);
   Close ask and Decline moved into the peek's sticky bar; the status no longer repeats the stage in the peek and on a
   card; phone titles wrap to two lines; a phone peek replaces the page header with "← Workstreams"; board lanes back to
   240 px with sideways scroll.
3. Round 3 → 4: the author's status word became a typed `label` (`**NOT STARTED**` → `Not started`) read from the line and
   never printed with the Markdown; the peek kept the list's width and a phone peek took the whole body; the board's
   lanes kept their empty stage narrow.
4. Round 4 → 5 (the owner's plan, council round 4): the row is the stage glyph and the clean title only — the author's
   `Not started` / `In flight` is never text, and `**IN FLIGHT**` stages the row In progress before any trailer names it;
   the author's `where` (`queue C; no workspace`) is hidden from the panel; a right column (threads, commits, You, age)
   is drawn only on rows that have one; the group band is the stage and its count alone (the plan suffix is gone); the
   item opens a full-height side sheet docked right, with a fixed property grid (Stage, Plan, Threads, Commits, Age,
   File, `—` for missing) and the ask's Close and Decline in its header; board lanes are at least 240 px and scroll
   sideways, each lane's `+N` footer sits under its scrolling cards instead of over one, and a card's id and badge share
   one truncating row. Captures retaken at 1280 and 390 from the repository's own open-work ledger
   (`apps/web/test/work-panel.system.test.ts`, `NOTRECODE_SCREENSHOTS=1`).
5. Round 5 → 6 (the lead's Opus seat, council round 5: "ship but do these for an 8"): every row carries a fixed,
   right-aligned meta column instead of a right column drawn only on some rows — the plan it comes from as a short name
   (`BoardRow.note`'s source: `Open work ledger`), its threads and commits as small icons with counts (nothing drawn at
   0), "You" when it needs the person, and its age (blank when the read knows no date), so no queued row leaves the
   right half blank; the sheet's body under the property grid shows the ledger line itself as prose — the line read
   whole, Markdown marks and the leading status dropped, in `BoardRow.note` — where it used to open empty (Plane's
   description block); the stage bands are quieter, the row ids fainter, an open sheet takes its width from the rows so
   a long title ellipsizes before its edge instead of running under it, and the board fades the lane its right edge
   cuts. A phone moves the same rail under its title (Linear's mobile row). Captures retaken the same way at 1280 and 390
   from the real ledger.

### Gaps the seats named that stay, and why

1. **"Richer metadata chips" (assignees, priority, dates, estimates, labels)** on rows and cards: every seat, every
   round. The data has none of them; inventing chips would be decoration. What exists (status, plan, needs-you,
   stalled, queue place, threads, commits) is shown.
2. **"Add item" per lane and group**: items are lines in Markdown work files; adding one from the board is a later
   ask (no `workstream.items.add` operation yet).
3. **Board on a phone**: the board is reachable at 390 px as lanes that scroll sideways (round 5 keeps it); the seats' round-5 note to snap one lane to the screen is not done yet.
4. **Sticky bottom action bar on a phone** (Flash, Sol round 3): done in round 3/4 — an ask's Close and Decline sit in a
   thumb-reach footer, and the phone sheet keeps that footer while its body scrolls.
5. **Sol round 3**: titles beside ids (status column after the title), an explicit sideways-scroll cue on the board,
   an expand-to-page control on the peek. Rounds 5 and 6 name them again (`Show 123 more`, lane snap, a stage jump on the
   phone's board, an explicit scroll affordance rather than an edge fade); a lane's right-edge fade is what ships.
6. **The plan name repeats down the list** (both Flash seats, round 6): the ledger has one workstream, so 143 queued rows
   each say `Open work ledger`. A per-row owner, label or priority would break the repetition and the data has none: the
   column shows what exists rather than inventing a chip.
7. **The note repeats the title when the line has no author tail** (alex, round 6): the description is the whole ledger
   line, as asked, and a plain line is its own title. Hiding the repeat would leave many sheets bodyless again, which is
   what round 5 sent us to fix.
8. **A title under an open sheet stops about 170 px before its divider** (Sol, round 6): the sheet's row keeps the meta
   rail's 9 rem track even when the source steps aside. Giving the rows that track back was tried (`rowUnderSheet` at
   three columns) and the titles filled to the sheet edge, but the seats judged the captures before it; it is the first
   thing to try in a round 7.
