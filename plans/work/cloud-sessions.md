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
| CS9 | Codex access is confirmed once per repository, environment and account. Reset it in Settings. Each confirmed start checks the live origin branch before sending. | DECIDED |
| CS4 | A send whose outcome is unknown keeps the session and message ids and offers one action, check first. Nothing sends it again by itself | DECIDED |
| CS5 | The account stays with the session. A signed-out or missing account stops the next message with a next step, never another account | DECIDED |
| CS6 | Claude Code refuses to create a cloud session from a script, so the person starts it; its interactive screen is not scripted | DECIDED |
| CS8 | Several processes share the record, so no start-up declares a session lost: its follower renews a lease, and a session whose lease ran out reads as unsure or not followed | DECIDED |
| CS10 | Where a thread runs: provider clouds are a group of the existing "Runs on" menu, never preselected or remembered. A row shows its reason and fix inline. Picking a row opens a sheet whose rows come from the preview (works on, not included, paid by, what changes, unknown, the exact message). Codex sheet: setup remembered per repository and account, the GitHub-access tick once, the plan computed without a Preview button, one "Send to OpenAI" button never bound to Enter, tied to the commit, message, account and environment shown, locked while a send is unsure. Claude Code sheet: "1. Copy message and open claude.ai/code", "2. Paste the session link". The chip changes only after a confirmed start or add. Moving a running thread and a prompt before the machine sleeps are deferred (plans/31). Megacook of 2026-12-31 (Opus 5.6 and Gemini seats), accepted by the orchestrator | DECIDED |
| CS7 | A provider's computer used only as a machine for other software: neither provider's pages say whether it is allowed. Nothing is built on it | OPEN |

What each CLI offers was read on 27 December 2026 from the providers' pages, `--help` of codex-cli 0.179.0 and Claude Code 2.1.354, and the
Codex source at 0.180.0. No cloud session was tried.

- [x] `cloud.preview`: what a start would do and what would leave the machine; `plugins/cloud-sessions/test` (ask 32cd89s6) ^c10vprv1
- [x] The record of a cloud session and the reader of Codex's event lines, on lines written from the public source: restart, a send that may have arrived, lost connection, waiting for approval, usage unknown; `plugins/cloud-sessions/test/cloud-record.test.ts` (ask 32cd89s6) ^c10vrec2
- [x] Codex: start, follow, send again, stop ("stop asked" until Codex confirms), labelled "not tried against the real service". Fleet system tests 783fac6044b011f0 and unit tests 0300471cecb35c8a (ask 32cd89s6) ^c10vcdx3
- [x] Claude Code: add a session the person started by its link or id, send to it ("queued", never "done"), link to it and offer teleport. Tested with a fake `claude` only: `plugins/cloud-sessions/test/claude-cloud.test.ts` (unit, 13 passed) and `plugins/cloud-sessions/test/claude-cloud.system.test.ts` (system, with the Codex file: `Green: 2 files, 23 tests, 0 red (67d9f4611916c0e9)`); preflight `06cfabf583e6db79` green. The 60 s timeout path is not tested yet (ask 32cd89s6) ^c10vcde4
- [x] Test the 60 s timeout of a Claude Code send (`runClaude` kills the process and records `lost`): drive it with a test clock or a fake that never answers, not a real wait. Proof: test "a Claude Code send that never answers … is ended after its minute, and its session is recorded unsure" in `plugins/cloud-sessions/test/claude-cloud.test.ts` (red with the timeout removed: timed out at 10 s; green: 14 of 14 in that file); handover run `905a04bcecaddbc9` green (ask 32cd89s6) ^k7n2tq4x
- [x] Choose where a thread runs: this machine, a fleet machine or a provider's cloud. Needs the megacook skill and a visual review; last (ask 32cd89s6) ^c10vwhr5
- [ ] Try both on a new disposable repository, which also settles openai/codex#68605. Waits for the lead to confirm the repository and the owner to grant GitHub access and publish the Codex environment. Claude launch waits for separate permission and proof that a missing remote or app cannot trigger an upload (ask 32cd89s6) ^c10vtry6
- [x] A Runs on cloud row shows its fix as well as its reason (CS10: "reason and fix inline"): the fix is its own menu row with a Copy command button, and a refused copy shows the command on the row. Proof: revision `6f4a809d8580`, handover run `ddb68e59dbf839f8`, `where-runs.system` run `327b4d998103a0f0` (3 of 3), units `25d65de0fabc4a77` and `2084f6537eb5b2e3`; found by the landing lead (ask 32cd89s6) ^c10vfx7k
- [ ] The fix row in Runs on opens Accounts directly instead of copying a command. Needs a seam so the start bar can open another panel; starts once the fix-row line lands, waits:c10vfx7k (orchestrator, reply to the fix-row pictures; ask 32cd89s6) ^c10vacc8
- [ ] Accounts panel: the note shown when a CLI doesn't answer its model list names raw setting keys (cli.codex.models, cli.codex.extraModels) and says "id(s)". Say it in plain words and add a button that opens that setting (AGENTS golden rule 11, ux-wording skill). Found in the c10vacc8 pictures (orchestrator, reply to the Runs on Accounts pictures) ^c10vmdnt
- [ ] Accounts panel on phone (390 px): the models table is cut off on the right, so the Context window and Show columns are off screen. Fit it or let it scroll with a visible cue. Found in the c10vacc8 pictures (orchestrator, same reply) ^c10vphtb
