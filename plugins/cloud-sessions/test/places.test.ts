import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type AccountView, accountsList } from '@notrecode/ai-accounts/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { WorkspaceRootMissing, workspaceRoot } from '@notrecode/tools-core/contracts'
import { Effect } from 'effect'
import { GitOutput } from '../src/code-state.ts'
import { type CodeState, cloudPlaces } from '../src/contracts.ts'
import { cloudSessionsPlugin } from '../src/index.ts'
import { type PlaceFacts, placeOf } from '../src/places.ts'

const code: CodeState = {
  root: '/work/app',
  origin: { host: 'github.com', repository: 'someone/app' },
  hasOrigin: true,
  branch: 'main',
  commit: 'a'.repeat(40),
  commitOnRemote: true,
  branchOnOrigin: 'same',
  unpushedCommits: 0,
  branches: { names: ['main'], total: 1 },
  changed: GitOutput.changed(''),
  trackedSecrets: { names: [], total: 0 },
}

const account = (
  kind: 'codex' | 'claude',
  over: { id?: string; plan?: string | null; enabled?: boolean; state?: 'authenticated' | 'unauthenticated' | 'unknown' } = {},
): AccountView => ({
  account: {
    id: over.id ?? `${kind}-1`,
    kind,
    displayName: 'One',
    host: 'local',
    profileDir: null,
    secret: null,
    provider: null,
    priority: 0,
    labels: [],
    allowExtraUsage: false,
    enabled: over.enabled ?? true,
    createdAt: 0,
  },
  auth: {
    account: over.id ?? `${kind}-1`,
    state: over.state ?? 'authenticated',
    method: null,
    detail: '',
    plan: over.plan === undefined ? 'pro' : (over.plan ?? undefined),
    checkedAt: 0,
  },
  quota: null,
  readDueAt: null,
})

const setup = { environment: 'env-1', clone: '/work/clone' }
const ready: PlaceFacts = { code, accounts: [account('codex'), account('claude')], setup }

describe('where a cloud session runs, per provider', () => {
  it('a turned-on account with a listed plan and a remembered setup is ready, with its label and consequence', () => {
    const codex = placeOf('codex', ready)
    assert.deepStrictEqual(codex, {
      provider: 'codex',
      label: 'Codex cloud…',
      consequence: 'sends to OpenAI',
      account: 'codex-1',
      state: 'ready',
      reason: '',
      fix: null,
      setup,
    })
    assert.include(placeOf('claude', ready), { label: 'Claude Code cloud…', consequence: 'starts on claude.ai', state: 'ready', setup: null })
  })

  it('Codex without a remembered setup asks for it once; Claude Code never does', () => {
    const codex = placeOf('codex', { ...ready, setup: null })
    assert.include(codex, { state: 'needs-setup', account: 'codex-1', setup: null })
    assert.include(placeOf('claude', { ...ready, setup: null }), { state: 'ready' })
  })

  it('no turned-on account is unavailable with the reason and the fix that opens Accounts', () => {
    const none = placeOf('codex', { ...ready, accounts: [account('codex', { enabled: false })] })
    assert.deepStrictEqual(none, {
      provider: 'codex',
      label: 'Codex cloud…',
      consequence: 'sends to OpenAI',
      account: null,
      state: 'unavailable',
      reason: 'No Codex account is turned on',
      fix: { label: 'Turn on the Codex account codex-1', command: 'notre accounts enable --verify codex-1' },
      setup: null,
    })
  })

  it('a plan the provider does not list is unavailable, with a fix that uses another account', () => {
    const free = placeOf('codex', { ...ready, accounts: [account('codex', { plan: 'free' }), account('claude')] })
    assert.include(free, { state: 'unavailable', account: 'codex-1', reason: 'The free plan is not listed for cloud sessions' })
    assert.deepStrictEqual(free.fix, { label: 'List the Codex accounts', command: 'notre accounts list' })
  })

  it('an unknown plan stays ready, with the warning in its reason', () => {
    const unknown = placeOf('codex', { ...ready, accounts: [account('codex', { plan: 'legacy' })] })
    assert.include(unknown, { state: 'ready' })
    assert.strictEqual(unknown.reason, 'The legacy plan is not known to include Codex cloud, so OpenAI may refuse the session.')
  })

  it('a Claude Code account whose plan cannot be read says so in words a person can read', () => {
    const noPlan = placeOf('claude', { ...ready, accounts: [account('claude', { plan: null })] })
    assert.include(noPlan, { state: 'ready' })
    assert.strictEqual(noPlan.reason, "The account's plan is unknown, so claude.ai may refuse the session.")
    const known = placeOf('claude', { ...ready, accounts: [account('claude', { plan: 'legacy' })] })
    assert.strictEqual(known.reason, 'The legacy plan is not known to include Claude Code on the web, so claude.ai may refuse the session.')
  })

  it('a signed-out account is unavailable with the reason from the account check', () => {
    const out = placeOf('claude', { ...ready, accounts: [account('claude', { state: 'unauthenticated' })] })
    assert.include(out, { state: 'unavailable', account: 'claude-1' })
    assert.match(out.reason, /signed out/u)
    assert.deepStrictEqual(out.fix, { label: 'Sign in the Claude Code account claude-1', command: 'notre accounts sign-in claude-1' })
  })

  it('a turned-on account whose sign-in cannot be read is checked with its status command', () => {
    const unread = placeOf('claude', { ...ready, accounts: [account('claude', { state: 'unknown' })] })
    assert.include(unread, { state: 'unavailable', account: 'claude-1' })
    assert.deepStrictEqual(unread.fix, { label: 'Check the Claude Code account claude-1', command: 'notre accounts status claude-1' })
  })

  it('no account of that kind yet: the fix adds one', () => {
    const none = placeOf('codex', { ...ready, accounts: [account('claude')] })
    assert.include(none, { state: 'unavailable', account: null, reason: 'No Codex account is turned on' })
    assert.deepStrictEqual(none.fix, { label: 'Add a Codex account', command: 'notre accounts add --kind codex' })
  })

  it('several disabled accounts of one kind and none turned on: the fix lists them, it does not pick one', () => {
    const off = placeOf('codex', {
      ...ready,
      accounts: [account('codex', { enabled: false }), account('codex', { enabled: false, id: 'codex-2' })],
    })
    assert.include(off, { state: 'unavailable', account: null, reason: 'No Codex account is turned on' })
    assert.deepStrictEqual(off.fix, { label: 'List the Codex accounts', command: 'notre accounts list' })
  })

  it('a disabled account that is the only one of its kind: the fix turns it on with its own id and verifies the sign-in', () => {
    const off = placeOf('claude', { ...ready, accounts: [account('claude', { enabled: false, id: 'claude-demo' })] })
    assert.deepStrictEqual(off.fix, { label: 'Turn on the Claude Code account claude-demo', command: 'notre accounts enable --verify claude-demo' })
  })

  it('several turned-on accounts of one provider are unavailable until one is turned off', () => {
    const two = placeOf('codex', { ...ready, accounts: [account('codex'), { ...account('codex'), account: { ...account('codex').account, id: 'codex-2' } }] })
    assert.include(two, { state: 'unavailable', account: null })
    assert.match(two.reason, /Several Codex accounts/u)
    assert.deepStrictEqual(two.fix, { label: 'List the Codex accounts', command: 'notre accounts list' })
  })

  it('Codex needs a github.com origin; without a folder nothing is offered', () => {
    const local = placeOf('codex', { ...ready, code: { ...code, origin: { host: 'git.example.com', repository: 'a/b' } } })
    assert.include(local, { state: 'unavailable', fix: null })
    assert.include(placeOf('codex', { ...ready, code: null }), { state: 'unavailable', fix: null })
  })

  it('an account list that could not be read is unavailable, never an empty menu', () => {
    const unreadable = placeOf('codex', { ...ready, accounts: null })
    assert.include(unreadable, { state: 'unavailable', account: null })
    assert.deepStrictEqual(unreadable.fix, { label: 'List the accounts', command: 'notre accounts list' })
  })
})

describe('cloud.places in a thread with no project folder', () => {
  /** The real `workspace.root` dies with WorkspaceRootMissing when the thread has no folder; the places impl must not. */
  it.effect('answers both places, each unavailable for lack of a repository, instead of dying', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([
        definePlugin({
          id: 'test-no-folder',
          version: '0.0.0',
          operations: [workspaceRoot, accountsList],
          setup: Effect.succeed([
            contribute(workspaceRoot).impl({
              name: 'no-folder',
              run: () => Effect.die(new WorkspaceRootMissing({ message: 'No project folder. Run this command from a project or pass --project <folder>.' })),
            }),
            contribute(accountsList).impl({ name: 'two', run: () => Effect.succeed([account('codex'), account('claude')]) }),
          ]),
        }),
        cloudSessionsPlugin({ expose: false }),
      ])
      const answer = yield* kernel.invoke(cloudPlaces, {})
      assert.deepStrictEqual(
        answer.places.map(place => [place.provider, place.state, place.reason]),
        [
          ['codex', 'unavailable', 'This thread has no folder of a git repository to start from.'],
          ['claude', 'unavailable', 'This thread has no folder of a git repository to start from.'],
        ],
      )
    }).pipe(Effect.scoped, Effect.provide(SqlitePlatform.node({ filename: ':memory:' })), Effect.provide(NodeServices.layer)),
  )
})
