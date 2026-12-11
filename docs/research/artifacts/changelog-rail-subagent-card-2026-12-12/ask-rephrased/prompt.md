Answer from knowledge only; do not run commands or edit files. Under 550 words total.

Two needs in a local web app where a person supervises coding agents. Desktop and phone (390 px), keyboard friendly, small radii, quiet borders.

Need A. A "what changed" page lists shipped changes over the last 7, 30 or 90 days: grouped by day (newest first), within a day by product area, each change one numbered sentence. Over 90 days it is several hundred lines and the person loses their place: they want to jump to a given day quickly, see at a glance which days were busy, and for any change see its exact identifiers (revision id, exact time), the conversation that produced it (a link), and the tracked work item it belongs to, without leaving the list.

Need B. When an agent runs helpers (sub-agents) during a task, each helper is a row under the task: name, state (running / succeeded / failed), duration, model. Expanding a row today shows only the word "Failed", a disabled "Retry" with the note that it cannot be retried from here, and a link to the call that started it. The person cannot tell what the helper was asked, how far it got, why it failed, or what they can actually do next. Helpers run by an external CLI cannot be retried individually; helpers run by the app itself can be retried or stopped.

Questions, for A and B separately:

1. Which 2-4 products solve this best (name the exact screen)? Why?
2. What to copy from each, what to skip.
3. The usual way to make it good, step by step (layout, states, interactions, phone).
4. One idea we would not think of.
