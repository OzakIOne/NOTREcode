import { Effect } from 'effect'
import { personGuards } from './rules/person-guards.ts'
import type { TreeVerdict } from './verdict.ts'

/**
 * The files that still check by hand whether a person calls, and how often, frozen on 2027-01-02. Some guard who may
 * act (the later lines of plans/work/person-gate.md move them onto `PersonGate`), others only ask who calls to choose
 * an order or a wording. A count goes down, never up: force-stop and `Humans.only` keep their own check on purpose.
 */
const frozen: ReadonlyMap<string, number> = new Map([
  ['packages/runtime-contracts/src/force-stop.ts', 1],
  ['packages/runtime-contracts/src/mcp-server-asks.ts', 2],
  ['packages/runtime-contracts/src/settings-rehearsal.ts', 1],
  ['packages/runtime/src/approved-changes.ts', 1],
  ['packages/runtime/src/person-settings.ts', 2],
  ['packages/runtime/src/restart-asks.ts', 1],
  ['packages/storage/src/plugin-kv.ts', 1],
  ['plugins/agent-browser/src/plugin.ts', 3],
  // It refuses nobody: it only decides whether a mode change is remembered for the folder, and an agent's never is (#247).
  ['plugins/agent-loop/src/contributions/settings.ts', 1],
  ['plugins/agent-loop/src/contributions/steering.ts', 1],
  ['plugins/agent-loop/src/contributions/thread-route.ts', 1],
  ['plugins/agent-loop/src/contributions/turns.ts', 2],
  ['plugins/agent-loop/src/questions.ts', 3],
  ['plugins/agent-mail/src/plugin.ts', 2],
  ['plugins/agent-runtimes/src/plugin.ts', 1],
  ['plugins/ai-accounts/src/account-models.ts', 1],
  ['plugins/ai-accounts/src/plugin.ts', 1],
  ['plugins/ai-accounts/src/provision.ts', 1],
  ['plugins/backlog/src/executor-dispatch.ts', 1],
  ['plugins/browser-use/src/plugin.ts', 1],
  ['plugins/chat-bridge/src/guests.ts', 1],
  ['plugins/config/src/service.ts', 1],
  ['plugins/delegation/src/plugin.ts', 1],
  ['plugins/device-cockpit/src/server/person-guard.ts', 2],
  ['plugins/drop/src/plugin.ts', 1],
  ['plugins/fleet/src/host-connect.ts', 1],
  ['plugins/goals/src/plugin.ts', 6],
  ['plugins/members/src/plugin.ts', 1],
  ['plugins/models/src/picker-settings.ts', 1],
  ['plugins/paired-servers/src/plugin.ts', 1],
  ['plugins/paired-servers/src/server-links.ts', 1],
  ['plugins/paired-servers/src/server-thread-routes.ts', 1],
  ['plugins/plans/src/run-kind.ts', 2],
  ['plugins/plugin-manager/src/conformance.ts', 1],
  ['plugins/plugin-manager/src/manager.ts', 5],
  ['plugins/plugin-manager/src/onboarding.ts', 1],
  ['plugins/project-checks/src/plugin.ts', 1],
  ['plugins/prompt-stash/src/plugin.ts', 1],
  ['plugins/runs/src/runs-plugin.ts', 3],
  ['plugins/secret-sharing/src/sharing.ts', 1],
  ['plugins/shared-panels/src/plugin.ts', 8],
  ['plugins/side-chat/src/plugin.ts', 1],
  ['plugins/task-collab/src/plugin.ts', 1],
  ['plugins/threads/src/portable.ts', 2],
  ['plugins/tools-core/src/reading-shell.ts', 1],
  ['plugins/tools-core/src/shell.ts', 1],
  ['plugins/tui-mcp/src/channel.ts', 2],
  ['plugins/web-auth/src/plugin.ts', 1],
  ['plugins/webmcp/src/pages.ts', 1],
])

const verdictFile = 'tooling/tree-rules/person-guard-verdict.ts'
const advice =
  'mark the operation `personOnly`, or ask `PersonGate.allows`/`PersonGate.require` and `PersonGate.tell` (packages/runtime-contracts/src/person-only.ts): the owner’s own agent in full access then takes the step too, and the owner is told'

/** The files that check by hand more often than the frozen list allows, and the counts that went down. */
export const judgePersonGuards = (found: ReadonlyMap<string, number>, allowed: ReadonlyMap<string, number> = frozen) => [
  ...[...found]
    .filter(([file, uses]) => uses > (allowed.get(file) ?? 0))
    .map(([file, uses]) => ({ file, message: `${file} checks by hand whether a person calls (${uses}, ${allowed.get(file) ?? 0} allowed): ${advice}` })),
  ...[...allowed]
    .filter(([file, uses]) => (found.get(file) ?? 0) < uses)
    .map(([file, uses]) => ({
      file: verdictFile,
      message: `${file} checks by hand ${found.get(file) ?? 0} time(s) now, fewer than the ${uses} listed: lower its count, or delete its line at 0`,
    })),
]

export const personGuardVerdict: TreeVerdict = {
  id: personGuards.id,
  title: 'who may take a person’s step is decided by PersonGate: no new hand-written person check',
  judge: ({ tree }) => Effect.sync(() => judgePersonGuards(tree.factsOf(personGuards))),
}
