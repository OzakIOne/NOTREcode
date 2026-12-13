# catch-up

Open a thread where you stopped reading, not at its end, and see in one row what happened since. Borrowed from
Discord's new-messages line and "Jump to present" bar, Zulip's landing on the first unread message, and Slack Catch
Up's one-line summary.

On by default: it spends no tokens or money. Turn it off with `notre plugins disable catch-up` (or Settings → Plugins);
the thread still opens on its "Since you left" line, without the row.

## What it adds

1. `catchUp.recap { threadId, after? }` (query; agent tool, MCP tool, `notre catch-up recap <thread>`, palette): turns,
   tool calls, edited files, how the newest turn ended (`done`, `failed`, `needs-you`, `running`) and the first line of
   the last answer, after the caller's place (`threads.seen`) or `after`. Counted from the messages, no model; past
   10 000 new messages the counts are a floor (`complete: false`, shown `N+`) and the status and answer stay the newest.
2. A `thread.body` island after the timeline (`@notrecode/catch-up/ui/bar`): when a thread opens on its "Since you left"
   line (the thread view lands there itself, plugin or not), a row sticks to the pane's foot with the recap, **New** (J) back to the line, **Jump to
   latest** while you read above the end, and × to hide it. It reads the recap again when new messages arrive while the
   window is visible and focused, keeps what it drew while the server is away, and remembers × for that place on this
   device.

## How it plugs in

The reader's place is the threads plugin's (`threads.seen` / `threads.see`); the "Since you left" line is the timeline's
own, carries the place it marks (`data-seq`), and the thread view opens on it (`apps/web/test/since-line.system.test.ts`). This plugin adds no table. Each panel's island watches only its own
pane; the dock keeps one tab per thread (`instanceKey: 'threadId'`), so two panels never show the same thread.

Proof: `test/fold.test.ts` (the recap fold), `test/recap.test.ts` (520 new messages, archived, purged, forked),
`test/bar.effect.test.ts` (reconnect, ×, floors), `apps/web/test/catch-up.system.test.ts` (three unseen turns, landing,
Jump to latest, J) and `apps/web/test/catch-up-cases.system.test.ts` (nothing new, a reply read live, replies missed
while hidden, 50 turns away, a phone with a long answer); screenshots in `apps/web/artifacts/poc-2026-12-05/catch-up/`.
Landing on the "Since you left" line is the thread view's own behaviour for every reader; this plugin adds the recap
row, New (J) and Jump to latest. Open: the duplicate to-the-end control beside the timeline's back-to-bottom button, and
J as a typed panel command.
