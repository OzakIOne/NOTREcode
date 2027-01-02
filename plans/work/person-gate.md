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
- `stays`: full access does not open it. Three reasons only, the owner's decision of 2027-01-01 (§3 of the audit): all
  three stay with a person, also in full access.
  - answering for another person, chat guests included
  - a secret or credential leaving the machine
  - spending beyond the plan

`PersonGate.decides` answers `'person' | 'full-access' | 'refused'`:

- `person`: `Participants.actsAsPerson` (a person acting for nobody else). A guest counts, as under the guard it replaces:
  an operation a guest may not call says so in its own guard.
- `full-access`: an agent of this installation (not from outside) whose thread's approval mode is `full-access`, in a
  turn the owner or the thread's creator started, where only they wrote what the turn reads. This is the check
  `mcp-server-asks` already made (`ownerFullAccess`); it moves here, and `mcp-server-asks` calls it. The approvals plugin
  answers it as `approvals.fullAccessAgent`, so this package names no plugin operation.
- Everyone else is `refused`: a guest, a peer, another member's turn, a service or a plan. A helper delegated from the
  owner's own full-access turn is refused until ^pgdchn42 follows the delegation chain to its root turn.

`PersonGate.allows`, `PersonGate.refusal` and `PersonGate.require({ operation, step, undo, stays? })` are for a check on
one field (`force`, `deleteData`, `approveSecret`, spending switches). They give the same answer; the site calls
`PersonGate.tell(step)` once the step took effect (after the save, never inside a guard that may only be judged). A mark's
own notice comes from its observer, once per step, for the outermost marked call (a cockpit write and the forge seam it
calls are one step), and only for a change: a read, a preview (the mark's `optIn` field, such as `confirm` or `apply`,
not `true`) and a `dryRun` tell nobody. Either way only the owner's agent in full access tells: a person's call does not,
nor an agent's call a person approved when asked.

The notice is kind `person-gate.acted`, declared beside the gate, registered by the tools-core catalog entry, which owns
the approval mode. It goes to the `Owner` audience through `NotificationKinds.publish` after a success, and never waits.

## Slices

| Slice | What | Who | State |
|---|---|---|---|
| 1 | `PersonGate`, the mark as an object, the notice, mcp-server-asks on it, every `personOnly` mark migrated | planner + executor A | done |
| 1b | Hardening apart from the gate | planner | waits on an owner decision |
| 2 | The hand-written checks of audit §1b and §1c move to the mark or `PersonGate.require`, and their own checks are deleted. Force-stop keeps its own check, reworded to name `PersonGate` (orchestrator, 2027-01-01) | executors A and B, disjoint plugins | done |
| 3 | A tree rule refuses a new hand-written `callerIsPerson`/`actsAsPerson` guard outside person-only.ts; AGENTS golden rule 12, baseline rule 15 and D48 reworded, naming the three exceptions that stay with a person; plan step approval and language-server trust open with a notice (orchestrator, 2027-01-01, mail d8f56216) | planner | in handover |
| 4 | D198 (`plugins.edit.apply` on a built-in) onto `PersonGate` | planner, after thread 737dd355 lands its reversal | waits |

- [x] Slice 1: PersonGate, object mark, notice, all marks migrated ^pgatek7a (asks 788jpyyx, hadywn56)
- [x] Hardening apart from the gate ^pgtkn7xs (orchestrator mails 195ec493, a68d1cf0) — decided 2027-01-02, a known limit: owner, "Leave it, write it down." Nothing is built (plans/31-deferred.md, Person gate)
- [x] Slice 2: hand-written person checks onto PersonGate, their own checks deleted; force-stop keeps its own check, reworded to name PersonGate ^pgchecks (asks 788jpyyx, hadywn56) — landed in queue 5029 (c51a36d10787, 2f5fefb4aaeb)
- [x] A helper started by delegation from the owner's own full-access turn counts as the owner's agent, with the same pass and notice: follow the delegation chain to its root turn; a root turn from a mail, a trigger, another member or a guest stays refused ^pgdchn42 (orchestrator mail e0ae060d) — slice 5: `agent.turn.vouches`, answered by delegation (at most 8 hops); each brief is judged by the run that posted it, as it stood then; an unknown run is refused (review db11cb7e; delegation/test/vouch.test.ts)
- [x] Slice 3: tree rule against new hand-written person guards; AGENTS rules 12 and 15 and D48 reworded, naming the three exceptions (another person, a secret leaving the machine, spending beyond the plan) ^pgtreer3 (asks 788jpyyx, hadywn56) — `person-guards` (tooling/tree-rules/person-guard-verdict.ts, test/person-guards.test.ts); D48's `threads.approvals.set` opens with a notice (members/test/agent-approvals.test.ts)
- [ ] Slice 4: move D198's built-in plugin edit onto PersonGate once thread 737dd355 lands its reversal ^pgwrtd48 (asks 788jpyyx)
- [x] `stays` on the three §3 groups: the owner kept all three with a person (2027-01-01, orchestrator mail 2c3ece8c); the marks stay as landed in slice 1 ^pgstays9 (asks 788jpyyx)
- [x] Later slice: agent-browser: an agent waits while a person holds the browser; decide whether the owner's agent in full access may take it over, then move the check onto PersonGate ^dva5wdx2 (orchestrator mail 5f14b59d) — slice 5: moved onto PersonGate with `stays: 'leaves-machine'`, so the held browser stays a person's also in full access: a person may be typing a password there, and what an agent reads of the page goes to its model; who passes is unchanged (agent-browser/test/live-view.system.test.ts)
- [ ] Later slice: self-improve session-pattern ledger: it already lets an agent acting for a person in; move its check onto PersonGate with no change of who passes ^gs5sr9nm waits:pgchecks (orchestrator mail 5f14b59d)
- [ ] Later slice: prompt-stash prompts.history: decide whether the owner's agent in full access reads the person's prompt history, then move it onto PersonGate ^dqgfr6az waits:pgchecks (orchestrator mail 5f14b59d)
- [ ] Later slice: agent-loop steering: naming or stopping background commands outside the agent's own thread; decide for the owner's agent in full access, then move it onto PersonGate ^4qrg6kmc waits:pgchecks (orchestrator mail 5f14b59d)
- [ ] Later slice: delegation time limit: only a person or a coordinator above sets a helper's limit; decide whether the owner's agent in full access counts, with the delegated-helper rule ^3jngwv6y waits:pgchecks waits:pgdchn42 (orchestrator mail 5f14b59d)
- [ ] Later slice: ai-accounts model catalogue read (account-models.ts): a read behind a person check; decide whether it needs one at all, then move it onto PersonGate or drop it ^w3s9hbh9 waits:pgchecks (orchestrator mail 5f14b59d)
- [ ] Later slice: device-cockpit page calls (person-guard.ts): decide which page calls the owner's agent in full access may make, then move them onto PersonGate ^f08tbxgf waits:pgchecks (orchestrator mail 5f14b59d)
- [ ] Later slice: paired-servers thread routes: person decisions in a thread on a paired server; decide for the owner's agent in full access across servers, then move them onto PersonGate ^fe3vna23 waits:pgchecks (orchestrator mail 5f14b59d)
- [ ] Later slice: tui-mcp terminal pairing: pairing grants a terminal access; decide whether it stays a person's, then move it onto PersonGate ^rvrydtqa waits:pgchecks (orchestrator mail 5f14b59d)
- [x] Slice 3: workspace language-server trust (vcs-source.ts, vcsSource.trust) opens to the owner's agent in full access, with a notice that names the commit and says its build scripts will run (orchestrator's decision, mail d8f56216; the owner may veto) ^vs7trq3k — workspace/test/vcs-source.system.test.ts
- [x] Slice 3: plans step approval (rules.ts mayApprove) opens to the owner's agent in full access, with a notice; the agent that did the step still never approves it (orchestrator's decision, mail d8f56216; the owner may veto) ^pn4gapv2 — `plans.approve` and `plans.reject` carry the mark; an agent in the plan's own thread, where its rounds run, is refused (plans/test/plans.test.ts)
- [x] Later slice: members.joinDecide, web.memberDecide and web.memberSignIn (#208) check their caller by hand; mark them `personOnly` with `stays: 'another-person'` ^mj8dcs4w (orchestrator mail fd709c2a) — slice 5: the two decisions carry the mark; memberSignIn stays unmarked, since members.invite (open to agents) mints its link through it (cli/test/person-only.test.ts, members.test.ts, member-join.test.ts)
- [x] Later slice: evals.ask, skillbench.run and skillbench.draft stay a person's also in full access (`stays: 'money'`) ^pgevsb4k (landing lead's review b3e33178) — slice 5 (orchestrator mail 7ae4511d): a call on subscription accounts alone opens with a notice, one that can reach a model billed per use (no account, opencode, API) stays money; a started call tells, also when it fails (review e65eb723; evals/test/accounts.test.ts)
- [x] Later slice: descriptions of marked operations that still say only a person may (budgets, compositions, external-hooks, chat-bridge and others) name the owner's agent in full access and the notice, or the mark's `stays` reason; onboarding.run and memory.import are done ^pgdesc7w (landing lead's review b3e33178) — slice 5, with the regenerated docs/reference
- [x] Person-marked settings (person-settings.ts) onto PersonGate: the owner's agent in full access changes them and the owner is told, unless the setting stays a person's (`personStays`: budgets money, members.enabled another person, browser-use reach, browser-cdp, cloud-sessions.verifiedAccess and server.tokens off the machine); live case browser-use.command refused tonight ^pgsetgt6 (asks 788jpyyx, hadywn56; orchestrator mail 6e3b04b3) — slice 5, packages/runtime/test/person-settings-full-access.test.ts
- Reviews stay a person's also in full access (AGENTS rule 16, orchestrator mail 5f14b59d): `Humans.only` keeps its own check.

**Resume here:** slices 1 and 2 landed (66a2f682a4f; queue 5029). Slice 3 (^pgtreer3, ^vs7trq3k, ^pn4gapv2) landed (d49eb711cd4d, queue 5047). Slice 5 (^pgdchn42, ^mj8dcs4w, ^pgdesc7w, ^dva5wdx2, ^pgevsb4k) goes to the landing lead. Next: the open lines above, each after its decision. ^pgtkn7xs is a known limit (owner, 2027-01-02). The full-access question is `approvals.fullAccessAgent`, answered by tools-core: without it every agent is refused.

## Undo words

Each mark carries its own `undo` in its contract (`rg -n "personOnly: \{" plugins packages`): the commands there were checked against each plugin's exposures, and a step with no command says what to do in words. Marked `stays`: web.approveAccess, sharedWork.invite, chatBridge.approveGuest and chatBridge.denyGuest (another person), codexResets.automatic (money).
