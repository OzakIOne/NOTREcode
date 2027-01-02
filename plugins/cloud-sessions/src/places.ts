import type { AccountView } from '@notrecode/ai-accounts/contracts'
import type { CloudPlace, CloudProvider, CodeState } from './contracts.ts'
import type { CloudSetup } from './records.ts'
import { accountProblem } from './next-step.ts'
import { planListed } from './plan-listed.ts'

/** What the menu of a new thread knows about one provider's place: the folder, the accounts and the setup remembered for it. */
export interface PlaceFacts {
  readonly code: CodeState | null
  readonly accounts: ReadonlyArray<AccountView> | null
  readonly setup: CloudSetup | null
}

const labels = {
  codex: { label: 'Codex cloud…', consequence: 'sends to OpenAI', name: 'Codex' },
  claude: { label: 'Claude Code cloud…', consequence: 'starts on claude.ai', name: 'Claude Code' },
} as const satisfies Record<CloudProvider, { label: string; consequence: string; name: string }>

/** The warning of a ready place whose plan the provider's list does not name. Codex's page is OpenAI's; Claude Code's is claude.ai. */
const unknownPlanReason = (provider: CloudProvider, plan: string | null): string => {
  const { service, product } =
    provider === 'codex' ? { service: 'OpenAI', product: 'Codex cloud' } : { service: 'claude.ai', product: 'Claude Code on the web' }
  return plan === null
    ? `The account's plan is unknown, so ${service} may refuse the session.`
    : `The ${plan} plan is not known to include ${product}, so ${service} may refuse the session.`
}

const accountsFix = { label: 'Open Accounts', command: 'notre accounts list' } as const

/**
 * The place one provider is in for this folder. Pure: it reads what the caller already read, so every case is a unit test.
 * Codex needs a github.com origin, one turned-on account and a plan the provider lists; without a remembered setup the place
 * asks for it once. A plan nobody can read is ready, with the warning in `reason`: the provider may still refuse.
 */
export const placeOf = (provider: CloudProvider, facts: PlaceFacts): CloudPlace => {
  const { label, consequence, name } = labels[provider]
  const base = { provider, label, consequence, setup: null } as const
  const unavailable = (reason: string, fix: CloudPlace['fix'], account: string | null = null): CloudPlace => ({
    ...base,
    account,
    state: 'unavailable',
    reason,
    fix,
  })
  const { code, accounts } = facts

  if (code === null) return unavailable('This thread has no folder of a git repository to start from.', null)
  if (accounts === null) return unavailable('The accounts of this installation could not be read.', { label: 'Check accounts', command: 'notre accounts list' })

  const here = accounts.filter(view => view.account.kind === provider && view.account.host === 'local' && view.account.enabled)
  const [only, ...others] = here
  if (only === undefined) return unavailable(`No ${name} account is turned on`, accountsFix)
  if (others.length > 0) return unavailable(`Several ${name} accounts are turned on: turn all but the one to use off`, accountsFix)

  const account = only.account.id
  if (provider === 'codex' && (code.origin?.host !== 'github.com' || code.commit === null))
    return unavailable('Codex cloud starts from a folder pushed to a github.com origin', null, account)

  const problem = accountProblem({ account }, accounts)
  if (problem !== null) return unavailable(problem, accountsFix, account)

  const plan = only.auth?.plan ?? only.quota?.plan ?? null
  const listed = planListed(provider, plan)
  if (listed === 'no')
    return unavailable(`The ${plan} plan is not listed for cloud sessions`, { label: 'Use another account', command: 'notre accounts list' }, account)

  if (provider === 'codex' && facts.setup === null)
    return { ...base, account, state: 'needs-setup', reason: 'Set the environment and the clone once: the sheet asks for them.', fix: null }

  return {
    ...base,
    account,
    state: 'ready',
    reason: listed === 'unknown' ? unknownPlanReason(provider, plan) : '',
    fix: null,
    setup: provider === 'codex' ? facts.setup : null,
  }
}
