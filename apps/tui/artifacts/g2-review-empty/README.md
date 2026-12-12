# An empty Review screen says which empty it is

`reviews.threadDiff` answers `files: []` for two different facts, and the Review screen drew zero rows for both: the TUI
printed its generic `nothing yet`, so a person could not tell a workspace that matches its base from a change set whose
patch was never read. A third answer, `source: 'none'`, already had its own row and keeps it.

`plugins/reviews/src/tui/review.ts` now draws one row for each: `○ no changed files` with the base it matches, and
`○ patch omitted` with `mao threads changes <thread> --max-bytes <bytes>` as the way to read the change set anyway. The
`d` read prints the same fact in full instead of `0 files, +0 −0`: the reason, the command, and the base it was read at.
The label states the fact and the detail carries the next step, because a screen row's detail column is about 57 columns
at 80×24 and keeps only what comes first.

- `review-clean-80x24.{txt,ansi}` — a thread whose real jj workspace matches its base, at 80×24.
- `review-omitted-80x24.{txt,ansi}` — the same workspace after one file large enough that `clipPatch`
  (`plugins/workspace-jj/src/workspaces.ts`) drops it whole and answers `patch: ''` with `truncated: true`.
- `review-omitted-120x40.{txt,ansi}` — the same row after a resize to 120×40, its detail on one line.
- `review-omitted-read-80x24.{txt,ansi}` — `d` on the omitted row: the reason, the command, and `base main`.
- `red-unchanged-code.txt` — the new test on the unchanged screen: 4 failed, `expected [] to deeply equal
  [ '○ no changed files' ]` twice, the `d` read still printing `0 files, +0 −0`, and the TUI frame that says
  `nothing yet`.
- `green-after.txt` — the same two files after the change: 5 passed.
- `dogfood-prompt.md`, `dogfood-agent-report.md` — the session that produced the first fixture and a first cut of the
  change, and what it reported (`dogfood.md` reviews it).

Regenerate the frames with `NOTRECODE_SCREENSHOTS=1 pnpm exec vitest run apps/tui/test/review-empty-patch.test.ts`. `.txt`
is the frame as plain text, `.ansi` the same frame with its colors (truecolor). The two logs come from the same file's
run with the screen's change reverted, and from the run after it.
