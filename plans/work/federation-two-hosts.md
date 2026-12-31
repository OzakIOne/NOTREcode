---
work: plan
id: fdtwhs2k
workstream: rcjhw814
short: Federation
audience: internal
---

# Federation between two real installations

The owner asked (2026-12-30, asks 8pk78vfv, rnajy0bs): "a friend got another instance running another server … so is that
not the perfect time to try the federation plugin? & what will i be able to do with the federation stuff?"

## What the two-host proof showed (2026-12-30)

Two scratch installations from main `da800ea6e748`, each on its own fleet host with its own scratch home, a random
port and the scripted model (no account, no token). Host A (Mac) owns and hosts. Host B (a Linux VM behind its
machine's NAT) is the guest. B reaches A over the LAN; A cannot dial B. Recorded CLI output and pictures are in
`.tmp/federation/2026-12-30/` (ignored; host addresses replaced by `<host>`).

| Flow                                                         | Result across two hosts                                                       |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| `notre federation id`, `identities.ensure` on B              | ✓                                                                             |
| `notre share <thread> --with <B person did>` → `notre accept` | ✓ invitation crosses by copy-paste; `notre threads remote list` shows it       |
| B reads, posts into A's thread                               | ✓ A stays the only writer; B's web lists it with a `remote` chip and shows it |
| B follows it live (`notre threads tail`) while A posts       | ✓                                                                             |
| A shares its agent, B `peers discover --accept`, remote run  | ✓ run on A, reply back to B                                                   |
| `notre shares revoke --yes` on A, B's next call              | ✓ refused, naming the owner's revocation; a new share works again             |
| `notre shares audit` on A                                    | ✓ grant, every allowed and denied call with B's key, the revoke               |
| Owner dials the guest (VT1 loop on B's thread, worker share, move) | not run: B is behind NAT; needs a reachable guest or the relay          |

Fixed on the way: posting into a shared thread printed a side-chat warning (`rlqvkzkz`, handover run `8826f480c9137cfd`).

## Left

- [ ] `notre threads tail` on a remote thread polls `messages.list` about once a second instead of `messages.watch`: the host's `notre shares audit` gets one `allowed messages.list` row per second per follower. Follow over `messages.watch` (the audit then has one row per watch) ^sxtn24fm
- [ ] On the guest, `notre threads remote list` keeps showing a share the owner revoked as live, and there is no way for the guest to forget an accepted share (`capabilities.revoke` is owner-only). Mark it revoked after the first refusal and add a guest-side remove ^427xs47y
- [ ] A local `notre` command run while `notre serve` holds the same home printed `warning: self-improve: could not record a friction event` with a whole SqlError stack (seen on `notre peers discover --accept`). Normal output carries no logs: retry or drop quietly, keep it in the trace ^tevcytyn
- [ ] `notre peers discover --accept` leaves a `denied participants.announce … needs a thread resource, got agent` row in the owner's audit for every shared agent: announce only to thread resources, so the owner's audit shows no false denial ^rbhws1sg
- [ ] The thread page of a shared thread on the guest: the Context panel's "Where" names the guest's own machine and project for a thread the owner hosts, and every person's message is drawn on the right as one's own. Show the host and draw other people's messages as others' ^4dcgxzq0
- [ ] Prove the other direction on two hosts where the owner can dial the guest: the shared agent's loop on the guest's thread (VT1), a shared worker, a hosting move, and the relay (`relays://`) for a guest behind NAT. Needs two hosts that reach each other both ways, or the relay ^bw7a6gfm
- [ ] The guided trial of two people (`docs/guide/federation-trial.md`), on installations of their own. Asked for in ask 3wxba764; waits on both people's steps and on the direction (k3wq9pd2) ^csdxf6ed
- [ ] Which way a trial runs when only one of two servers can dial the other: the reachable one hosts and the other is the guest, or the second one is opened as well. The person whose server it is chooses, and the guide says how to tell which case it is ^k3wq9pd2
- [ ] On an installation where federation was turned on while `notre serve` runs (`config set federation.enabled true --remote`), the local CLI has no `notre shares` and no `notre peers` command group ("unknown command"), while `notre plugins list` says enabled and `notre ops run shares.list --remote` answers. Commands of a plugin turned on live should appear, or say which step makes them appear ^h7xvm2ne
- [ ] Browser use refuses the person's Chrome when Browse is a newer version than the one it was tried with ("Browse 0.5.4 is installed, and this plugin was tried with 0.5.2"), and its hint `npm install -g @opencode/browse@0.5.2` fails where npm's global prefix is read-only while Browse lives under another prefix. Accept 0.5.4 or name the range it accepts, and make the hint install into the prefix Browse is in ^w9t4zq2m
