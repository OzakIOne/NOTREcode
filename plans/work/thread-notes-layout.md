---
work: plan
id: tnpan082
workstream: rcjhw814
short: Threadnotes
audience: internal
---

# A thread's summary, laid out as meeting notes

Owner ask `ask00071` (`plans/work/asks.md`): "Meeting-notes layout for thread summaries" — a thread's summary reads like
good meeting notes: topics, decisions and follow-ups, each point leading to the place in the thread it comes from.

## What main already summarizes, and what a person opens

| Summary | Made by | A model writes it | Stored | Drawn |
| --- | --- | --- | --- | --- |
| Compaction summary | `context.compact` (`plugins/agent-loop/src/compaction.ts`), automatic when the prompt passes the threshold, or `context.compact --force` | yes, one call per chunk of the summarized head | `CompactionMarker` on the message part `agent.compaction` (`plugins/agent-loop/src/history.ts`): the answer text, `throughSeq`, pruned results, tokens | the thread timeline, as the one-line notice "Context compacted" (`plugins/threads/src/ui/timeline.ts`, `plugins/threads/src/ui/timeline-component.ts`) |
| "Since you left" | `catchUp.recap` (`plugins/catch-up`) | no: counted from messages | nothing | the row in Status and the line in the timeline |
| Threads digest | `notre threads digest` (`plugins/threads/src/cli/thread-digest.ts`) | no | nothing | the terminal only |
| Shared page summary | `shareLinks.summarize` (`plugins/share-links`) | yes, when a person presses Generate | the share row's snapshot | the public page `/share/<token>`, server-rendered HTML |
| Turn lines | `turns.summary` | optional, per finished turn | the `turn_summaries` table | the footer under a turn |
| Handoff brief | `threads.handoff` | optional, off by default | a message of the new thread | the new thread's transcript |

No page's job is "read this thread's summary": the web app has no such route or panel, and the only page that is one lives
outside it (a shared link, which serves a summary and no messages, so a point there has nowhere to go).

**The one this layout is for** is the compaction summary, drawn where a person meets it: in the thread they opened to
catch up, where the earlier messages were summarized away. It is the only summary of a thread that a model already writes
on its own, that is stored against the messages it summarizes, and that is drawn inside the thread. The two other
candidates fail one of those: `catchUp.recap` has no model text to lay out (adding one would be a new model call per
open), and a shared page's summary has no messages beside it to open.

## What good meeting notes do, and what we take

- **Granola**: a fixed skeleton — context, the points discussed, decisions, action items — where each action names one
  owner and a date, and a section a meeting did not reach is absent instead of empty. *Taken*: the fixed three sections,
  and an empty one is not drawn.
- **Notion AI meeting notes**: every point carries a citation that jumps to the exact line of the transcript it came
  from. *Taken*: a point with a known message opens that message in the thread.
- **Linear project updates**: short and scannable, a fixed set of headings, and a link to the issue instead of
  describing it at length. *Taken*: one line per point, and nothing else: no preamble, no restating of the thread.

## The decision

One answer, one model call as before, in two parts:

1. **The working summary**, first, asked for in main's words sentence for sentence: the goal and constraints the user
   stated, the decisions, the files and commands, what was done and verified, the open problems. This is the part the
   agent continues from. `marker.summary` holds it alone, so every later prompt re-reads the summary main gave it.
2. **The notes**, after a line holding `--- notes ---`: **Topics**, **Decisions**, **Follow-ups**, one point per line, at
   most twelve points, each with the seq of the one message it came from. They are stored as data on the marker and drawn
   at the place in the thread where the messages they stand for were left out. Notes longer than six points start folded,
   their row saying what they hold — "4 topics · 3 decisions · 3 follow-ups" — because ten points, open, push a phone's
   whole conversation off its screen (the phone pictures in `.tmp/thread-notes/2026-12-27/`); a press opens them, and six
   or fewer read open from the start.

At phone width the row and the notes are laid out for a thumb: the counts take a line of their own under the title, and a
count is never split — "3 follow-ups" stays one line — because the row's grid gives the counts the title's column.

Every point carries the kit's quiet list bullet, on both widths: the rule, then one edge holding the heading and the
bullets, then the words 12 px in, so a point's second line starts under its first word — the bullet is what says where a
point ends, which gaps alone did not (two two-line points read as one four-line paragraph). The system test measures it:
each heading's left edge and its first bullet's left edge land within 1 px, and a phone keeps at least 8 px of air between
the rule and that edge. On a phone a point also keeps 4 px of air above and below inside its
press target, so two two-line points stand 8 px apart, and the notes put no gap between points and 4 px between the three
groups instead of 8. Ten points then read in 577 px of a 390 px phone where they read in 644 px before, each point keeping
its 44 px target (two targets meet, they never overlap), and none of it is cut off at 360 px. A wide page is unchanged
but for the bullets.

`CompactionMarker.sections` is that data, a Schema (`plugins/threads/src/compacted-summary-contracts.ts`) both the agent
loop that writes it and every channel that reads it decode, so an agent reads it from `messages.list` and the CLI from the
same parts. A point with a seq opens its message in the thread. A marker without sections — written before this change —
draws as today, the one-line notice.

An answer with no separator, or with nothing before it, is the working summary alone: a model that ignores the layout costs
the reader the notes, never the agent its memory. The summary is still made exactly when it is made now: no new model call,
no new trigger, no new operation.

### What it costs

- **Input, once per compaction**: the brief grows from 537 to 1 106 characters, about 142 tokens more per summarizer
  request — and per chunk after the first, since each carries the brief again. The transcript the summarizer reads gains
  `[#<seq>]` in front of each run whose words a point can be about (a person's messages and an answer's text, never a tool
  result), about 2 tokens per such run.
- **Output, once per compaction**: the notes themselves. Twelve points of one line came to about 300–400 tokens across
  five runs of a real model.
- **The prompt after it pays nothing for the notes**: `marker.summary` is the working part, so later turns re-read what
  main sent, and the notes are drawn and never sent. Twenty points would cost a phone screen, so the brief asks for twelve
  and the parser cuts at twelve — of five real runs, two wrote more than asked (15 and 13), which is why the ask alone is
  not the limit (`.tmp/thread-notes/probe/results.md`).

## Where the notes appear, and where they do not

The marker is written by NOTREcode's own agent loop, where this installation builds the prompt and compacts it
(`plugins/agent-loop/src/compaction.ts`). A thread whose agent runs in another CLI lets that CLI compact inside itself: no
marker, no notes, and no summary drawn in the thread at all.

| Runtime | What its own compaction leaves readable here |
| --- | --- |
| Claude Code | its stream reports `compacting` and `compact_result` (`plugins/agent-runtimes/src/protocols.ts`), read as a `Compacting` event: that it is compacting and whether it failed, never the text it kept |
| pi | writes `compaction_start` / `compaction_end` (`plugins/agent-runtimes/src/protocol-pi.ts`); this runtime lists them as silent lines and drops them |
| Codex (app-server), Vibe CLI, Copilot, opencode, commandcode, antigravity | nothing about compaction is read today |

So the notes are a read of a summary we write, and only where we write it. Reading another CLI's compaction where it is
readable is left as work, below.

| Id  | Decision                                                                                                                                                    | Status  |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| TN1 | The compaction summary is laid out as meeting notes, because it is the one summary of a thread a model already writes and a person meets inside the thread. | DECIDED |
| TN2 | Three fixed sections, Topics, Decisions and Follow-ups, the same three on every surface; an empty one is not drawn.                                          | DECIDED |
| TN3 | The sections are a Schema on the marker, with a seq per point where one message holds it; a point with one opens that message.                              | DECIDED |
| TN4 | A summary without sections draws as it always did, the one line "Context compacted"; no second summary and no new model call.                               | DECIDED |
| TN5 | Main's working summary comes first, unchanged, and the notes follow a `--- notes ---` line: the prompt keeps the first part only, so the notes cost no prompt a token and a broken notes part changes nothing the agent reads. | DECIDED |
| TN6 | The notes hold at most twelve points, asked for in the brief and enforced when the answer is read, because two of five real runs wrote more than asked.     | DECIDED |

## Left

- [ ] The terminal keeps the one line: `apps/tui/src/app/timeline.ts` draws a compaction's summary as "Context compacted" only. Drawing its Topics, Decisions and Follow-ups there waits on the owner's read of the web layout (the pictures in `.tmp/thread-notes/2026-12-27/`), and starts again from `plugins/threads/src/compacted-summary-contracts.ts`, which already holds the three words and the points. ^t7nsmry2
- [ ] Another CLI's own compaction is not read: a thread on Claude Code, Codex, the Vibe CLI, Copilot, opencode, commandcode or antigravity compacts inside that CLI, so it draws no notes. Claude Code already reports `compacting` and `compact_result`, pi writes `compaction_start`/`compaction_end`, the rest say nothing about it. It waits on the owner's read of the notes we do write, and starts by deciding whether a summary we did not write may be drawn at all. ^k3rntn8v
