# Multiplayer in the web frontend: what each person sees (2026-12-06)

Owner: "it really is about time that we think & design the multiplayer features in the web frontend now … ask
rephrased, replicate, debate with council." This doc records the capture of today's state, the two outside rounds
(ask-rephrased), the council and the slices built. The design itself is in
[plans/work/multiplayer.md](../plans/work/multiplayer.md) §8–§10.

## 1. Today's web, captured (scratch `notre serve`, owner + two guests)

A scratch instance with the owner at 1280 px, a member guest "Bea" at 1280 px and a viewer guest "Cy" at 390 px on one
thread (the `apps/web/test/multiplayer.system.test.ts` fixture, extended for the capture):

| Screen                                                                                                            | What it showed                                                                                                                                                                                           |
| ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [owner, shared draft](../apps/web/artifacts/multiplayer-before-desktop-owner-shared-draft.png)                 | "3 watching" with grey initials (count includes yourself); Bea's caret named in the owner's composer; the thread list row shows no sign that anyone else is there.                                       |
| [member guest](../apps/web/artifacts/multiplayer-before-desktop-member-guest.png)                              | Red "triggers.list is not exposed by this server…" and "agent.queue.list is not exposed…" lines under the timeline; the owner reads as `owner` (the fixture's raw id); a "New thread" tab it cannot use. |
| [viewer guest, phone](../apps/web/artifacts/multiplayer-before-phone-viewer-guest.png)                         | The full composer although every send is refused; the same red lines; nothing to do but read.                                                                                                            |
| viewer approval, phone (`members-viewer-phone-03-refused-approve.png`, deleted by the M4 revision, in its parent) | Approve and Reject offered to a viewer; each press answered with `guest guest:inv_…:2 has no approve grant on thread 7b29…`.                                                                             |

Private notes (fed the neutral need, never sent): presence answers "who" only inside an open thread; nothing says who
is driving; people have no place to talk to people; a viewer is handed controls the server refuses; nobody but the
loser of an approval race learns who approved.

## 2. Round 1: the neutral need, two fresh agents (no default shown)

The prompt described a self-hosted agent workbench with threads, roles, presence, follow, first-approval-wins and a
shared draft, then the pains (presence only inside a thread, no people-only anchored comment, nobody knows who drives,
viewers idle, mentions lost, access invisible) and the constraints (390 px, 44 px, keyboard, human-only decisions,
small radii, comments must never reach the agent). Seats: Claude Opus 5.5 (medium, `claude -p`), GPT 6.2 Sol (high,
`codex exec`). Answers as given:

| Need            | Opus (round 1)                                                                                                        | Sol (round 1)                                                                                                               |
| --------------- | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| References      | Figma, GitHub PR review, Google Docs, Linear, Tuple / Live Share                                                      | Slack, Figma, GitHub, VS Code Live Share, Google Docs                                                                       |
| Presence        | Discord voice-channel sidebar: ≤3 avatars under each thread row + typing dot + agent glyph; a People view in the rail | Slack-style People popover atop the rail; ≤2 initials + count on occupied rows; Typing only while typing                    |
| People comments | GitHub gutter "+" on a diff line / message / tool call; separate store; "Send to agent…" turns one into an annotation | Figma pin on a passage, GitHub gutter on diff lines; keep the excerpt when outdated; "Quote to agent" opens a private draft |
| Who drives      | Tuple soft control: a typing lease ("Sam is driving"), others Queue; steering asks first; Ask to drive / Take over    | Live Share: "Maya is driving Orion", private drafts, Request control, handoff                                               |
| Viewers         | Reactions 👍 👀 ❓ ⚑ on long-press; ⚑ on an approval pings approvers; a commenter role                                | Google Docs "Can comment" as an explicit addition; copy link to a passage                                                   |
| Notifications   | Linear inbox: For you / Agents; E done, H snooze, J/K                                                                 | For you / Needs action / Runs; each row opens at its anchor                                                                 |
| Access          | Google share dialog in the thread header: person, role, last seen, Remove; guests grouped; link row                   | Share in the header: people, guests, links, effective rights and where each comes from                                      |
| Phone           | GitHub Mobile review: link opens on the pending item, sticky Approve / Deny / Comment bar                             | Full-width Thread / Review / Inbox; comments as a sheet; focus returns to the anchor                                        |
| Build order     | presence channel → roles + Share → comments → reactions → driver lease → inbox → phone                                | boundaries + Share → comments → explicit control → ambient presence last                                                    |
| Idea we'd miss  | An agent-visibility lens: an eye glyph per item; hold Alt to dim what the agent will not read                         | Pin a review request to evidence: two diff lines + a tool result + one question; show what changed before the reply         |

## 3. Round 2: our default shown

Our default ([plans/work/multiplayer.md](../plans/work/multiplayer.md) §8 as first drafted): coloured avatars and
presence on thread rows first, people comments on a message second, then commenter + Share, keep the shared draft.

| Seat | What it changed                                                                                                                                                                                                                                     | What it dropped                                                | First two slices                                                   | Score |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------ | ----- |
| Opus | Diff-line comments with message comments; server-side exclusion; a steer guard now ("Sam sent 6 s ago · Steer anyway / Queue"); "Sent by Sam · with Lee"; a fixed contrast-checked palette with initials; a viewer ⚑ Flag; define "assigned to you" | driver lease, Ask to drive, rail People view, the reaction set | comments (messages + diff lines) + mentions; Share + commenter + ⚑ | 7/10  |
| Sol  | Actions name the target agent ("Queue for Finch"); Queue by default while running; one send per draft revision; "Quote in message" with a private preview; Hide my location hides rows too; Needs action only for eligible deciders                 | driver lease, handoff, private drafts as default               | phone approval invite → receipt; message comments + mention links  | 8/10  |

Both moved: the driver lease is gone (the shared draft stays, D8), presence on rows fell to last.

## 4. Council (Opus 5.5 medium, GPT 6.2 Sol high, DeepSeek 4.1 Flash)

Seats found at run time: `list_subagent_models` named claude-opus-5-5, codex gpt-6.2-sol and opencode-go
deepseek-v4.1-flash; this subagent could not start subagents (depth limit), so each seat ran through its official
CLI (`claude -p`, `codex exec -s read-only`, `opencode run` on `opencode/deepseek-v4.1-flash-free`, effort flag not
offered by that CLI: default effort). One round on design v2 and five contested choices:

| Choice                         | Opus                                                                                                   | Sol                                                           | Flash                                                                                                                | Decision                                              |
| ------------------------------ | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| First two slices               | (e) guest-clean, then (c) phone approval → receipt                                                     | (e) then (c)                                                  | (e) then (c)                                                                                                         | **(e) then (c)**, built (§5)                          |
| Comments v1 anchors            | messages only; generic anchor `{kind,id,excerpt}`                                                      | messages only; Outdated + link to the discussion              | messages only; `{kind,id,excerpt,rev}`                                                                               | messages only, generic anchor                         |
| Queue by default while running | yes, button says Queue; guard only with others present                                                 | yes, "Queue for <agent>"; one send per revision               | yes, label changes; guard on "changed since you read", not a timer                                                   | yes; guard trigger OPEN (timer vs changed-since-read) |
| Viewer Flag / invite default   | keep Flag (rate-limited); named → commenter, anonymous → viewer                                        | defer Flag; default viewer                                    | Flag yes; default commenter                                                                                          | OPEN for the owner (§7)                               |
| Cuts / gaps                    | cut "with Lee"; approval bound to request id + command hash; audit log; Remove cancels queued messages | stage Quote privately; Needs action only to eligible deciders | cut presence on rows for now; out-of-app delivery; owner deletes comments; @agent in a comment does nothing (say so) | folded into the plan rows                             |
| Score for design v2            | 7/10                                                                                                   | 8/10                                                          | 7/10                                                                                                                 |                                                       |

Disagreements kept: viewer Flag (Sol defers, Opus and Flash want it), invite default role (three different answers),
the steer-guard trigger (Opus/Sol 10 s window, Flash "changed since you last read").

### Council round 2 (on M4 and M5 as built)

| Seat           | Round 1 | Round 2 |
| -------------- | ------- | ------- |
| Claude Opus    | 7/10    | 7/10    |
| GPT Sol        | 8/10    | 8/10    |
| DeepSeek Flash | 7/10    | 7/10    |

All three: move approval binding (request id + tool + arguments + working directory, stale decisions refused, the row's
waiting state cleared from the same decision) ahead of comments, because Share widens who can approve; viewer Flag no
(a commenter's comment is the flag); steer guard on "changed since you read", not a 10 s window; "with Lee" only when
Lee's text is in the sent revision. Risks raised: a viewer reads the tool's arguments on the approval card (they may
hold secrets: Opus and Flash would redact them for anyone without `approve`); the receipt resolves the name at render
time (store a name snapshot with the id); one receipt slot loses earlier decisions (keep each in the transcript).
Still split: the default invitation role (Opus viewer for links and commenter for named people, Sol viewer, Flash
commenter). M4's quiet path only hides the transport's not-exposed refusal (`by: 'transport'`); a guard's refusal or a
fault still shows, as Opus and Flash asked.

## 5. Built (M4, M5)

| Slice                                      | Reference taken                                                                                    | Proof                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| M4 guest-clean thread                      | Google Docs "View only", Figma "Can view", Slack hiding approval buttons from those who cannot act | `apps/web/test/guest-thread.effect.test.ts`; `apps/web/test/members-viewer.system.test.ts` (viewer at 1280 and 390: View only, "Waiting for approval", no alert) → [desktop](../apps/web/artifacts/members-viewer-desktop-01-reading.png), [phone](../apps/web/artifacts/members-viewer-phone-01-reading.png)                                                                                                                                                                                                            |
| M5 everyone reads who answered an approval | Slack's "Approved by @x" replacing the buttons; Linear's attributed activity                       | `plugins/runs/test/answered-by.test.ts` (red before: no `answered`); `apps/web/test/run-control.effect.test.ts`; `apps/web/test/multiplayer-approval.system.test.ts` (Bea approves at 390, owner at 1280 reads "Approved by Bea"; red with the server change removed) → [asked](../apps/web/artifacts/multiplayer-approval-phone-01-asked.png), [phone receipt](../apps/web/artifacts/multiplayer-approval-phone-02-approved.png), [owner receipt](../apps/web/artifacts/multiplayer-approval-desktop-02-receipt.png) |

Gaps seen in the new screenshots, left for later slices: the guest still gets a "New thread" tab and the thread list's
"+" it cannot use; the thread row keeps "Waiting for approval" a moment after the answer; the owner's name falls back
to its id when no profile names it (the fixture's `owner`; a real install names `$USER`).

## 6. References (what each does, for the plan)

1. Figma: avatar stack, observation mode (click an avatar; any input stops), Spotlight / Ask to spotlight, cursor chat,
   comments pinned to canvas, viewers may comment
   ([Spotlight](https://help.figma.com/hc/en-us/articles/360040322673-Follow-along-with-observation-mode),
   [Observation mode](https://www.figma.com/blog/figma-feature-highlight-observation-mode/)).
2. tldraw: remote cursors in the user's presence colour from a fixed palette, follow a user's viewport
   ([cursors](https://tldraw.dev/sdk-features/cursors), [collaboration](https://tldraw.dev/sdk-features/collaboration)).
3. Linear: one inbox with reasons, keyboard triage, notifications by channel
   ([notifications](https://linear.app/docs/notifications)).
4. Google Docs: viewer / commenter / editor, Suggesting mode, comments on a selection, `+mention` assigns
   ([suggesting mode and roles](https://thedroidguy.com/google-docs-suggesting-mode-1291059)).
5. Notion: avatars faded unless viewing now, comments on a block or selection, page updates
   ([Notion VIP](https://www.notion.vip/insights/collaborating-in-notion-comments-mentions-reminders)).
6. VS Code Live Share: follow a participant from the list, Focus asks everyone to follow; shared terminals read-only
   ([Live Share follow/focus](https://learn.microsoft.com/en-us/visualstudio/liveshare/use/coedit-follow-focus-visual-studio-code)).
7. Zed: click an avatar in the title bar to follow, "follow next collaborator"
   ([channels](https://zed.dev/docs/collaboration/channels)).
8. Slack huddles: avatars of who is in the huddle on the channel, a huddle thread keeps notes
   ([huddles](https://slack.com/help/articles/4402059015315-Use-huddles-in-Slack)); Slack approval messages replace
   their buttons with "Approved by @x" _(recall)_.
9. GitHub PR review: line comments, threads, Resolve, Outdated with the original excerpt _(recall)_.

Whiteboard sketches were not made: the capture and the built slices' screenshots carried the layouts this round; the
comment thread and Share sheet layouts (M6, M7) are the place to sketch them next.
