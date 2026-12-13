# Thread replay: a timeline slider over what already happened (2026-12-06)

Owner: "could we make use of replays in the web as well? like what if I just want to see what happened earlier and
replay it with a timeline slider (solo or multi)".

## What notrecode replays today

1. `packages/replay` is the `.notrereplay` v1 tape: a manifest, sequenced records of operation calls and UI inputs, a
   footer with a digest, projector allowlists for privacy, a virtual clock and a strict offline scheduler.
2. The TUI records and plays tapes (`apps/tui/src/replay/*`); the web plays one on `?replay=<url>`
   (`apps/web/src/web/replay/page.ts`, `replay-page.ts`): the archive is folded through the real thread view into one
   waypoint per recorded input, and Play / Previous / Next / a range input / Speed move an index over the waypoints.
3. A tape exists only for a session someone chose to record, from one client. It is a bug-report and test artefact,
   not the history of a thread.
4. The history of every thread is already stored: messages with `seq`, `at`, author and parts (text, `ToolCall`,
   `ToolResult`, `agent.model` extension), and each run's journal with its approvals (`runs.timeline`).

## References (round 1, neutral; answers verbatim in the lead's `replay-sol.out` / `replay-flash.out`)

| Need                             | Best at it _(recall, both seats)_                   | What we take                                                        |
| -------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------- |
| Jump from an event to its moment | FullStory, LogRocket / PostHog / OpenReplay (rrweb) | An event list on the rail; click a marker, the transcript is there  |
| Skip idle                        | rrweb `skipInactive`                                | Gaps collapse to a labelled band; Play jumps across it              |
| Tracks, markers, stepping        | DaVinci Resolve, NLEs                               | Fit, step to previous/next marker, keys                             |
| Zoom around a point              | Chrome DevTools Performance, Perfetto, Figma        | Modified wheel zooms around the cursor; Fit resets; zoom not in URL |
| Named history, who changed it    | Figma version history                               | Markers carry their author; filter by person or agent               |
| Watching together                | Figma follow mode, Live Share                       | Presenter drives; a follower who seeks detaches and can rejoin      |
| Agent traces                     | LangSmith, Langfuse, Braintrust                     | Tool calls as spans with failures visible; model switches marked    |
| Phone scrubber                   | YouTube mobile progress bar                         | One full-width rail with a 44 px hit area, controls under it        |

Ideas round 1 surfaced that no reference ships for agent threads: "start from the final diff, click a changed line,
jump to the edit that introduced it" (Sol) and "fork at any marker" (Flash).

## Council, round 2 (our proposal shown)

Seats through the official CLIs (`00-rules.md`): GPT Sol (`codex exec -m gpt-6.2-sol`), DeepSeek Flash
(`opencode run -m opencode/deepseek-v4.1-flash-free`), and Claude Opus as this agent's own seat. Prompt and answers:
the prompt and both answers are kept verbatim in the appendix.

| Seat           | Round 1 (confidence) | Round 2 |
| -------------- | -------------------- | ------- |
| Claude Opus    | (this seat)          | 8/10    |
| GPT Sol        | 9/10                 | 8/10    |
| DeepSeek Flash | 7/10                 | 7/10    |

Agreed by both outside seats:

1. Build on the thread log, not the tape: the log exists for every thread, the tape only for captured sessions.
   Reuse the tape player's controls (one player, golden rule 15), with the tape as a second source of the same
   waypoints.
2. The shared and saved cursor is an event id (`?at=<id>`); time is the rail's scale and the label, never the
   identity. A seek resolves to the last visible event at or before the time; seq breaks ties.
3. Read-only: replay holds no live action, and a clear way back to live. Freeze the end of the replay when it opens.
4. Rights: the index, the transcript and follow updates are all read as the viewer; a hidden event gives a follower no
   update.
5. "False history" is the top risk: an output must never show before its end event. A tool row at the playhead before
   its result reads as unfinished.

Disagreements and how they were settled:

1. Skip idle on or off by default. Sol: off, jump during Play only. Flash: collapse gaps into a band you can expand.
   Settled: the rail collapses gaps longer than two minutes with no open tool span into a band labelled with the real
   duration, on by default with a switch (a thread spans days; an uncompressed rail is a thin line at the end), and
   Play steps marker to marker, so it never speeds through a gap.
2. Scope. Flash wants zoom, filters and lanes cut from slice 1; Sol wants a correct seek and rejoin first. Settled:
   one lane coloured by kind (no per-actor lanes yet), Fit and focal zoom, actor and file filters as two selects; the
   seek, URL and rejoin are the tested core.
3. People lane. Flash: authorship only, never who was watching (not in the log, and a privacy leak). Taken.

## Decisions (slice 1)

| Element                | Decision                                                                                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Where                  | A Replay mode on the thread panel (header ⋯ and palette), not a page: the transcript above is the thread's own timeline                           |
| Source                 | `threads.replay { thread }`: markers folded from the thread's messages read through `messages.list`, so every redaction on that read applies      |
| Markers                | turns (a message with text), tool spans (call → result, failed), edits (a mutation tool call that names a file), model switches, approvals (runs) |
| Freeze                 | The index answers `through`, the last seq it read; new messages after it are not merged until the mode reopens                                    |
| Playhead               | `?at=<marker id>` in the URL (typed URL state); unknown id falls back to the end and says so                                                      |
| Transcript at playhead | The thread's timeline over messages with `seq <= marker.seq`, the earlier pages loaded through the existing "Show earlier" read                   |
| Edit → diff            | Selecting an edit marker opens its tool row, whose body is the tools-core diff renderer (one diff renderer)                                       |
| Rail                   | Wall clock with idle bands; Fit, zoom in/out, modified wheel zooms around the cursor; zoom stays local                                            |
| Step                   | Previous / Next marker (`,` `.`), Space plays, Escape leaves; filters narrow the markers and the step targets                                     |
| Together               | The presenter's presence focus is `{ panel: 'replay', anchor: <marker id> }`; a follower seeks with it, a local seek detaches, Rejoin returns     |
| Phone                  | The dock takes the composer's place (the composer is inert in replay): rail with a 44 px hit area, then one row of 44 px controls                 |
| One player             | The `.notrereplay` page and the thread mode draw the same scrubber; the tape's waypoints are its markers                                          |

Deferred (in [plans/31-deferred.md](../plans/31-deferred.md)): fork at a marker; per-actor lanes; followers
playing in sync (presence carries committed seeks, not play state and rate); merging new events while replaying;
the workspace tree at the playhead (checkpoints are per turn, not per edit).

Slice 2 candidate: blame from the final diff — click a changed line, jump to the edit marker that introduced it.

## Appendix: round 2, verbatim

### Prompt

```text
Answer from knowledge only; do not run commands or edit files.

Round 2 of a design council. Product: a web app where people and coding agents work in "threads" (chat transcript + agent tool calls that edit files in a workspace, approvals, model switches). Owner asked: "replay what happened earlier with a timeline slider, solo or together".

Round 1 answers (two seats) suggested: FullStory/rrweb event jump, DaVinci/NLE zoomable tracks + markers + stepping, Figma version history + follow mode, LangSmith/Langfuse traces. Markers: turns, tool-call spans (failures visible), file edits, approvals, model switches, errors. Replay transcript synced to workspace state; selecting an edit shows its diff. Together: presenter drives, viewers pause locally and rejoin. Ideas: "start from the final diff: click a changed line -> jump to the edit/turn that introduced it"; "fork at any marker" (counterfactual run).

What we already have: (a) a deterministic UI-tape format used for bug reports: records of operation calls, played offline into the real thread view with play/step/seek/speed over precomputed waypoints; (b) every thread already stores timestamped messages, run items (tool calls with inputs/outputs, status), approvals, model changes, and per-turn file checkpoints with patches; (c) presence: each viewer heartbeats {panel, anchor} focus; "follow a person" moves your view to theirs. Every UI action must be a typed command; reads are server operations that redact per viewer rights.

Proposed slice 1: a "Replay" mode on a thread (toggle in the header), not a separate page. A bottom scrubber: tracks per lane (people, agents) with markers; zoom (wheel/pinch, fit), skip-idle compression of gaps > 2 min, step prev/next event (keys , and .), filter chips by person/agent/file. The transcript above shows only what existed at the playhead (fold of the thread log, not the UI tape). Selecting an edit marker opens its diff. Playhead in URL (?at=<event id>). Follow: presenter's focus carries the playhead; a follower who scrubs is "detached" with a "Rejoin" button. Server op returns the event index already redacted. Slice 2: blame from final diff -> marker. Fork-at-marker deferred.

Questions, terse: 1) Biggest risks/mistakes in this slice, ranked. 2) Should playhead be event id, timestamp, or both? 3) Reuse the UI-tape player or build on the thread log — which and why? 4) Skip-idle and zoom: exact behaviour you'd copy and from which product. 5) Phone (390 px) layout for the scrubber. 6) Score the proposal /10.
```

### GPT Sol

```markdown
OUGABOUGA

## SHOWCASE

1. **Biggest risks, ranked**
   1. ⚠ **False history.** A final tool row can show failure before the call finishes. Fold ordered start, finish, and approval transitions. Place file edits at the recorded turn checkpoint.
   2. ⚠ **Leaks between viewers.** Apply current viewer rights to the transcript, diffs, timeline metadata, and follow updates. A hidden event produces no follower update.
   3. ⚠ **Accidental live actions.** Make Replay read-only, with an explicit **Back to live**. Hold the replay endpoint steady as new events arrive.
   4. ⚠ **Follow feels out of sync.** Heartbeats can share committed seeks. Synchronized autoplay needs play/pause, rate, and a clock anchor. Any local seek detaches. **Rejoin** jumps to the latest authorized presenter position.

2. **Both.** Use `?at=<eventId>` as the saved and shared cursor. Use playback time for the rail and clock. A drag resolves to the last visible event at or before that time. Server sequence breaks ties and lets stepping reach every same-time event. Filters narrow markers and step targets. The transcript folds the full authorized history through the cursor.

3. **Thread log.** Build the read-only projection from recorded transitions and checkpoint patches. The tape captures one UI session. The log provides shared history across viewers. Reuse the tape’s playback controls and clock where they can accept a new event source.

4. **Skip and zoom.** Borrow rrweb’s playback skip, off by default. During Play, jump to the next visible event across gaps over two minutes with no visible active run, tool, or pending approval. Label the real duration on the wall-clock rail and allow manual scrubbing through the gap. Copy Resolve’s **Fit** for the full visible range and Figma’s focal-point zoom. Modified wheel or pinch keeps the time under the cursor or gesture midpoint fixed.

5. **390 px.** Use a two-row dock above the safe area. One full-width scrub rail with a 44 px hit area. One row for Previous, Play/Pause, Next, elapsed time, and **Events**. The Events sheet holds actor and file filters and precise jumps. Put **Rejoin** in the header.

6. **8/10.** The edit-to-diff jump gives Replay a clear payoff. Prioritize a correct seek and a reliable rejoin before adding dense lanes and file filters.
```

### DeepSeek Flash

````markdown
OUGABOUGA

SHOWCASE

**A. Risks, ranked**

1. **Replay lies. Highest risk.** "Show only what existed at playhead" only honest if log holds transitions, not final state. In-flight tool at T, streaming text half-written, approval requested vs decided, retry that superseded a run, compaction, queued turn. If a run item stores only final status, scrubber invents "running" hours early or shows "failed" before failure. ⚠ unknown: your log stores status per item — transitions or only end state? Same for approvals (request time and decision time both?). Same for checkpoints: per turn or per edit? If per turn, "file edit" markers are turn-granular; per-file rows only by diffing consecutive checkpoints. Guard: one server projection, golden fixtures replayed from ~10 real threads, invariant that output never appears before its end event.
2. **Moving target.** Thread appends while you replay. Without a freeze boundary, markers shift, followers drift, "jump to end" thrash. Pin high-water `seq` at open, banner "N new events", explicit "jump to live". Follow across that boundary undefined today.
3. **Two replay systems.** Tape player and log replay = two playheads, two "what existed at T" definitions, two waypoint encodings. They will diverge, and the tape cannot replay any history recorded before it existed.
4. **Payload/perf.** Event index redacted per viewer is fine; patches are not. Lazy-load diffs (you do), cluster markers at low zoom, canvas ticks past ~2k, virtualize lanes. Budget: index < 150 ms, first paint < 1 s for 10k events, else long threads feel broken.
5. **Writes escape replay.** Typed commands make this worse: same registry, so gate at command admission (a replay guard phase), not by hiding buttons. Composer, approve, cancel, send must return typed "history is read-only". Agent must receive nothing. Replay presence heartbeat needs its own kind or it moves your real anchor.
6. **Rights × follow × URL.** Viewer follows presenter to an event they cannot see. Resolve to nearest earlier visible marker plus a notice, never a 404 or a silent jump. Shared `?at=` link re-checks rights. Event id in URL exposes existence of a hidden event; acceptable if ids are opaque, not if they encode turn numbers.
7. **Axis lies about duration.** Wall-clock x-axis makes a 4 s turn look 3 min and a stalled run look normal (clock skew, restarts, idle compression). Use sequence order for identity and layout weight, wall clock as label only.
8. **People lane claims presence.** Who was watching at T is not in the log and should not be (privacy). People lane = authorship (messages, approvals, model switches, cancels), not viewers. Say so in the legend or the lane is a lie.
9. **Zoom and step are the most expensive pixels.** Anchored zoom, gesture handling, tick clamping, phone pinch: lots of surface for little insight at first. Accidental detach from follow is the sibling bug.

**B. Playhead identity**

1. Event id canonical. `?at=<eventId>` is the identity; sequence index and timestamp are derived.
2. Why: timestamps are ambiguous (skew, same ms, compressed gaps), ids survive follow messages, redaction re-checks, export/import, and later fork.
3. Unknown id → nearest earlier visible event plus "this point is not available to you / was removed". Never error page.
4. Timestamp lives in the label ("14:32 · +2m 10s from previous") and in search, never in the URL as truth.
5. Keep ids immutable; fork-at-marker later gets a new thread with new ids, so blame → fork stays additive.

**C. Tape or log**

Build on the thread log. Reuse the tape's _clock/actor and waypoint shape_, never its data path.

```diff
- timeline = tape waypoints (per client, wall-clock, recorded only after capture)
+ timeline = fold(ThreadLog[0..seq]) -> Event[]   // server, redacted per viewer
+ Event    = { id, seq, kind, actor, at, span?, status, checkpoint? }
- transcript = separate replay renderer
+ transcript = the live event reducer fed a prefix  // same render path
- playhead = t (ms)
+ playhead = id (canonical), t = label
```

1. Authority: log exists for every thread ever; tape only for captures made after the recorder shipped. Replaying old threads is the point.
2. Honesty: server fold can read what the client never saw (queued work, other viewers' approved changes).
3. One reducer: replay = live store fed `[0..playhead]`. "What existed" becomes true by construction, no second renderer to keep in sync.
4. Reuse: XState playback actor (play/step/seek/speed, detached), scrubber components, skip-idle band rendering. Tape becomes a second source adapter emitting the same waypoints, so bug-report replay rides the same UI.
5. Cost: one new operation (`thread.timeline`) returning a redacted, paginated event index.

**D. Skip-idle and zoom**

1. Skip-idle: copy rrweb's `skipInactive` — collapse gaps, render a band you can expand, never silently fast-forward. Improve on it: collapse only gaps with no open span and no event. A 6-minute agent run with a live tool call is the interesting part; hiding it hides the stall.
2. Band shows true duration ("4m 12s, nothing running"), Enter/click expands, a "show gaps" chip disables compression for the session. During playback, jump across a band with a one-beat caption, do not speed up.
3. Zoom: Chrome DevTools Performance / Perfetto — wheel anchored at cursor, shift+wheel pans, brush-drag on the overview zooms to range, double-click resets to fit, tick aggregation when density exceeds one per ~2 px, hard stop at ~12 px per event.
4. Keys: J/K/L shuttle (NLE), Space play/pause, `,`/`.` step (YouTube frame-step convention), `Shift+1` fit and `Shift+2` fit selection (Figma), Esc leaves replay.
5. Keep zoom local, not in URL. Playhead in URL, zoom not: share "where", not "how close".

**E. Phone, 390 px**

1. Replay scrubber takes the composer's slot. Composer is inert in replay, so no second bar, no lost height.
2. Two states: 44 px bar (playhead, elapsed, play/pause, "Following Ana · Rejoin") and ~168 px sheet (overview strip + controls row + filter chip). Drag handle, safe-area inset.
3. One merged lane on phone, colored by actor; lane stack and per-file rows only in the filter sheet. Legend inside the sheet, not on the strip.
4. No hover: tap marker → 44 px row in a detail sheet (actor, kind, time, "open diff"), snap to nearest marker within 20 px.
5. Pinch zooms, double-tap fits. Prev/next buttons replace keys; both 44 px. Handle has a 44 px invisible hit area, enlarged thumb while dragging.
6. Drag pauses; release stays paused. Predictable beats YouTube's keep-playing here.
7. Reference: YouTube mobile progress bar (chapter ticks, drag expands a preview label), not a desktop NLE shrunk down.

**F. Score: 7/10**

1. Concept, mode-in-place, lazy diffs, id playhead, rejoin: 9.
2. Data model: 6 — fold honesty depends on transitions you may not log; per-turn checkpoints cap marker granularity.
3. Scope: 5 — lanes + zoom + filters + keys + follow + diffs is two or three slices.
4. Safety and rights: 7 — command-level guard named but not designed; follow alignment across redaction missing.
5. Cut for slice 1: fixed-fit strip, play/step/skip-idle, diff on select, follow/detach/rejoin. Zoom, filters and multi-lane in 1b. That turns a 7 into a 9.

FEEDBACK NEEDED

1. Freeze at open, or live-tail with an explicit "live" playhead? Recommend freeze + banner, simplest honest semantics.
2. Before any UI: does the log record status transitions and approval decisions as separate events? If not, add them first — otherwise replay must show "unknown at this point", which is honest but weak.
3. Confirm people lane = authorship, not presence, and that "file edit" markers are turn-granular until checkpoints exist per edit.
4. OK to drop zoom and multi-lane from slice 1, ship fixed-fit strip first?
````
