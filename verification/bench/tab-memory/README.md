# One browser tab over a very long thread

A reader scrolls a thread up to its first message, comes back, and an agent keeps answering. The question is what the tab
still holds then, and what each streamed chunk costs it. Before the message window every page read stayed loaded and drawn,
and each chunk of the answer drew all of them again.

```sh
node verification/bench/tab-memory/tab.ts                              # 6,000 messages, 1280 px, one run
node verification/bench/tab-memory/tab.ts --width 390 --runs 5         # phone width, five browsers on one server
node verification/bench/tab-memory/tab.ts --dist /path/to/built-page   # keep the built page, or measure an older one
node verification/bench/tab-memory/tab.ts --profile out --snapshot out # a CPU profile and a heap snapshot per stage
node verification/bench/tab-memory/tab.ts --covered 4 --messages 300   # four thread tabs behind the one on screen, answering
```

Each stage prints one JSON line; the script's own comment says what the fields are. `--dist` reuses the page in that
folder: build one from another commit to compare two pages on the same server and thread.

`--covered <n>` opens n thread tabs behind the one on screen and measures them while they answer: `covered-idle` (10 s, no
answer), `covered-streaming` (20 s, every covered thread answers in turn) and `covered-return`, which brings one covered tab
to the front and reports whether it shows every send and every finished answer. Frames, kB, CPU, heap and nodes add up over
all the tabs.

## The thread it generates

6,000 messages of agent work, imported into a scratch home: turns of 40 steps with prose, tool calls and a picture every
25 messages. The model is offline and streams a fixed answer, so no run spends a token.

## Budget

- **Messages in the document: 240 plus the page being read** (`windowLimit` in
  [message-window.ts](../../../plugins/threads/src/ui/message-window.ts)), however far the reader scrolled. The suite holds
  it: [message-window.test.ts](../../../plugins/threads/test/message-window.test.ts) counts the loaded messages page by
  page, and [message-window.system.test.ts](../../../plugins/threads/test/message-window.system.test.ts) counts the drawn
  ones in a browser at 1280 and 390 px.
- **Heap after the whole thread was scrolled: under 60 MB** for this thread. A hand-run reading, not an assertion.

## Numbers

Measured on 2026-12-24 on an M1 Pro (10 cores, 16 GB, macOS) shared with other jobs, whose load was between 17 and 67 as the
runs started. Both pages are built from the same commit, before and after the window. Median, with the range in brackets,
of 5 runs, or of the 4 that finished within ten minutes for "before" at 390 px.

| After scrolling to the first message | before, 1280 px     | after, 1280 px   | before, 390 px    | after, 390 px    |
| ------------------------------------ | ------------------- | ---------------- | ----------------- | ---------------- |
| Heap, MB                             | 110.2 (109.8–110.5) | 46.3 (46.3–46.9) | 108.4 (108–108.8) | 44.7 (44.3–45.3) |
| Renderer's resident size, MB         | 776 (652–862)       | 422 (338–425)    | 772 (709–875)     | 454 (436–464)    |
| DOM nodes                            | 58,911              | 3,154            | 59,005            | 3,836            |
| Messages drawn                       | 3,083               | 49               | 3,081             | 87               |
| CPU while scrolling, % of a core     | 108 (107–108)       | 33 (32–38)       | 101 (94–104)      | 39 (31–43)       |
| Time to get there, s                 | 55.8 (54.3–57)      | 27.2 (23.7–28.6) | 60.3 (59.1–61.5)  | 24.3 (22.5–32.8) |

| Back at the end, an answer streaming | before, 1280 px   | after, 1280 px | before, 390 px    | after, 390 px    |
| ------------------------------------ | ----------------- | -------------- | ----------------- | ---------------- |
| Heap, MB                             | 110.9 (110.5–114) | 47.6 (47.4–48) | 109.2 (109–109.3) | 49.6 (48.9–54.4) |
| CPU, % of a core                     | 120 (119–122)     | 24 (23–24)     | 116 (115–118)     | 26 (25–27)       |

The same thread just opened, an answer streaming, costs 31 to 34 MB of heap and 23 to 30 % of a core with either page.

## Reading it, and what it does not say

- **The CPU follows the rows.** A streamed chunk compares every loaded message with its last draw. With 3,000 loaded that
  alone is more than one core; with a window it is what a thread just opened costs.
- **`rssMb` and `cpuPct` move with the machine's load**, `heapMb`, `nodes` and `drawn` hardly do. Compare the last three
  across machines, the first two only between runs taken side by side.
- **The renderer gives memory back late.** Its resident size stays above the heap's by the freed pages it keeps.
- **One thread, one tab.** Several open threads, pictures in full size and previews add their own memory and are not here.
- **Find and a text selection hold the window whole**, so a tab with Find open over this thread still costs what the
  first column says.

## Repeated thread switches on eve, 2026-12-27 (ask00064)

Chromium visited 30 invented threads of 500 messages in order, then repeated the same order in one panel on a scratch server.
Each answer contained about 830 characters. After the last answer appeared and two animation frames passed, CDP forced
collection and read Runtime.getHeapUsage.usedSize. These are JavaScript heap readings in KiB, one run per column.
The original run stopped after two passes. The longer runs checked whether the growth continued.

| Visit | PR 151 | Panel and slot fixes | All fixes |
| ----: | -----: | -------------------: | --------: |
|     1 |  32766 |                33979 |     31713 |
|    10 |  43483 |                43696 |     43766 |
|    30 |  51701 |                48201 |     47225 |
|    60 |  61046 |                53995 |     49385 |
|    90 |      — |                58958 |     49759 |
|   120 |      — |                63411 |     49916 |
|   150 |      — |                67757 |     50486 |
|   180 |      — |                71803 |     50593 |

The second pass added 312 KiB per visit originally and 72 KiB after the fixes. From visit 60 to 180 the final run
added 10 KiB per visit, including 3.6 KiB per visit over the last pass. This measures a finite run, with some
variation between collections. The middle column uses aad63229c7aa8574 through 60 and afabca7f42a0f565 thereafter.
The original and final runs were 2c8f4a6f27f9b067 and 597046eaac7bd81e. Scratch scripts and logs are in
`.tmp/visited/2026-12-27/` in the measuring workspace.

Heap paths in 13090c4df5aa132f showed about 7,000 turn previews held by the thread index and 1,200 message
excerpts held by the slot registry. The index now follows mounted panels and slots weakly reference their children.
Run 55eff0d22b8344c0 also showed posted rows holding a callback whose closure reached the model and its previous
pages. Moving the registry callbacks out of that scope broke the chain. The transport separately keeps 128 replies.

Keep the existing eight previous pages per panel by default. In this workload they held 640 rows from visit 10
onward, including 320 answers (about 260 KiB of answer text before object overhead). This keeps recent switches
immediate while the heap flattens on repeated visits. Set `web.recentThreads` to a smaller number for a tighter
limit or zero to reload every previous page. The active view, reading anchor and saved drafts live outside that cache.
