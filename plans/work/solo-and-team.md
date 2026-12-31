---
work: plan
id: xktfez5x
workstream: rcjhw814
short: Solo
audience: internal
---

# Solo and team: one product that excels alone and together, switched by profile

Owner, 2026-12-06: "does notrecode feel multiplayer-first AND solo-first? it must excel at both through different
config/profile/plugins." The blind three-seat review scored this 6 / 7 / 6: multiplayer depth is real (participants,
delegation chains, presence, co-typed composers, comments, teams, steer leases), but solo pays a multiplayer tax and the
switch between the two is config editing. Multiplayer features themselves: [multiplayer](multiplayer.md) and
[plans/04](../04-federation-multiplayer.md); this plan is the profile layer over them.

## 1. Review claims, verified (main `vsqqklou`, 2026-12-06)

| # | Claim (seat) | Verdict | Evidence |
| - | ------------ | ------- | -------- |
| 1 | Multiplayer plugins are on by default: members, invites, web-auth, drafts, collab, comments (Opus, Flash) | ✓ | `packages/runtime/src/members-builtin.ts:19`, `invites-builtin.ts:17`, `web-auth-builtin.ts:22`, `drafts-builtin.ts:18`, `collab-builtin.ts:63,76`, `plugins/comments/src/builtin.ts:13` |
| 2 | Members argue zero solo cost until `orgs.create`; nobody measured it (Flash) | ✓ | `members-builtin.ts:10-11` states it; no bench or test measures it |
| 3 | The web composer polls presence for a second person even alone (Sol) | ✓ | `plugins/drafts/src/ui/composer-presence.ts:36-48` `waitForCompany` loops on `readPresence` at the heartbeat cadence (min 500 ms) for as long as the composer is mounted; Yjs loads only once company arrives (:112) |
| 4 | Presets name plugins only; `daily` equals `essentials` (Opus) | ✓ | `plugins/plugin-manager/src/preset-document.ts:9,66-100`: `coding = [{ id: 'agent-loop' }]`, so both are `agent-loop` alone |
| 5 | The `team` preset switches on agent loop, threads, runs and inbox, nothing about sharing (Sol) | ✓ | `preset-document.ts:11,80-84` |
| 6 | `minimal` user profile says "defaults only" while multiplayer plugins are default-on (Flash) | ✓ | `packages/runtime/src/user-profiles.ts:76-80` |
| 7 | Profiles cannot own an enabled-plugin set (Flash) | ✗ partly | a profile's `config` can switch built-ins (`user-profiles.ts:22` writes `plugins.builtin.<id>.enabled`) and `packs` turn plugins on (`plugins/config/src/profile-contracts.ts:164-165`); what is missing is a declared "off" set and a per-profile installed set |
| 8 | No first-class solo/team switch or indicator (Flash) | ✓ | switching is `profiles.use` / config; no shell indicator |
| 9 | TUI drafts die with the process; federation thread routes omit draft sync (Sol) | ✓ | `apps/tui/src/app/draft-history.ts:3-8`; `plugins/federation/src/remote-thread-contracts.ts` (no draft route) — multiplayer.md scope, listed here for the team profile's gaps |
| 10 | Offline web shows a reconnect notice (Sol) | ✓ | `apps/web/public/sw.js:30-35`; solo offline web is [31-deferred](../31-deferred.md) material, not this plan |

## 2. Decisions

| #   | Decision | Status |
| --- | -------- | ------ |
| M1  | **`minimal` becomes the true solo default** (the owner kept the name, no `solo` id): one person, one installation, no auth chrome. Multiplayer plugins (members, invites, web-auth, collab, presence, drafts sync, comments, agent-mail, relay) are off in it; their surfaces show nothing (golden rule 1 already proves each can be off). **Sign-in follows the bind, not the profile**: a server reachable beyond loopback (LAN, tailnet, relay) requires sign-in in every profile, `minimal` included, and M1's slice ships a test that `minimal` on a non-loopback bind refuses an unauthenticated request (lead's second pass, 2026-12-06; ⚠ what happens today with web-auth off on such a bind is unverified). | `DECIDED` (owner, 2026-12-06, below) |
| M2  | **Lazy-on at the first share.** "Share", "Invite", "Pair a device" and "Join a team" stay visible in solo as page commands owned by a small always-on `sharing-entry` contribution (no multiplayer module loads); the first press previews which plugins switch on, then switches them through the existing generation reload (make-before-break) and continues the action. Nothing loads until then. | `PREFERRED` |
| M3  | **A `team` profile**: the multiplayer plugins on, web-auth required on non-loopback, presence and comments on, notification rules for mentions, and the round 38 permission defaults (sharer keeps full access, approvals per role). It replaces today's `team` preset, which only adds threads, runs and inbox. | `PREFERRED` |
| M4  | **Profiles own plugin sets.** A profile declares `plugins: { on: [...], off: [...] }` beside `packs`; the effective set is defaults → installation → profile → project, as settings are. `profiles.diff` shows the set (portability R4). | `PREFERRED` |
| M5  | **One switch with an indicator.** The rail foot shows the profile's name (`minimal`) or the team's name; pressing it opens a menu (switch profile, invite, the team switcher of VISION 6.27); `notre profiles use minimal\|team`, the palette and the TUI status bar show the same. Switching keeps thread ids, run pins and accounts. | `PREFERRED` |
| M6  | **Measured zero solo cost.** Solo must equal or beat today's numbers on every row of [the floor](../../tooling/composition/README.md#the-floor-a-change-is-held-to), and a solo boot loads no module of a multiplayer plugin (boot-closure test), opens no socket a multiplayer plugin owns and runs no presence poll. | `DECIDED` (owner: "measured") |
| M7  | **Presence poll only when shared.** The composer gate reads the thread's share state first and subscribes to presence events only for a thread shared with someone; solo never polls (Sol's #3). | `PREFERRED` |
| M8  | `daily` preset: deleted (pre-release rule: no duplicate of `essentials`). | `DECIDED` (owner, 2026-12-06) |
| M9  | Per-client profile selection (a phone on the team profile while the laptop stays on `minimal`) | `DEFERRED` ([31](../31-deferred.md)): needs a client-scoped config layer nobody has designed |
| M10 | Offline-first web for solo (service worker serving the app shell and the last threads) | `DEFERRED` ([31](../31-deferred.md)) |

## 3. Performance gates

1. Solo boot: cold start, `--help`, `threads list` RSS and the web entry/initial gzip must be ≤ today's full numbers
   ([the floor](../../tooling/composition/README.md#the-floor-a-change-is-held-to)) and are expected lower; the before/after goes in M1's change description.
2. Zero cost: `packages/runtime/test/minimal-boot-closure.test.ts` lists the evaluated modules of a solo boot and fails on any
   module under `plugins/{members,invites,web-auth,collab,presence,drafts,comments,agent-mail,relay}`.
3. The first share (M2) is measured: click → plugins live → share dialog open, floor recorded by M2's slice; the target is
   under the 500 ms generation budget in plans/03.

## 4. Slices (failing-first)

| Slice | What | Fails first | Depends | State |
| ----- | ---- | ----------- | ------- | ----- |
| M7 | Presence gate reads share state | `apps/web/test/composer-presence.test.ts`: an unshared thread makes 0 `presence.read` calls over a TestClock minute (today: one per heartbeat) | — | open |
| M4 | `plugins.on/off` in `UserProfileFile` | `packages/runtime/test/user-profiles.test.ts`: decode, merge order, an `off` beating a pack's `on` | — | open |
| M1 | `minimal` as the solo default (multiplayer plugins off) | the minimal boot-closure test (gate 2) | M4 | open |
| M2 | `sharing-entry` and lazy switch-on | `apps/web/test/first-share.system.test.ts` (cascade): `minimal` → press Share → preview names the plugins → apply → share dialog, one generation | M1 | open |
| M3 | `team` profile, `team` preset removed | `packages/runtime/test/user-profiles.test.ts`: team resolves the multiplayer set and web-auth on | M4 | open |
| M5 | Indicator and switch on web, TUI, CLI | a web scene (desktop and phone) and `apps/cli/test/profiles-use.test.ts` | M1, M3 | open |
| M8 | `daily` preset removed | `plugins/plugin-manager/test/presets.test.ts` | — | open (`daily` still in `preset-document.ts`) |

Resume here (checked on main `ruxnxxtu`, 2026-12-06): nothing built (`plugins/drafts/src/ui/composer-presence.ts:36` still polls,
`preset-document.ts:74` still has `daily`); M7, M4 and M8 are independent and can start now. Slice ids name the decision
they build (the council slices below were renumbered from M9–M12 to the decisions M11–M14 they carry).

## Owner decisions (2026-12-06)

Folded into §2 above:

- **M1** (`DECIDED`): Keep the name `minimal` (more explicit than `solo`): `minimal` becomes the true solo default described in M1 (multiplayer plugins off, switched on at the first share/invite/pair). No `solo` id.
- **M8** (`DECIDED`): Delete the `daily` preset (duplicate of `essentials`).

## 5. Blind council 2026-12-06 (per-question seats), verified

Q5 (solo and multiplayer): Sol 6.5 (solo 7.5, multiplayer 7, switching 5), Opus 6 (multiplayer 8, solo 5), Flash failed
(empty). New claims only, checked on main `wntxnksu`.

| # | Claim (seat) | Verdict | Evidence |
| - | ------------ | ------- | -------- |
| 11 | The `full` profile says members and drafts are left out because they open the installation, yet both are default-on, so `minimal` already boots them (Opus) | ✓ | `packages/runtime/src/user-profiles.ts:84-88` against `members-builtin.ts:19`, `drafts-builtin.ts:18`; owner M1 resolves it |
| 12 | A preset never carries a removal: going from team back to solo is impossible through presets (Opus) | ✓ | `plugins/plugin-manager/src/preset-document.ts:64` |
| 13 | The REPL stays in-process under a profile switch; the TUI attach path has no such check (Sol) | ✓ | `apps/cli/src/shared-server/thin-repl.ts:53-57` checks `NOTRECODE_PROFILE`; `thin-tui.ts` never reads it |
| 14 | Organisation threads default to `shared` (Sol) | ✓ | `plugins/members/src/plugin.ts:126` `defaultVisibility ?? 'shared'` |
| 15 | A second watcher seeds the shared draft with the first person's unsent text (Sol) | ✓ | `apps/web/src/web/views/shared-composer.ts:41-43` ("seed it with what was typed before the second person arrived") |
| 16 | The offline first answer is a test-only switch; a solo first run needs a real model (Sol) | ✓ | `packages/capability-builtins/src/builtins.ts:84-90` (`NOTRECODE_OFFLINE_MODEL`) |
| 17 | A one-shot CLI run dies with its process (Opus) | ✓ | VISION 6.10 ◐ |
| 18 | `profiles.use` on a shared host is an admin write to the installation default (Sol) | ⚠ | not traced |

| #   | Decision | Status |
| --- | -------- | ------ |
| M11 | **Presets can switch off.** A preset declares `enabled: false` rows, previewed and undoable like its `on` rows, so down is symmetric with up. | `PREFERRED` |
| M12 | **A profile switch never attaches to a daemon booted for another profile**, on every surface (TUI as the REPL). | `PREFERRED` (bug) |
| M13 | **Personal by default.** On a shared installation a new thread is private to its creator until shared; `team` may set `shared` as its default. | `PREFERRED` |
| M14 | **Unsent text is never published by someone else arriving.** The shared draft starts empty; the typist presses "Share draft" to publish what they had. | `OPEN` (review 2026-12-06): narrows [multiplayer](multiplayer.md) D8/D13 (`DECIDED`: the composer stays shared); the multiplayer lead decides there, not here |
| M15 | A one-shot CLI run hands off to a lazily started local daemon so it survives its command. | `CANDIDATE` (owner decision on the daemon as default, VISION CLI 20) |

| Slice | What | Fails first | Depends | State |
| ----- | ---- | ----------- | ------- | ----- |
| M12 | TUI profile check | `apps/cli/test/thin-tui.test.ts`: `NOTRECODE_PROFILE=team notre tui` stays in-process | — | open |
| M13 | Private default | `plugins/members/test/policy.test.ts`: a new thread on an organisation installation is visible to its creator only | M3 | open (`defaultVisibility` still `'shared'` in `plugins/members`) |
| M14 | Explicit draft publish | `apps/web/test/shared-composer.test.ts`: a second watcher sees an empty draft until "Share draft" | — | open |
| M11 | Presets with removals | `plugins/plugin-manager/test/presets.test.ts`: applying a preset with `enabled: false` turns the plugin off, undo restores | M8 | ◐ (`offline` preset uses `enabled: false`; preset undo still never disables a plugin) |

## Open work from the December 7 list

- [ ] **NOT STARTED** Solo and team M1–M15 (`minimal` the solo default, `team` profile, `plugins.on/off`, lazy-on at first share) — solo-and-team (owner decisions M1, M8 2026-12-06) ^s2f34779
- [ ] **PARTIAL** Approval card says whose turn wants what in plain words; agents named by their agent, never "Agent"; where an agent runs; drag or tuck the following tag — `pyxoknoz`, `lpmmuzzy` (r47-expose), `skytozyx` (`agent-web-ux-r48-council`), thread-dc5aec7d, thread-15dc6551 — Codex asks name their command and folder `5315d4fc06`, patch asks name file and lines `11ef738381`, Allow sticks `68a5fb637c`. `plugins/runs/test/run-control.effect.test.ts:423,734,741` checks that the card names builder even with a generic reason and shows the machine and folder for a remote thread. Dragging or tucking the following tag remains open. Source reviewed at `aa5a25fc`, tests not rerun. ^hf7ncxee
