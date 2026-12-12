# The Holds screen with no plugin reporting a hold

Frames from `apps/tui/test/holds-empty-archive-proof.test.ts`, written with `NOTRECODE_SCREENSHOTS=1`. The scratch home turns
auto-archive off (`plugins.builtin.threads.config.autoArchive: false`), so nothing would ever archive this thread: an empty
`threads.archiveHolds` answer is the one fact the seam checked — no plugin reports an archive hold — and the screen and the
Enter read say that, instead of promising an archive on its own schedule. The detail names what the sweep weighs without
asking the seam: queued messages, the thread's `threads.autoArchive` setting and live runs.

- `no-thread-80x24.txt`: `/holds` with no thread open. A different question, a different row: it names the command that
  opens a thread and claims nothing was checked.
- `empty-80x24.txt`, `empty-120x40.txt`: `/holds` on a thread whose one turn succeeded, so nothing holds it. The 80-column
  row cuts the detail; 120 columns keep it.
- `read-120x40.txt`: Enter on that row — the same fact in full, still no promise.
