OUGABOUGA

SHOWCASE

**A — what changed page**

A1. Best screens

1. GitHub repo Commits list — sticky day separators, dense rows, permalink per row.
2. Linear Releases page — day groups, per-item one-line activity.
3. Vercel Deployments list — day headers, detail side sheet, list scroll kept.
4. Sentry Releases — per-day volume, busy day visible fast.

A2. Copy, skip

1. Copy: sticky day header with count, one-line rows, side-sheet detail, copy-id affordance.
2. Skip: infinite scroll, avatar noise, filter mega-menus, emoji.

A3. Build order

1. URL carries state: `?days=30`, `#d-2026-12-09`. Back button works, deep link opens.
2. Top strip = day mini-map. Bar per day, height = change count. Busy day tall. Click = jump + set hash.
3. Sticky day header shows date + count. Click header = same jump.
4. Area subheads inside day, numbered list per area. Tabular numerals.
5. Expand in place (`<details>`, no scroll jump): exact time local, ISO in `title`, revision id mono + copy, conversation link new tab, work item chip or explicit "none linked".
6. Keyboard: `j/k` rows, Enter expand, Esc close, `/` filter area, `g d` jump day, focus returns on close.
7. Phone 390: same list, no sheet. Expand pushes, never overlays. Sticky header shrinks to `09 Dec · 4`. Days collapsed by default.
8. States: empty day, loading older window, inline error + retry.

A4. Not-obvious: second line per day = diffstat (areas touched, n files). "Copy day as Markdown" → standup or PR paste. Last-read marker per window, so re-entry lands where they left.

**B — helper rows**

B1. Best screens

1. Temporal Web UI run page — activity rows: state, attempt, duration, input payload, failure cause, retry only when allowed.
2. Inngest run inspector — per-step status, input/output, retry and cancel per step.
3. GitHub Actions job steps — step list with timing, failure pinned to exact step.

B2. Copy, skip

1. Copy: state pill + duration, retryability decided by owner, input payload, cause + last good step.
2. Skip: raw log in row, retry-all, JSON dump as default view.

B3. Build order

1. Row: name, state pill, elapsed vs duration, model. Running = live ticker.
2. Expand: what it was asked (prompt), how far it got (last step, last tool call), why it failed (one-line cause plus owner: app-side or CLI-side).
3. Actions by owner. App-run → Retry, Stop while running. CLI-run → no Retry button at all. Show "Copy command", "Open parent call", "Copy diagnostic". Kill the disabled button; a dead control is worse than absence.
4. Retry = rerun with amended prompt, since prompt is right there. Confirm, then row resets to running.
5. Failures sharing a step collapse under one cause banner above the rows.
6. Phone: one row open at a time, buttons full width, sticky under row.

B4. Not-obvious: "Hand off to supervisor" — failed helper's prompt + last progress + error becomes task input for the main agent. Plus ETA from sibling runs of same helper name.

Nothing else — all good.
