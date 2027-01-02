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
  over: { plan?: string | null; enabled?: boolean; state?: 'authenticated' | 'unauthenticated' } = {},
): AccountView => ({
  account: {
    id: `${kind}-1`,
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
    account: `${kind}-1`,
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
      fix: { label: 'Open Accounts', command: 'notre accounts list' },
      setup: null,
    })
  })

  it('a plan the provider does not list is unavailable, with a fix that uses another account', () => {
    const free = placeOf('codex', { ...ready, accounts: [account('codex', { plan: 'free' }), account('claude')] })
    assert.include(free, { state: 'unavailable', account: 'codex-1', reason: 'The free plan is not listed for cloud sessions' })
    assert.deepStrictEqual(free.fix, { label: 'Use another account', command: 'notre accounts list' })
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
  })

  it('several turned-on accounts of one provider are unavailable until one is turned off', () => {
    const two = placeOf('codex', { ...ready, accounts: [account('codex'), { ...account('codex'), account: { ...account('codex').account, id: 'codex-2' } }] })
    assert.include(two, { state: 'unavailable', account: null })
    assert.match(two.reason, /Several Codex accounts/u)
  })

  it('Codex needs a github.com origin; without a folder nothing is offered', () => {
    const local = placeOf('codex', { ...ready, code: { ...code, origin: { host: 'git.example.com', repository: 'a/b' } } })
    assert.include(local, { state: 'unavailable', fix: null })
    assert.include(placeOf('codex', { ...ready, code: null }), { state: 'unavailable', fix: null })
  })

  it('an account list that could not be read is unavailable, never an empty menu', () => {
    assert.include(placeOf('codex', { ...ready, accounts: null }), { state: 'unavailable', account: null })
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
