# Web time to first interaction, and smooth remote carets (2026-12-06)

Owner round 38, items 12 and 13: "Web time to first interaction: measure; target < 1 s; improve" and "Live cursors:
smooth them with steveruizok/perfect-cursors (MIT; spline interpolation of sparse updates)".

## Ask-rephrased

Round 1 went to the NOTREcode lead (`dshx_comm_send`, correlation `r38-perf-cursors`, 12:10) with the need only: a
plugin-loaded single-page shell served by a local server, a person who wants to type as soon as possible on a laptop
and a mid-range phone, a page that must stay usable when plugins fail; which apps get from URL to typing fastest and
how; and, as a decided yes/no, what to watch for when smoothing sparse collaborator cursors with a spline. This agent
runs at the maximum delegation depth, so it could not start two fresh agents on other providers; the lead was the only
helper reachable. No answer had arrived when the work landed; round 2 (the default below) went at 12:55. Answers that
arrive later belong here verbatim, under their round.

## References

| Need                                     | Reference                                                                                                                                                                                     | What it does                                                                                           | Verdict                                                                                                                                                                                                                        |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Boot before the network answers          | [Slack, "Service Workers at Slack"](https://slack.engineering/service-workers-at-slack-our-quest-for-faster-boot-times-and-offline-support/)                                                  | Cached HTML, a persisted store and a service worker boot a stripped client before the API answers      | **Adapt later.** notrecode's service worker already serves hashed assets cache-first; painting the shell from the last `ui.contributions` and layout kept in the browser is the next step (CANDIDATE in `plans/03-harness.md`) |
| Local-first startup                      | [Linear's sync engine (reverse-engineered)](https://github.com/wzhudev/reverse-linear-sync-engine)                                                                                            | The UI reads IndexedDB; the network only syncs deltas                                                  | **Skip for now.** notrecode's data lives on the serving machine; a snapshot of the shell's own reads is the proportionate copy                                                                                                 |
| Fewer round trips before the first frame | Chrome's `modulepreload` (_recall_), Vite's preload helper                                                                                                                                    | Declare the module graph up front so it downloads in parallel                                          | **Copied** for the lazy chunks the composer needs; a wider list measured slower                                                                                                                                                |
| Measuring                                | Lighthouse mobile profile (_recall_: 4× CPU, 150 ms RTT, 1.6 Mbit/s)                                                                                                                          | A reproducible "mid-range phone"                                                                       | **Copied** as `phone-4g`; `phone-wifi` (4× CPU, 20 ms, 30 Mbit/s) is the LAN case notrecode actually serves                                                                                                                    |
| Smooth remote cursors                    | [perfect-cursors](https://github.com/steveruizok/perfect-cursors) (tldraw), [Liveblocks, "How to animate multiplayer cursors"](https://liveblocks.io/blog/how-to-animate-multiplayer-cursors) | Each update joins a Catmull-Rom spline; the cursor travels it over the time between updates (≤ 300 ms) | **Ported** (owner's pick), with the changes listed in `apps/web/src/web/views/perfect-cursor.ts`                                                                                                                               |

## Measurements

`node verification/bench/tti/web.ts <built notre.mjs> [runs] [profiles]` (`verification/bench/tti/README.md`): a built `notre serve --port 0` on a
scratch home, cold = a fresh browser profile, warm = its next visit (HTTP cache and service worker in place), the clock
stops at the first frame where the composer is laid out and enabled, and a Playwright fill proves it took the text.

Before the change, the biggest cost was not code size: on a kept session the served page opened a throwaway WebSocket
(handshake, a 30 kB `Welcome`, the 74 kB `ui.contributions`), closed it, and only then opened the shell's own; the CPU
profile on a 4× phone showed Effect's vendor chunk (~250 ms), native parse/style (~300 ms) and no single hot function.

M-series Mac, the owner's working machine at load average 24–34 (other agents' builds), three interleaved rounds per
build, medians in ms to a usable composer (desktop: five rounds of four):

| Profile                                | Load | Before | Session check on the shell's socket | + boot preloads |
| -------------------------------------- | ---- | -----: | ----------------------------------: | --------------: |
| desktop                                | cold |    360 |                                 312 |             288 |
| desktop                                | warm |    349 |                                 329 |             302 |
| phone Wi-Fi (4× CPU, 20 ms, 30 Mbit/s) | cold |  1 400 |                               1 371 |           1 277 |
| phone Wi-Fi                            | warm |  1 229 |                               1 231 |           1 047 |
| phone 4G (Lighthouse)                  | cold |  6 036 |                               5 010 |           4 906 |
| phone 4G                               | warm |  3 073 |                               1 987 |           1 961 |

At load 12–14 (one run of three before any change): desktop 224 / 213 ms, phone Wi-Fi 1 224 / 969 ms, phone 4G 5 732 /
2 693 ms (cold / warm); after the session change 188 / 283, 1 147 / 852, 4 759 / 1 780.

## Decisions

1. **The served page checks a kept session on the shell's own connection** (built). A refusal reloads the tab onto the
   old strict path, which probes first and names the reason; `apps/web/test/served-boot.system.test.ts` proves one
   socket before the composer and a revoked session still ending on "no longer accepts this session".
2. **`index.html` preloads exactly the lazy chunks a desktop load had fetched when the composer appeared** (built). A
   first list with the timeline, onboarding card and header controls moved 240 kB ahead of the composer and measured
   slower on the phones; `apps/web/test/boot-preload.test.ts` keeps the timeline and the whiteboard off it.
3. **Target status**: desktop is under 1 s cold and warm (~0.3 s under load). A 4×-CPU phone on Wi-Fi is at ~1.0 s warm
   and ~1.3 s cold under this load; on 4G the cold load is bandwidth-bound (~410–480 kB gz before the composer) and the
   warm one is the socket's payloads. Not met there; the next costs, in measured order:
   1. `Welcome` (30 kB of contract fingerprints) and `ui.contributions` (74 kB, now read twice on one socket: the check
      and the shell) go as JSON text; frame compression exists but is off with a 1 MB floor (`verification/bench/payload`).
   2. The first call of each operation hashes its schema for the drift check (~20 ms on a desktop for
      `ui.contributions`, ×4 on a phone); precomputing the page's fingerprints at build time removes it.
   3. Paint the shell from the last `ui.contributions` and layout kept in the browser (Slack's approach), then
      reconcile.
   4. Brotli instead of gzip for the embedded assets.
4. **Remote carets glide** (built): the owner's pick, ported rather than added as a dependency (it pulls `@tldraw/vec`
   and a class with a timer); the overlay keeps `left`/`top` at the true place and animates a `transform` offset, so a
   frame never relayouts; reduced motion draws every move at once; one frame loop per caret, cancelled on blur or leave.
   Open: whether a jump to another line should teleport instead of curving (asked in round 2).

## Dropped

1. A boot-module list that also preloaded the timeline, onboarding, review card, run control, holds, mention composer
   and theme picker: +240 kB before the composer, slower on both phone profiles.
