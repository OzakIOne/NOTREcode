import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation, type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Schema } from 'effect'
import { accountsAdd, accountsList, accountsQuota } from '../src/contracts.ts'
import { accountsKernel } from './harness.ts'

/**
 * A one-shot `notre accounts add` boots a local kernel, where the fleet plugin is never loaded: the coordinator lives in the
 * server profile. An account on a worker therefore reaches a `ResolutionError` here, and the hint has to name the server
 * that hosts the fleet, not a plugin this process cannot load.
 */
describe('a worker account reached from a process with no fleet', () => {
  it.effect('accounts.add names --remote and says where the fleet is instead of a plugin to load', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel()
      const failed = yield* Effect.flip(kernel.invoke(accountsAdd, { kind: 'vibe', host: 'wsl-box', profileDir: '/srv/notrecode/profiles/vibe/a' }))
      assert.strictEqual(failed._tag, 'InvalidAccount')
      assert.include(failed.message, 'no fleet')
      assert.include(failed.message, 'wsl-box')
      assert.include(failed.hint, '--remote')
      assert.include(failed.hint, 'notre serve')
      assert.notInclude(failed.hint, 'Load the fleet plugin')
      assert.deepStrictEqual(yield* kernel.invoke(accountsList, {}), [])
    }),
  )
})

/** The shape of fleet's `fleet.run`, which ai-accounts calls by id to create a remote profile. */
const fleetRun = defineOperation({
  id: 'fleet.run',
  kind: 'mutation',
  input: Schema.Struct({
    command: Schema.String,
    workerId: Schema.optionalKey(Schema.String),
    placement: Schema.optionalKey(Schema.String),
    timeoutMs: Schema.optionalKey(Schema.Number),
  }),
  output: Schema.Struct({
    placement: Schema.Struct({ workerId: Schema.String }),
    result: Schema.Struct({ exitCode: Schema.NullOr(Schema.Number), stdout: Schema.String, stderr: Schema.String }),
  }),
})

/** A kernel that can create a remote profile (`fleet.run`) but has no quote exchange (`fleet.exec`), as a fleet-less CLI. */
const standInWorker = (callers: Array<Participant> = []) =>
  definePlugin({
    id: 'fake-fleet',
    version: '1.0.0',
    operations: [fleetRun],
    setup: Effect.succeed([
      contribute(fleetRun).impl({
        name: 'stand-in',
        run: input =>
          Effect.map(CurrentInvocation, ({ participant }) => {
            callers.push(participant)
            return { placement: { workerId: input.workerId ?? 'here' }, result: { exitCode: 0, stdout: '', stderr: '' } }
          }),
      }),
    ]),
  })

describe('a worker account quota read where only the fleet plugin is missing', () => {
  it.effect('the exchange error names --remote and says where the fleet is', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel({ plugins: [standInWorker()] })
      yield* kernel.invoke(accountsAdd, { id: 'claude-r', kind: 'claude', host: 'w1', profileDir: '/srv/notrecode/profiles/claude/claude-r' })
      const failed = yield* Effect.flip(kernel.invoke(accountsQuota, { account: 'claude-r' }))
      assert.strictEqual(failed._tag, 'AccountCliFailure')
      assert.include(failed.hint, '--remote')
      assert.include(failed.hint, 'notre serve')
      assert.notInclude(failed.hint, 'Load the fleet plugin')
    }),
  )
})

describe('the command an account action runs on its worker', () => {
  it.effect('runs in the name of the accounts plugin for an agent, and in their own for a person', () =>
    Effect.gen(function* () {
      const callers: Array<Participant> = []
      const { kernel } = yield* accountsKernel({ plugins: [standInWorker(callers)] })
      const person: Participant = { id: 'alice', kind: 'human' }
      const agent: Participant = { id: 'agent:build', kind: 'agent', onBehalfOf: person }
      const add = (id: string, participant: Participant) =>
        kernel
          .invoke(accountsAdd, { id, kind: 'claude', host: 'w1', profileDir: `/srv/notrecode/profiles/claude/${id}` })
          .pipe(withInvocation({ participant, scope: {}, correlationId: id }))
      yield* add('claude-a', agent)
      assert.isNotEmpty(callers)
      for (const caller of callers.splice(0)) assert.deepStrictEqual(caller, { id: 'ai-accounts', kind: 'service', onBehalfOf: agent })

      yield* add('claude-p', person)
      assert.isNotEmpty(callers)
      for (const caller of callers) assert.deepStrictEqual(caller, person)
    }),
  )
})
