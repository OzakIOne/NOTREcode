---
work: plan
id: c10vdsn1
workstream: rcjhw814
short: Cloud
audience: user
---

# Codex cloud and Claude Code cloud sessions

Owner's ask 32cd89s6 (27 December 2026): NOTREcode starts, follows and brings back Codex cloud and Claude Code cloud sessions
through each person's own official CLI, behind an experimental switch that is off by default (`cloud-sessions`).

| #   | Decision | Status |
| --- | -------- | ------ |
| CS1 | Official CLIs and the person's own sign-in only: no token is read, no undocumented address is called | MUST |
| CS2 | `cloud.preview` comes before any start: it names what would leave the machine, reads only this machine, and reports what it cannot read as unknown | DECIDED |
| CS3 | A start asks the person each time it would send code or a message to a provider. An agent may propose it, never confirm it | DECIDED |
| CS4 | A send whose outcome is unknown keeps the session and message ids and offers one action, check first. Nothing sends it again by itself | DECIDED |
| CS5 | The account stays with the session. A signed-out or missing account stops the next message with a next step, never another account | DECIDED |
| CS6 | Claude Code refuses to create a cloud session from a script, so the person starts it; its interactive screen is not scripted | DECIDED |
| CS8 | Several processes share the record, so no start-up declares a session lost: its follower renews a lease, and a session whose lease ran out reads as unsure or not followed | DECIDED |
| CS7 | A provider's computer used only as a machine for other software: neither provider's pages say whether it is allowed. Nothing is built on it | OPEN |

What each CLI offers was read on 27 December 2026 from the providers' pages, `--help` of codex-cli 0.179.0 and Claude Code 2.1.354, and the
Codex source at 0.180.0. No cloud session was tried.

- [x] `cloud.preview`: what a start would do and what would leave the machine; `plugins/cloud-sessions/test` (ask 32cd89s6) ^c10vprv1
- [x] The record of a cloud session and the reader of Codex's event lines, on lines written from the public source: restart, a send that may have arrived, lost connection, waiting for approval, usage unknown; `plugins/cloud-sessions/test/cloud-record.test.ts` (ask 32cd89s6) ^c10vrec2
- [ ] Codex: start, follow, send again, stop ("stop asked" until Codex confirms), labelled "not tried against the real service". Starts after the record (ask 32cd89s6) ^c10vcdx3
- [ ] Claude Code: add a session the person started by its link or id, send to it ("queued", never "done"), link to it and offer teleport. Starts after Codex (ask 32cd89s6) ^c10vcde4
- [ ] Choose where a thread runs: this machine, a fleet machine or a provider's cloud. Needs the megacook skill and a visual review; last (ask 32cd89s6) ^c10vwhr5
- [ ] Try both on a new disposable repository, which also settles openai/codex#68605. Waits for the owner's yes to that repository, its GitHub access and one Codex environment (ask 32cd89s6) ^c10vtry6
