---
work: plan
id: drp9f1nh
workstream: rcjhw814
short: Drop
audience: internal
---

# Drop: finish it (own machines, on by default, every surface)

Owner, 2026-12-30 (ask 26cmyj13): "ok then lets 100% finish it cause that plugin as envisioned is supposed to be awesome
& to make all that super easy". The trigger: they wanted to send a short text from one of their machines to another and
Drop could not do it. It was off by default, it offered no "my other machine" target (a peer needs a share first), and it had never run
between two machines.

Research: [research/drop-own-machines-2026-12-30.md](../../research/drop-own-machines-2026-12-30.md) (Taildrop's
own-devices model, KDE Connect's text and links, LocalSend's send sheet).

## What "as envisioned" means

Send a text, a link or a file to one of my own machines, a phone I paired, or a person in a thread, in a few presses, on
every surface:

1. CLI: `notre drop my-desktop "ABCD-EFGH"` sends; `notre drop my-desktop ./notes.txt` sends a file; on my-desktop `notre drop
   list` / `open` shows it, and the desktop notification names it.
2. Web: the Drops panel has a text box beside Send file; its targets list my machines first; a text row has Copy, a link
   row has Open.
3. Phone: the same panel at 390 px, from the phone's browser on any of my servers.
4. Agent and MCP: `drop.send { target: { kind: 'server', server: 'my-desktop' }, payload }`, the same operation.

## Decisions

| #   | Decision                                                                                                                                                                                                                                                                       | Status    |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- |
| F1  | A paired server is a drop target (`{ kind: 'server', server }`), with no share step: it is the owner's fleet (Taildrop's own-devices rule). Only a caller rooted at the owner may send there, as `web.serverInvoke` already guards.                                         | DECIDED   |
| F2  | Delivery rides `web.serverInvoke` with `drop.send` added to its write allowlist; the far side receives a `{ kind: 'self' }` target: the owner's own inbox there. No new transport, no new token.                                                                              | DECIDED   |
| F3  | The sender keeps a metadata-only row (`server:<name>` recipient), like a channel send: the payload lives on the receiving machine only.                                                                                                                                        | DECIDED   |
| F4  | Drop is on by default: it creates its tables on the first call, runs no timer and imports nothing at boot. `members` becomes a soft need: a participant target fails closed without it, as it already does.                                                                     | DECIDED   |
| F5  | A secret to another machine waits for that machine's `secret:DROP_KEY` (installation key generation); until then a secret to a `server` target is refused with the next step.                                                                                                  | DECIDED   |
| F6  | Nothing auto-saves to disk: a received file stays in the inbox until opened or saved (departure from Taildrop's Downloads, so nothing lands on disk unasked).                                                                                                                 | DECIDED   |

## Slices

- [x] Own machines as targets: `server` and `self` target kinds, `drop.targets` lists paired servers with their link state, `drop.send` delivers through `web.serverInvoke`, paired-servers allows `drop.send`; tests in `plugins/drop/test/server-target.test.ts` (asked by the owner, ask 26cmyj13) ^dr0wn3ms
- [ ] On by default: `enabledByDefault: true`, `members` no longer required, the builtin order lists updated; tests prove a boot with drop on creates no table (ask 26cmyj13) ^drdef4ny
- [x] CLI: `notre drop send <machine> --text <words>` and `notre drop send <machine> <file>` built, hints say `send`, README section; `--copy` and its recorded output moved to the clipboard line below (ask 26cmyj13) ^drc7pbd2
- [ ] CLI clipboard: `notre drop open <id> --copy` needs a clipboard service on the host (none exists; the web has copyText): an adapter listed in `tooling/tree-rules/node-adapters.ts` or an existing host service; recorded CLI output in `plugins/drop/artifacts/` (ask 26cmyj13) ^drcp2kbd
- [ ] Web: the Drops panel sends a typed text, lists my machines first, Copy on a text row and Open on a link row; desktop and phone pictures, before and after (ask 26cmyj13) ^drweb5tx
- [x] Two-machine proof: two scratch installations on ephemeral ports, paired with `servers.add`, a text and a file sent from one arrive in the other's inbox; a system test run on a fleet host, never the owner's live home (ask 26cmyj13) ^drtw0mch
- [ ] Phone proof (D8): a paired phone browser sends to a machine and receives from one; 390 px pictures (ask 26cmyj13) ^drph0ne8
- [ ] README with honest status, `features.json` proofs, catalog page and VISION line updated (ask 26cmyj13) ^drrdme9s
- [ ] A secret to another machine: generate `secret:DROP_KEY` on first use, register the installation key, seal to it across the link; waits on dr0wn3ms (ask 26cmyj13) ^drsk3y7v
- [ ] The `drop.outbox.drain` reason in `plugins/drop/src/builtin.ts` says the outbox retries on its own schedule, and nothing in `src` schedules it: make the text true (a schedule, or say it drains when called); found while drdef4ny was built (ask 26cmyj13) ^drqt5hxv
- [ ] Phone share target: sharing a text, a photo or a file from another app on the phone straight into Drop (a web app share target, D6), so the phone needs no open panel first; waits on drweb5tx (owner: "text, images, files right? easily from the ui?", ask 26cmyj13) ^drsh4r3t

## Progress

| Slice    | State   | Change | Run | Notes |
| -------- | ------- | ------ | --- | ----- |
| dr0wn3ms | landed (c6111f82 on main) | pkwvtvqx | preflight 1b8768b829b69c6c | |
| drdef4ny | built, held for the owner's review of the pictures; drtw0mch is green | msrrvnoz | 2fa244e47afb8625 | held until drtw0mch (orchestrator, 2026-12-30) |
| drc7pbd2 | built, checks green | qwlkuupx | unit bf41054806d89ee3, system 369dcab335341a9c, preflight 483eadfc254a2180 (all green) | `--text`, honest hints, README section; `--copy` moved to drcp2kbd |
| drcp2kbd | queued  |        |     |       |
| drweb5tx | queued  |        |     |       |
| drtw0mch | green, handed over | uzvomxku | system ecc1c614f8cbfa60 | one fleet host, two scratch installations over real HTTP; found the `unknown` link read as offline and the missing bare `notre drop <machine>` |
| drph0ne8 | queued  |        |     |       |
| drrdme9s | queued  |        |     |       |
| drsk3y7v | queued  |        |     |       |

Resume here: dr0wn3ms landed; drtw0mch (uzvomxku) goes to the landing queue; drdef4ny (msrrvnoz) waits for the owner's review of its pictures; drc7pbd2 and drweb5tx next on Haiku in their own workspaces, once there is disk room for them.
