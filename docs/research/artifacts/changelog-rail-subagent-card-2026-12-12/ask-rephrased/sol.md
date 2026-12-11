OUGABOUGA

## SHOWCASE

### A. What changed

**1. Product references**

1. **GitHub → Repository → Commits.** Date headings make a long history scannable, and short hashes give each entry a handle. Copy the date grouping and copyable IDs. Skip author avatars and commit-by-commit navigation.
2. **Google Calendar → Schedule view with the mini calendar.** The date picker gives readers a way into a long chronological list. Copy the jump-to-day interaction. Skip the full month grid and event colors.

**2. Build it**

1. Put **7 / 30 / 90 days** and **Jump to day** above the list. On desktop, keep a date rail beside it with a count and a small bar for each day. Highlight the day in view.
2. Use sticky day headings, product-area subheadings, and numbered sentences. Reset numbering each day so a sentence keeps its number across ranges. Give each sentence a disclosure button that reveals the full revision ID, exact timestamp with timezone, conversation link, and work-item ID and title inline.
3. On a deliberate date jump, scroll to and focus the heading. Give each change a stable permalink. At 390 px, move the date rail into the jump picker, keep the counts visible there, and let details wrap beneath the sentence. Show a clear empty state for a range with no changes.

**3. Extra idea.** Add **Highlight this work item** to the disclosure. Mark every related sentence across the range while keeping the full list and scroll position intact.

### B. Helper runs

**1. Product references**

1. **LangSmith → Tracing Project → Trace Details.** Selecting a run exposes its inputs and outputs in context. Copy that pairing. Skip the full trace tree for a flat helper list.
2. **GitHub Actions → Workflow run → Job logs.** Step states show how far execution got before the error. Copy the step summary and expandable logs. Skip opening on raw output.
3. **Temporal Web UI → Workflow Execution → Event History.** Recorded events show what happened in order. Copy timestamped milestones. Skip engine event names and payloads in the default view.

**2. Build it**

1. Keep name, state, duration, and model in the row. Expand into the original assignment, last recorded milestone, and result. For failures, show the error and any partial output above expandable logs. Keep the launch-call link. Label missing telemetry explicitly.
2. Show **Stop** while an app-run helper is running and **Retry** after failure. Keep earlier attempts visible. For CLI-run helpers, show the available next step, such as **Open launch call** or **Copy failure details**.
3. Use a keyboard-operable disclosure with visible focus and announce state changes without moving focus. At 390 px, put name and state on the first line, duration and model on the second, and expand inline. Use quiet borders and small radii on both screens.

**3. Extra idea.** Add **Draft follow-up in parent task**. Prefill the assignment, completed work, and failure evidence so the supervisor can edit the handoff before sending it.
