# A partial Activity read (`EE20`)

The error view of the Activity screen when one kind of the same `activity.list` read could not be read.

`apps/tui/test/activity-partial-filter.test.ts` seeds two kinds on a scratch home: `note` answers with one error and one
info row, `build` fails with its own reason. `e` narrows the read to `level: 'error'`, and the result shows the matching
error row plus one compact section naming the kind that never answered and the reason it gave. The header counts the
entry only: a source failure is not an Activity entry.

- `activity-partial-errors-80x24.{txt,ansi}` — the errors result at 80×24.
- `activity-partial-errors-120x40.{txt,ansi}` — the same read after a resize to 120×40.

Regenerate with `NOTRECODE_SCREENSHOTS=1 pnpm exec vitest run apps/tui/test/activity-partial-filter.test.ts`. `.txt` is the
frame as plain text, `.ansi` the same frame with its colors (truecolor).
