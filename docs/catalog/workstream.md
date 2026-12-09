---
readme: plugins/workstream/README.md
---

Keeps work as markdown in the repository: one workstream per piece of work, then any number of phases and plans, down to checklist items with a short `^id`. A landed change names the items it advanced or finished in its trailers, so what landed in a window is computed, not guessed. On by default: the Workstreams panel opens from the palette (`Open Workstreams`) or a thread's Workstream card, and the operations read the repository only when someone asks.

## Use cases

1. **Recap a week**: `mao workstream recap --from <last week's main>` lists each item done, partly done, claimed without evidence or reverted, and the revisions that name no item.
2. **Write the changelog**: `mao workstream changelog --from <last tag>` gives the finished items marked for users, grouped by workstream and plan; the changelog skill turns them into prose.
3. **See what a thread is on**: `mao workstream link --thread <id> --nodes '["pn000001","ph000002"]'` records the plans and phases a thread works on; its context column shows them as a card.
4. **Keep the files honest**: `node --run plans:check` (part of `pnpm run lint`) fails on a malformed work file, a duplicated id or a reference to nothing.
