import { defineScenes, type SceneFixtureEntry } from '../../../tooling/ui-scenes/contracts.ts'
import type { AccountView, DetectedLogin } from '../src/contracts.ts'

/**
 * The Accounts island's scenes (`apps/web/src/web/views/accounts-component.ts`, plans/sandbox.md §5B): nothing detected
 * and nothing stored, the read still in flight, a detection that failed, one signed-in account beside a login the viewer
 * offers to adopt, and that same pair on a phone. A scene answers the operations `readAccounts` calls — `accounts.detect`
 * and `accounts.list`, plus `accounts.login` for each account that is not signed in yet — so the fake kernel
 * (`tooling/ui-scenes/kernel.ts`) never falls through to a provider CLI, a file or a socket.
 *
 * Every path here is synthetic (`/home/sandbox`), and no scene answers a write: the adopted-account path
 * (`accounts.adopt`) is the component test's own subject (`apps/web/test/accounts.effect.test.ts`), not a picture. The one account
 * carries an `authenticated` status, so the component asks for no sign-in line and the scene never declares a mutation.
 */

const now = 1_766_000_000_000
const hour = 3_600_000

/** The account the populated scene shows: signed in through its own CLI, its profile a path that is not anyone's. */
const work: AccountView = {
  account: {
    id: 'claude-work',
    kind: 'claude',
    displayName: 'Work Claude',
    host: 'local',
    profileDir: '/home/sandbox/.claude-work',
    secret: null,
    provider: null,
    enabled: true,
    priority: 0,
    labels: ['work'],
    allowExtraUsage: false,
    createdAt: now - 30 * 24 * hour,
  },
  auth: { account: 'claude-work', state: 'authenticated', method: 'claude.ai', detail: 'Signed in through the Claude CLI.', checkedAt: now },
  quota: {
    account: 'claude-work',
    state: 'known',
    windows: [
      { id: 'five_hour', label: 'Session', kind: 'session', usedPercent: 42, resetsAt: now + 2 * hour, windowMinutes: 300 },
      { id: 'weekly', label: 'Week', kind: 'weekly', usedPercent: 68, resetsAt: now + 96 * hour, windowMinutes: 10_080 },
    ],
    extraUsage: null,
    exhausted: false,
    exhaustedUntil: null,
    remainingPercent: 32,
    reason: null,
    checkedAt: now,
  },
}

/** The login found on this machine that no account uses: adopting it is the affordance the populated scene proves. */
const adoptable: DetectedLogin = {
  kind: 'codex',
  profileDir: '/home/sandbox/.codex',
  adoptable: true,
  account: null,
  hint: 'Adopt it to route Codex turns through this login.',
}

/** `accounts.detect`'s answer: the logins found, and how many of them no account uses yet. */
const detected = (logins: ReadonlyArray<DetectedLogin>): SceneFixtureEntry => ({
  operation: 'accounts.detect',
  reply: { ok: true, output: { logins, pending: logins.filter(login => login.adoptable && login.account === null).length, settled: logins.length === 0 } },
})

/** `accounts.list`'s answer: the stored accounts, each with its last status and quota. */
const listed = (views: ReadonlyArray<AccountView>): SceneFixtureEntry => ({ operation: 'accounts.list', reply: { ok: true, output: views } })

const populated = [detected([adoptable]), listed([work])]

export default defineScenes({
  plugin: 'accounts',
  scenes: [
    {
      id: 'accounts-empty',
      label: 'No login found and no account yet',
      state: 'empty',
      viewport: 'desktop',
      fixtures: [detected([]), listed([])],
    },
    // No fixture on purpose: `accounts.detect` parks, so the scene shows the component waiting on its first read.
    { id: 'accounts-loading', label: 'Reading the logins on this machine', state: 'loading', viewport: 'desktop', fixtures: [] },
    {
      id: 'accounts-error',
      label: 'The detection failed, so the panel names why',
      state: 'error',
      viewport: 'desktop',
      fixtures: [
        {
          operation: 'accounts.detect',
          reply: { ok: false, error: 'AccountCliFailure: the claude CLI answered nothing within 5 s — run `claude auth status` by hand' },
        },
        listed([]),
      ],
    },
    {
      id: 'accounts-populated',
      label: 'One signed-in account, and one login to adopt',
      state: 'populated',
      viewport: 'desktop',
      fixtures: populated,
    },
    { id: 'accounts-phone', label: 'An account and a login to adopt on a phone', state: 'phone', viewport: 'phone', fixtures: populated },
  ],
})
