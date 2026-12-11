1. **Linear, Height, GitHub Projects.** Linear has the best dense list/board, filters, saved views, keyboard, and side-peek detail. Height has compact boards, inbox/triage, and fast peeks. GitHub Projects has native commits/PRs, merged state, and source references; adapt its data model, not its clunky UI.

2. **Copy / skip**

- **Linear:** Copy status as a small icon/pill separate from the title; strip typed stage prefixes at ingest. Default to a grouped list with a filter bar, including a saved **Needs me** view. Row anatomy: status, title (2 lines max), kind, workstream/project chip, needs-me dot, age. Detail opens as a right-side **overlay/peek**, not a persistent split; Esc closes, focus is trapped, list keeps its width. Copy `j/k`, Enter, Esc, Cmd+K, mobile single-pane. Skip cycles, roadmap, team permissions, nested-issue machinery.
- **Height:** Copy compact board cards: title + status + needs-you marker, 2 lines max, no description; horizontal stage columns; quick peek/triage. Skip AI autopilot/noise.
- **GitHub Projects:** Copy commit/PR badges (merged/unmerged), source `file#line`, and changelog generation from landed/merged events grouped by day. Skip table configuration and verbose automations.
- In detail, show: stage, parent workstream/plan, agent threads, commits merged or not, source file/line, and owner-only actions **Close ask** / **Decline ask** with short reason chips.

3. **Usual way to make it good, step by step**
   1. Normalize data: stage enum, strip/prefix-clean titles, one workstream concept.
   2. Define row and card anatomy; enforce density: 36–44 px rows, 2-line board cards.
   3. Use container queries, not viewport width or fixed width: list default, board toggle, detail overlay; phone = full-screen sheet.
   4. Add filters: text, stage, kind, project, Needs me; keep Needs me visible.
   5. Add keyboard map, focus trap, Esc, command palette.
   6. Generate changelog from landed events by day.
   7. Test at 390 px, resized dock, 200 items, keyboard-only.

4. Name: **Workstreams** — subtitle “Work and asks.”

5. Idea: When closing a landed ask, capture a one-line **user-facing changelog note** in the close action; it auto-populates the changelog and teaches the workflow to produce release notes continuously.
