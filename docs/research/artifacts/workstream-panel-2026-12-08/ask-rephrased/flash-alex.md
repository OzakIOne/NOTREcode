1. **Linear (primary), GitHub Projects, Jira.** Linear is closest for compact list/board/detail/keyboard UX; GitHub Projects for repo truth—commits, PRs, file/line; Jira for mature status/filter/board semantics.

2. **Copy / skip**

- **Linear:** status icon + label as metadata, never in title; grouped list with sticky stage headers/counts; 36–44 px rows; board cards = title + 1–2 chips; detail as right-side **peek overlay/drawer**, full-screen on mobile—never a squeeze-split; `j/k`, `Enter`, `Esc`, `/`, command menu. Skip cycles, estimates, label sprawl.
- **GitHub Projects:** linked commits/PRs with merged state, source `file:line`, saved filters, stage-grouped board; open links in the detail overlay. Skip project-view configuration/table complexity.
- **Jira:** status categories, saved filters, reason-required transition, board columns. Skip admin-heavy config, required fields, heavy issue types.
- **Row anatomy:** status icon, title first, ID, kind, project/workstream, agent count, “needs me” dot. Board: two-line max, no descriptions.

3. **Usual way to make it good**
1. Normalize data: strip leading stage tokens into a real `stage` field; define stages; derive `needsMe`; model ask/planned, parent, commits.
1. Set IA: default grouped list, sticky filters/counts; board and changelog as views.
1. Design compact rows/cards; title dominates.
1. Detail as URL-addressable overlay/drawer with focus trap and close/decline-with-reason actions.
1. Responsive shell: width 100%, container queries, no fixed widths; test 390 px and dock resize.
1. Keyboard: roving tabindex, shortcuts, visible focus, restore focus on close.
1. Test with 200 real items.

1. **Work & Asks**

1. **Idea:** Make “Needs me” a keyboard-first decision inbox: each item shows _why_ it needs you (“landed ask—close” / “decision needed”), and one key performs close/decline with reason, then focus advances to the next item.
