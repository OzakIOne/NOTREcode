Answer from knowledge only; do not run commands or edit files. Keep it under 450 words.

A solo developer runs a fleet of coding agents across several repositories. He needs one page that tracks about 200 pieces of work: planned work items and "asks" (requests he made that an agent must answer, build and land). Each piece moves through stages: queued, in progress, built (waiting to merge), landed (merged), closed. Some pieces need him: an ask that landed waits for him to close it; another waits for his decision.

The page must offer: a list grouped by stage (the default), filters (text, stage, kind, project, "needs me"), a board by stage, and a changelog of what landed for users, grouped by day. Opening one piece shows its stage, its parent workstream and plan, the agent threads working on it, its commits (merged or not), the source file and line, and actions only he may take: close or decline an ask with a short reason. It runs inside a docked panel of a desktop web app whose width the user changes, and must work on a 390 px phone and with the keyboard only.

What goes wrong today: titles arrive with their stage typed in as raw text, so every line starts with a shouted label and the real title is cut; opening one piece squeezes the list into a narrow column where every title is truncated; the page has a fixed width and ignores the panel width; the board cards are tall and wordy, so one column shows five pieces.

Questions:

1. Which 2–4 products solve this (or something close enough to adapt) with the best UX? Why those?
2. What exactly to copy from each (status display, how detail opens — overlay/peek vs split, width and density, row anatomy, keyboard), and what to skip.
3. The usual way to make such a page good, step by step.
4. A name for this page that a person understands at once (the piece-of-work concept is called a "workstream" internally).
5. One idea we would not think of.
