---
work: plan
id: wbsync01
workstream: rcjhw814
short: Sync
audience: internal
---
# Web client sync engine: what is left

> The engine is built. How it works is in [apps/web](../../apps/web/README.md#how-the-page-syncs), its decisions are in
> [plans/09](../09-decisions.md), "Web page sync", and what was put off is in [plans/31](../31-deferred.md). This file
> keeps the open work only. Owner ask `^n31anv3z`.

## Left by the comparison with the localfirst.fm field (2026-12-24)

[The note](../../research/sync-engine-compare-2026-12-23.md) says keep ours, provisionally. The lines come from ask `n31anv3z`.

- [ ] Finish the comparison: outside rounds, server time per read, and a repeat of the scroll-up case (backlog `fj1z`, ask n31anv3z) ^h4kq7wzt
- [x] A plugin stream that fails unexpectedly tells the page instead of leaving it waiting: reproduce it in a test, then fix `packages/transport/src/server.ts` (backlog `r3a8`, ask n31anv3z) ^c9vm3xdp

### What settles the three parts (council of 2026-12-24, provisional until measured)

"Not modified" and shared reads stay on in every run; only the named part is switched. Scratch home, on the fleet. Nothing
is removed before the lead has seen the result. The numbers are judgements of the council and the note.

**Page catalogs**

1. Speed: on a loaded page with a 150 ms round trip, open a panel that waits for a catalog, 100 times with and 100 without
   them, from click to drawn.
2. Correctness: change a participant's permissions 100 times without touching a plugin. Checked once on 2026-12-24: the two
   page catalogs are kept after a removal, and equal what the server still answers that person. The plugin and tool lists
   pass the same check on a served installation (`packages/runtime/test/kept-lists-access.test.ts`, bookmark `l-page-use`).
3. **Keep** when the median is at least 50 ms faster and no catalog is outdated after 1 s.
4. **Remove** when it is less than 50 ms faster, or when a permission change leaves an old catalog and cannot be made to
   drop it.

**Stored pages**

1. Use: over two weeks of ordinary use, count (numbers only) the older-page reads and those answered from the device. The
   count (bookmark `l-page-use`) stays in each browser under the `localStorage` key `notrecode.stored-pages.use`, holds
   counts and times only, and stops 14 days after its first read. The time includes the access question. The share is
   `device` over `device + server + refused + unanswered`; `again` is a page the tab already had and does not count.
   **Start:** 2026-12-24 05:11:42 CET, when the live server began to run the access fix (`l-kept-access`) and the count
   (server build f2ef3399). **End:** 2027-01-07 05:11:42 CET. On that day read it, decide, and remove
   `plugins/members/src/page-use.ts` with its calls.
2. Speed: read three older pages, reload, scroll up again, at 150 ms and 5 Mbps, 30 runs each way.
3. Correctness: between the read and the reload, delete the thread, archive its oldest part, make it private, and add a
   guard that hides part of a message.
4. **Keep** when at least 20 % of those reads come from the device (GPT's floor was 10 %), the 95th percentile is at least
   200 ms faster, and no page is drawn that the server would not give now.
5. **Remove** when any of the three fails. A test on 2026-12-24 showed that a stored page was drawn for a person who had lost
   access. The fix (bookmark `l-kept-access`) asks the server before drawing each stored page, for at most 2 s; that
   wait counts in the speed, and if the stored pages then save nothing they go. Asking once per thread and connection would
   be cheaper, but a tab that has the thread closed hears nothing of a removal. The guard case is still open.

**Followed reads**

1. Freshness: change a setting on a second device 100 times, 20 of them during a reconnect of the first and some while a
   read is in flight. Count views still old 1 s after the change, or after the reconnect for those 20, with and without them.
2. Use: replay the recorded page session and count settings and account reads.
3. **Keep** when no view is old with them, and either some are without them or they save at least 20 % of those reads.
4. **Remove** when no view is old either way and they save less than 20 %. A view that is old with them is a fault to fix
   first.

- [ ] Page catalogs: run the speed and permission cases above; keep at 50 ms faster with none outdated, else remove (ask n31anv3z) ^w5tcatgs
- [ ] Stored pages: count their use from 2026-12-24 05:11:42 CET (the access fix is live, server build f2ef3399) to 2027-01-07 05:11:42 CET with the access question in the time, remove the count that day, then run the speed and correctness cases above; keep at 20 % use, 200 ms faster and no wrong page; if they save nothing, remove them (ask n31anv3z) ^w5tpages
  How the owner reads the count on 2027-01-07. No page shows it, and a phone cannot show it by itself (its address bar
  cannot run the line below, the page's script policy refuses it): a phone needs a computer and a cable.
  Every browser, every installed app and every address of the server keeps its own count, so read each one in use.
  (1) Computer, Chrome or Edge: open NOTREcode at the usual address, press Option+Command+J (Ctrl+Shift+J on Windows and
  Linux). Safari: turn on Settings > Advanced > "Show features for web developers", then press Option+Command+C.
  (2) iPhone or iPad, needs a Mac: on the phone turn on Settings > Apps > Safari > Advanced > Web Inspector (older iOS:
  Settings > Safari > Advanced), connect the cable, open NOTREcode on the phone and keep it on screen. On the Mac, in
  Safari's Develop menu, choose the phone, then the NOTREcode page (an installed one is under "Home Screen Web Apps"), then Console.
  (3) Android with Chrome, any computer with Chrome: on the phone tap the build number seven times, turn on Developer
  options > USB debugging, connect the cable and accept the question, open NOTREcode. On the computer open
  `chrome://inspect/#devices`, press Inspect under the NOTREcode page, then Console.
  (4) In the console paste this line, press Enter and send the answer with the name of the device and browser (Chrome may
  first ask to type `allow pasting`):
  `(u => u ? 'first ' + new Date(u.since).toLocaleString() + ', ' + Math.min(14, (Date.now() - u.since) / 864e5).toFixed(1) + ' days, ' + JSON.stringify(u) : 'nothing counted')(JSON.parse(localStorage.getItem('notrecode.stored-pages.use')))`
  It answers the first day, the number of days and the counts, or `nothing counted`.
  Report each browser with its own first day and days; one with clearly fewer than 14 days is named as such and never added
  up as a full one. A Safari tab (not an installed app) can lose its count after 7 days of Safari use without a visit to
  NOTREcode, so a late first day there may be a restart. The steps for phones come from the Apple, WebKit and Chrome
  guides and were not tried on a real phone.
- [ ] Followed reads: run the second-device and replay cases above; keep when they prevent an old view or save 20 % of the reads, else remove (ask n31anv3z) ^w5tfresh

## What the page still asks twice (2026-12-26, ask 3d8knvx3)

Counted with `verification/bench/web-traffic/compare.ts repeats` on a scratch server; the numbers and what was repaired are in
[its README](../../verification/bench/web-traffic/README.md#what-a-page-asks-or-hears-twice). Still open, largest first:

- [ ] A page opened again hears about 74 kB it already had (`threads.facts` 21 kB, `threads.list` 18 kB, `config.get` 10.7 kB, `onboarding.status` 9 kB, `threads.watch` 8 kB) and a dropped connection 16.5 kB: let more reads answer "not modified" from the copy the device keeps, as the page catalogs do. `config.get` stays out, its answer may hold a secret ^n7rwarm2
- [x] `agents.list` was asked as `{}` and as `{ includeModels: true }`, so the 30.6 kB list came down twice. The page now asks which agents run the thread's model: 83 B instead of 30,632 B in a streamed answer (measured, 2026-12-26) ^n7ragnt3
- [ ] Status items that show the whole installation are built again for every thread opened: `participants.resolve` and its watch, `watchtower.diff` and its watch, `runs.statusLines` with `runs.watchLifecycle`, `processes.watch`, about 7 calls per switch. Keep them mounted, or let the reads outlive them ^n7rstat4
- [ ] Opening a thread sends about 45 small reads, and more than half of what comes down is the envelopes around them. Joined updates (`net/line-2`) shorten the envelopes; measure again once they are on main, then decide whether one call for the thread's small reads is still worth it ^n7rjn5pd
- [x] While a thread is open the page reads its context cards and its bands again every 30 seconds, and all 20 answers in five minutes were the same. The timers stay, because many cards and bands announce no change; the server now answers "not modified": 1,520 B instead of 12,460 B in five minutes with one agent at work (measured, 2026-12-26) ^n7rtck9d
- [ ] During one turn the page reads the same thing again and gets the same answer: `agent.queue.list` 3 to 4 times, `threads.facts` 3 to 4 times, `ui.contextCards` twice (2.4 kB), `config.get` (1.5 kB). Name in each write's `invalidates` only what it changes ^n7rtrn6d
- [ ] Some views send a read through `invokeById` without `readOnly: true`; the client takes it for a write and asks its other answers again. Seen in the code, cost not measured: the `src/ui` of agent-browser, bubblify, backlog, compositions, drafts (`cursor-overlay.ts`), drop, invites, launcher, inspect (`page-slots.ts`), config (`profiles.ts`, `history.ts`) and threads (`mention-*.ts`). Better than fixing each: the client knows from the operation list which ids only read ^n7rread7
- [ ] `workspaces.status`, `.base` and `.changes` are refused for a thread without a workspace, 3 refusals and about 1.1 kB per switch: one of them could answer "none" and the other two not be asked. Which error it is was not checked ^n7rwksp8
- [ ] A cold start asks `installation.updates`, `inbox.counts` and `projects.list` twice, about 1 kB together ^n7rcd9st
- [x] The offline page test failed at random, on main too: Playwright's `setOffline` returns before a service worker is cut off (3 of 16 switches let one more request through), so the reload got the live page instead of the kept copy. `goOffline` (`@notrecode/web-testing`) waits until the worker is refused; 16 of 16 reloads then showed the notice. The live page was empty only while it tried again (about 8 s), then said "This page could not start… Reload it once the server is back". ^n7bffnw3

## Open items from the byte work (2026-12-24)

- [x] Picking a turn in the thread statistics' jump list goes to it also when its row is not loaded yet: it now loads the turn first, as the turn rail does ^n7bjmp11
- [ ] Measure what a covered thread tab costs, with several thread tabs open behind the one on screen while agents answer: add a covered-tabs option to `verification/bench/tab-memory/tab.ts` and compare one build with the covered-tab change and one without. That change is proved by tests, its saving in bytes and CPU is not measured (ask n31anv3z) ^cvrdtabs
- [ ] The rail loads the next page of threads only when a person nears its end: a cold start read pages 1 to 3, about 9.5 kB each before compression (seen in recordings of 2026-12-24; the likely cause, folded sections leaving the end of the list in view, is read from the code). Count the requests again first, the start has changed since (ask n31anv3z) ^n7bra7n3
- [ ] Run `plugins/drafts/test/kept-draft.system.test.ts` on a Mac: it was red on m1 on 2026-12-24, and the test's own caret fix was seen green on Linux only. In the same pass, hide a real browser tab with the Host panel open and see its feed stop (ask n31anv3z) ^kdmacchk
- [ ] A follow-up from the page sync work, with its details in the private notes under this id (ask n31anv3z) ^hwrghts2
- [ ] Opening a long folded message at the end of a thread keeps the line you pressed in place: the thread is anchored at its bottom edge, so the text grows upward and the page shows the end of it (seen 2026-12-24 in the folded-thread screenshots) ^n7bfd2dd
- [ ] Find in thread scrolls to the line it found: the bar centres the message or the tool row, so in a text taller than the page the marked words can stay out of view (`find-marks.ts` paints and never scrolls; the same before the folding) ^n7bfnd44
- [ ] A jump to the first turn of a thread stays exactly where it lands: 13 px of loading mark and gap above the first row go away about 20 frames later and the turn moves up by them, on desktop and phone, also before the folding (measured on main 93e44996, 2026-12-24); `turn-rail.system.test.ts` fails on it only when the page is slow ^n7bdrft5
- [x] The random-writer check covers a thread's messages and the real WebSocket (`plugins/members/test/sync-divergence.property.test.ts`) and a paired server that stops and starts (`plugins/paired-servers/test/sync-divergence-paired.property.test.ts`), next to the thread lists it began with (ask n31anv3z) ^r7wdsmsg
- [x] A person's thread list is not told about a thread they never saw: the id of somebody else's private thread arrived when it was archived or purged. Only the id, never its title (ask n31anv3z) ^r7wdhdn1
- [ ] Check the thread list and an open thread between two real paired machines: one sleeps, loses its network and comes back while both write. So far this is proved only by two servers inside one test process (ask n31anv3z) ^r7wdtwmc
- [x] A kept link to a purged thread opened an empty thread with a CLI hint and a composer; it says that the thread is not found and offers the thread list or a new thread (ask n31anv3z) ^r7wdgkbn
- [ ] Compressed answers wait in line on a busy server: a page on another machine still pays one wait per compressed frame (measured 537 ms against 2 ms for ten answers and a page). The cause is the line itself: 35 to 60 answers finished on the connection in the second before most slow live pages. Measure fewer answers, a higher size limit and a larger zlib chunk over a real network, then choose (`packages/transport/src/node-server.ts`) ^z4pdqf7k
