Answer from knowledge only; do not run commands or edit files.

A developer runs many coding agents in parallel. Each agent works in its own copy of a repository (a separate working folder), and sometimes starts background processes. Weeks later, dozens of these copies are left on disk. The person opens one screen to review and clean them up.

What exists per copy: its name, folder path, project, kind (work copy, stray repository copy, orphan process), age (last write), size on disk (sometimes unknown), whether a live process still uses it (and which), the commits it holds that nothing else keeps (count, and on demand: subject, ids, age, line counts), and ignored files that would be destroyed (count, and on demand: path, size, whether the name looks like a secret such as .env).

Possible actions per copy or for a selection: land its commits (keeps them on a named branch), abandon its commits (reversible from the repository's operation log), copy the ignored files out, remove the copy (irreversible). Every destructive action must show a preview of exactly what will happen first, and a person (not an agent) must confirm it. A copy that holds commits cannot be removed until they are landed or abandoned.

Constraints: desktop at ~1280 px and phone at 390 px with 44 px touch targets; full keyboard use; filters and grouping must be shareable by link; dark theme, small radii, quiet borders, dense like a developer tool.

What goes wrong today: the person can't quickly see which copies are safe to delete versus which hold unsaved work; the per-copy facts compete for attention so the screen reads as a wall of columns; on a phone the information wraps into tall, cluttered rows; the difference between a reversible and an irreversible action is easy to miss.

Questions:

1. Which 2–4 products solve this, or something close enough to adapt, with the best UX? Why those?
2. What exactly to copy from each (layout regions, row anatomy, where the primary action sits), and what to skip.
3. The usual way to make this kind of screen good, step by step.
4. One idea we would not think of.
   Keep it under 600 words.
