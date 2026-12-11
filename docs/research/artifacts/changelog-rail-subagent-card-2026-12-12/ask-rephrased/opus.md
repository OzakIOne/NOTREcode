## A. "What changed" list

**1. Products to learn from**

- **GitHub repo → Commits page.** Sticky "Commits on Dec 3" day headers, one line per change, short SHA with a copy button, exact time on hover.
- **Google Photos → main timeline scrubber.** You drag the right-edge scrollbar and a date label follows. It is the fastest way to jump through hundreds of entries.
- **Linear → issue list with Space to peek.** A side panel shows details while the list keeps your position.
- **GitHub profile → contribution graph.** You can see busy days at a glance.

**2. Copy / skip**

- Copy GitHub's sticky day headers and copy-to-clipboard ids. Skip its avatar-heavy rows.
- Copy Photos' date label while scrubbing. Skip momentum scrolling and thumbnails.
- Copy Linear's peek panel and keyboard focus ring. Skip its dense metadata chips in the row.
- Copy the contribution graph as a strip of 90 small cells. Skip the full calendar grid.

**3. Steps**

1. **Layout.** Use a sticky day header ("Tue 9 Dec · 14 changes"). Under it, product-area subheaders in muted text, then numbered sentences. Show only the sentence in each row.
2. **Busy-day strip.** Put one cell per day above the list, shaded by count. Clicking a cell scrolls to that day. Hovering shows the date and count.
3. **Jump.** `g d` or `/` opens a date input with fuzzy parsing ("12", "last mon"). Add an optional right-rail scrubber on desktop.
4. **Details.** `j`/`k` move between rows and Enter or Space opens the peek. On desktop it is a right panel; on phone it is a bottom sheet. It shows:
   - revision id (copyable)
   - exact time with timezone
   - a link to the conversation
   - the work item with its status

   Esc closes the peek and returns focus to the same row.

5. **State.** Put the focused row in the URL hash (`#2026-12-09-3`) so reload and back keep your place.
6. **Phone.** The strip becomes a horizontal scroll. The day header is tappable and opens a day picker. Rows get 44 px tap targets.
7. **Empty days.** Collapse them into a single "3 quiet days" line.

**4. Idea you might not have:** show a "last seen" marker, like Slack's "New" line. Store the newest change the person viewed. On return, draw a thin rule there and let them jump to it with one key.

## B. Helper rows

**1. Products to learn from**

- **GitHub Actions → workflow run page.** It has a job list, step logs you can expand, the failing step opened automatically, and "Re-run failed jobs".
- **Buildkite → build page.** Each job has its own Retry button, and a badge marks jobs that were already retried.
- **Temporal Web UI → workflow detail, Event History.** It shows the child workflow's input, how far it got, and the failure cause.
- **LangSmith → trace view.** Nested runs show inputs, outputs and the error side by side.

**2. Copy / skip**

- Copy Actions' auto-expansion of the failing step. Skip its noisy raw log as the default view.
- Copy Buildkite's per-job retry and its honest "can't retry" states.
- Copy Temporal's input-first panel. Skip its event jargon.
- Copy LangSmith's input/output pairing. Skip token tables unless asked.

**3. Steps**

1. **Expanded row, in this order:**
   - _Asked_: the brief, first 3 lines, with "show all".
   - _Progress_: the last N tool calls or steps, as a compact timeline with the furthest step marked.
   - _Outcome_: the error in plain words, then the raw message, then the last output.
   - _Actions_.
2. **Actions depend on who ran the helper:**
   - Run by the app: Retry, Retry with edited brief, Stop (while running).
   - Run by an external CLI: no disabled Retry button. Show the real next steps instead: "Ask parent to rerun", "Copy brief", "Open in CLI".
3. **States.** While running, show a live elapsed time and the current step. On success, show the result summary. On failure, auto-expand the row and show the error first.
4. **Keyboard.** `j`/`k` move between rows, Enter expands, `r` retries, `.` stops.
5. **Phone.** The row shows name, state dot and duration; the model goes inside the expanded view. Actions sit in a sticky bottom bar.

**4. Idea you might not have:** for helpers you can't retry, add "Draft follow-up to parent". It fills in a message to the parent agent with the helper's original brief, how far it got and the error, ready to edit and send. That way, not being able to retry the helper still gives the person a next step.
