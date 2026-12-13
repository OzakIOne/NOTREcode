# How should an all-day tool say "the connection dropped" or "reload for the new build" without moving the page? (2026-12-11)

Owner, 2026-12-11: the "Server restarted · Reload" bar is ugly and shifts the whole layout; the same goes for its
siblings (Reconnecting, Connected, Disconnected). Run as `ask-rephrased` (neutral need, nothing of ours shown) with two
fresh agents, then `replicate-best`.

## The neutral question (round 1, sent to both seats)

A dense developer web app open all day (rail, sidebar, many tabs, split panels, a thread with a composer; phone at
390 px, 44 px targets, keyboard). App-wide conditions to tell: the connection dropped and retries with a countdown (the
draft is safe); it came back; the server restarted and this page runs an older build, so a reload is needed but is the
person's call; low-urgency states (an automation session attached, an undo). Pain: a full-width strip at the top pushes
everything down and back up (twice for a two-second blip), reads as a heavy system bar, and sits for an hour for a
non-urgent reload. Asked: the 2–4 best products, what to copy and skip, the usual recipe (no layout shift, quiet to
loud, phone), one idea we would not think of.

## Round 1 answers (as they came, condensed to their claims)

### Seat A — Claude Opus 5.5 (knowledge only)

1. References: VS Code (state takes over an existing status-bar item; reload as a bottom-right toast; nothing pushes
   the editor), Linear (one small bottom toast stack; "new version — Reload" toast, then a small item) _(recall)_,
   Discord (blip shows nothing; longer outage in a fixed sidebar-foot slot; update as a quiet header icon) _(recall)_,
   Figma ("Offline — changes saved locally" in the existing toolbar) _(recall)_. Skip Slack's yellow full-width bars:
   "exactly the pain you described".
2. Copy: a fixed slot whose height never changes; transient notices in one fixed stack, 16 px from the edges, ≤ 320 px,
   36 px rows, 6 px radius; wording "what is safe, what happens, one action" ("Offline · draft saved · retrying in 8s ·
   Retry now", "New version ready · Reload", "Back online"). Skip spinners under 2 s, red for states needing no action,
   forced reload countdowns, stacking.
3. Recipe: one status store, two renderings (slot, floating stack), one live region; animate opacity/transform only
   (150 ms in, 200 ms out); ladder 0–2 s nothing, 2–10 s quiet, > 10 s countdown + Retry now, "Back online" only if the
   outage was visible; update toast once, then a persistent small item; save draft/scroll/layout before reload so
   Reload is safe; phone: chip in the header, toasts above the composer with safe-area inset.
4. Idea: reload by itself when the tab is hidden or idle with no draft, restore state, toast "Updated · What's new".
   Also dim live parts (timestamps, running badges) during an outage.

### Seat B — GPT-6 Luna (knowledge only)

1. References: VS Code status bar (thin row that never moves the editor), Linear toasts (one line, one action,
   auto-dismiss) _(recall)_, Google Docs "Saving… / Offline" beside the title _(recall)_. Skip Slack's full-width bar,
   GitHub's top flashes and modal "Reconnecting" dialogs.
2. Per state: drop silent for 1.5 s, then a status item "Reconnecting in 8 s · Retry"; "Back online" toast 2 s, overlay
   only; update never auto-dismisses, "Update ready · Reload", a "Later" that snoozes; automation as a rail icon; undo
   as a 5 s toast.
3. Ladder: 0–1.5 s nothing; then the status item; > 30 s a toast plus a chip by the composer; reserve slots up front,
   toasts as fixed overlays; 6–8 px radii, quiet borders, colour only on error; reduced motion keeps only opacity.
4. Idea: during a drop say what keeps running ("3 agents still running · last seen 12:04"), since agents run on the
   server.

## Where they agree, and what we took

| Element                    | Best reference (both seats)    | notrecode before                        | Verdict                                                                               |
| -------------------------- | ------------------------------ | --------------------------------------- | ------------------------------------------------------------------------------------- |
| Placement                  | VS Code / Linear corner notice | full-width row in the page flow         | **copy**: the page's existing toast surface (`toast-classes.ts`), bottom right        |
| No layout shift            | overlay, never in flow         | pushed the layout down and back up      | **copy**: `position: fixed`, nothing in flow                                          |
| Blip grace                 | Discord (both: 1.5–2 s)        | showed at once                          | **copy**: 2 s before Reconnecting shows                                               |
| "Back online"              | only after a visible outage    | "Connected" after every drop            | **copy**                                                                              |
| Update / restarted         | Linear: Reload + Later         | stayed for as long as the page lived    | **copy**: Reload, and × (Later, `page.connection.later`)                              |
| Wording                    | Figma: what is safe            | "Your draft stays on this page"         | **adapt**: "Draft kept"                                                               |
| Persistent status-bar item | VS Code                        | —                                       | **deferred**: a folded update could live in the status bar; not built yet             |
| Auto-reload when idle      | seat A's idea                  | —                                       | **proposed** to the owner: touches "reloading is the person's decision"               |
| "N agents still running"   | seat B's idea                  | —                                       | **proposed**                                                                          |
| WebMCP pairing strip       | —                              | inline row, foldable into a status chip | **kept**: owner rounds 11/13/15 chose Chrome's inline bar so it never covers controls |

## Not done yet

1. Round 2 (showing our default to the seats) and the `replicate-best` visual council (median ≥ 8) have not run.
2. The update card has no screenshot: the only system path that raises it (`served-hot-reload`) rebuilds the server
   (10 min); the reconnecting card is shot in `apps/web/artifacts/reconnect/`.
