---
work: plan
id: pg4te9ws
workstream: rcjhw814
short: PersonGate
audience: internal
---

# One person gate: full access may do what a person may, and tells the owner

Owner, 2027-01-01 (asks 788jpyyx, hadywn56): "full access can notify me but should still be able to do everything i can;
thats the whole point. apply this here & everywhere else imo". Audit of every place that refused it:
`.tmp/full-access/2027-01-01/audit.md` (thread ae2be877).

## Decision

`PREFERRED` (orchestrator, 2027-01-01; the owner may veto). An operation a person alone may call (`personOnly`) also runs
for **the owner's own full-access agent**, and the owner gets one notice that says what ran and how to undo it. It is one
predicate, `PersonGate`, in `packages/runtime-contracts/src/person-only.ts`, and one mark on the operation:

```ts
personOnly?: { readonly step: string; readonly undo: string; readonly stays?: 'another-person' | 'leaves-machine' | 'money' }
```

- `step`: what a refused caller asks the person to do. This was the whole string before.
- `undo`: how the owner reverses it, in their words. The notice quotes it.
- `stays`: full access does not open it. Three reasons only, held until the owner answers (§3 of the audit):
  - answering for another person
  - a secret or credential leaving the machine
  - spending beyond a plan

`PersonGate.decides` answers `'person' | 'full-access' | 'refused'`:

- `person`: `Participants.actsAsPerson` (a person acting for nobody else). A guest counts, as under the guard it replaces:
  an operation a guest may not call says so in its own guard.
- `full-access`: an agent of this installation (not from outside) whose thread's approval mode is `full-access`, in a
  turn the owner or the thread's creator started, where only they wrote what the turn reads. This is the check
  `mcp-server-asks` already made (`ownerFullAccess`); it moves here, and `mcp-server-asks` calls it. The approvals plugin
  answers it as `approvals.fullAccessAgent`, so this package names no plugin operation.
- Everyone else is `refused`: a guest, a peer, another member's turn, a service or a plan.

`PersonGate.require({ operation, step, undo, stays? })` is for a check on one field (`force`, `deleteData`,
`approveSecret`, spending switches). It gives the same answer but sends no notice: the notice comes from the mark's observer,
once per step, for the outermost marked call (a cockpit write and the forge seam it calls are one step).

The notice is kind `person-gate.acted`, declared beside the gate, registered by the tools-core catalog entry, which owns
the approval mode. It goes to the `Owner` audience through `NotificationKinds.publish` after a success, and never waits.

## Slices

| Slice | What | Who | State |
|---|---|---|---|
| 1 | `PersonGate`, the mark as an object, the notice, mcp-server-asks on it, every `personOnly` mark migrated | planner + executor A | done |
| 2 | The hand-written checks of audit §1b and §1c (force-stop among them, once the orchestrator decides how) move to the mark or `PersonGate.require`, and their own checks are deleted | executors A and B, disjoint plugins | waits on slice 1 |
| 3 | A tree rule refuses a new hand-written `callerIsPerson`/`actsAsPerson` guard outside person-only.ts; AGENTS golden rule 12, baseline rule 15 and D48 reworded | planner | waits on slice 2 |
| 4 | D198 (`plugins.edit.apply` on a built-in) onto `PersonGate` | planner, after thread 737dd355 lands its reversal | waits |

- [x] Slice 1: PersonGate, object mark, notice, all marks migrated ^pgatek7a (asks 788jpyyx, hadywn56)
- [ ] Slice 2: hand-written person checks onto PersonGate, their own checks deleted ^pgchecks waits:pgatek7a (asks 788jpyyx, hadywn56)
- [ ] Slice 3: tree rule against new hand-written person guards; AGENTS rules 12 and 15 and D48 reworded ^pgtreer3 waits:pgchecks (asks 788jpyyx, hadywn56)
- [ ] Slice 4: move D198's built-in plugin edit onto PersonGate once thread 737dd355 lands its reversal ^pgwrtd48 (asks 788jpyyx)
- [ ] `stays` on the three §3 groups holds until the owner answers the orchestrator's question; drop the ones the owner opens ^pgstays9 (asks 788jpyyx)

**Resume here:** slice 1 is done (one notice per step, true undo words on PR Cockpit's action and review writes, the approvals plugin's refusals tested, the notice kind in the rules screens). Next, slice 2. The full-access question is `approvals.fullAccessAgent`, answered by tools-core: without it every agent is refused. Force-stop moves in slice 2 only as the orchestrator decides (keep its own check, or move it and accept the stricter rule). `mcp` sign-in's own `person-only` guard (plugins/mcp/src/plugin.ts) is slice 2 too.

## Undo words

Each mark carries its own `undo` in its contract (`rg -n "personOnly: \{" plugins packages`): the commands there were checked against each plugin's exposures, and a step with no command says what to do in words. Marked `stays`: web.approveAccess, sharedWork.invite, chatBridge.approveGuest and chatBridge.denyGuest (another person), codexResets.automatic (money).
