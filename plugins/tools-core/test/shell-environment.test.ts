import { assert, describe, it } from '@effect/vitest'
import { Host } from '@maocode/host'
import { contribute, CurrentInvocation, definePlugin, withInvocation } from '@maocode/kernel'
import { Effect, Option } from 'effect'
import { shellEnvironment, shellRun } from '../src/contracts.ts'
import { agentIn, workspace } from './harness.ts'

/**
 * These spawn real shells and each sizes its timeout to its spawns, like shell.system.test.ts: the deadline only bounds a
 * hung run, and starting /bin/sh costs 250–500 ms on a loaded machine.
 */
const spawns = (count: number) => 10_000 + count * 2_000

const allowlist = { PATH: '/usr/bin:/bin', HOME: '/tmp', NOTRECODE_MODEL: 'scripted' } as const

/** A terminal's environment, keyed by the thread its terminal bound: what the shared server's session contributes. */
const terminals = {
  'thread-a': { MAO_PROBE: 'a', NOTRECODE_TERMINAL_A_SECRET: 'a-only' },
  'thread-b': { MAO_PROBE: 'b' },
}

/**
 * Stands in for the shared server's per-thread environment: a bound thread gets its terminal's variables, a thread no
 * terminal bound falls through to the previous implementation, which is the host's (the daemon's allowlist).
 */
const terminalEnvironment = (threads: Readonly<Record<string, Readonly<Record<string, string>>>>) =>
  definePlugin({
    id: 'fixture-environment',
    version: '1.0.0',
    operations: [shellEnvironment],
    setup: Effect.gen(function* () {
      const hostPath = (yield* (yield* Host).env).PATH ?? '/usr/bin:/bin'
      const bound = contribute(shellEnvironment).impl({
        name: 'fixture',
        strength: 'normal',
        run: (_input, previous) =>
          Effect.gen(function* () {
            const invocation = yield* CurrentInvocation
            const terminal = threads[invocation.scope.thread ?? '']
            if (terminal === undefined) {
              if (Option.isSome(previous)) return yield* previous.value({})
              return { env: { PATH: hostPath } }
            }
            return { env: { PATH: hostPath, ...terminal } }
          }),
      })
      return [bound]
    }),
  })

describe.concurrent('shell.environment', () => {
  it.live(
    'shell.run starts from the environment the operation reports, before secrets are removed',
    () =>
      Effect.gen(function* () {
        const fixture = terminalEnvironment({ 'thread-a': { MAO_PROBE: 'thread-a', MAO_TOKEN: 'x' } })
        const bound = yield* workspace({ plugins: [fixture] })
        const withFixture = yield* bound.kernel.invoke(shellRun, { command: 'printf %s "$MAO_PROBE:$MAO_TOKEN"' }).pipe(withInvocation(agentIn('thread-a')))
        assert.deepInclude(withFixture, { _tag: 'Completed', stdout: 'thread-a:', stderr: '' })
        // No contribution: the default implementation reports this process's environment, which holds neither variable.
        const plain = yield* workspace()
        const withoutFixture = yield* plain.kernel.invoke(shellRun, { command: 'printf %s "$MAO_PROBE:$MAO_TOKEN"' })
        assert.deepInclude(withoutFixture, { _tag: 'Completed', stdout: ':' })
      }),
    spawns(2),
  )

  it.live(
    'two threads bound to different terminals each see their own environment',
    () =>
      Effect.gen(function* () {
        const { kernel } = yield* workspace({ plugins: [terminalEnvironment(terminals)] })
        const a = yield* kernel.invoke(shellRun, { command: 'printf %s "$MAO_PROBE"' }).pipe(withInvocation(agentIn('thread-a')))
        const b = yield* kernel.invoke(shellRun, { command: 'printf %s "$MAO_PROBE"' }).pipe(withInvocation(agentIn('thread-b')))
        assert.deepInclude(a, { _tag: 'Completed', stdout: 'a' })
        assert.deepInclude(b, { _tag: 'Completed', stdout: 'b' })
      }),
    spawns(2),
  )

  it.live(
    'a secret-looking variable of one terminal never reaches another terminal thread',
    () =>
      Effect.gen(function* () {
        const { kernel } = yield* workspace({ plugins: [terminalEnvironment(terminals)] })
        const mine = yield* kernel.invoke(shellEnvironment, {}).pipe(withInvocation(agentIn('thread-a')))
        assert.strictEqual(mine.env.NOTRECODE_TERMINAL_A_SECRET, 'a-only')
        const other = yield* kernel.invoke(shellEnvironment, {}).pipe(withInvocation(agentIn('thread-b')))
        assert.notProperty(other.env, 'NOTRECODE_TERMINAL_A_SECRET')
        assert.strictEqual(other.env.MAO_PROBE, 'b')
        const leaked = yield* kernel.invoke(shellRun, { command: 'printf %s "$NOTRECODE_TERMINAL_A_SECRET"' }).pipe(withInvocation(agentIn('thread-b')))
        assert.deepInclude(leaked, { _tag: 'Completed', stdout: '' })
      }),
    spawns(1),
  )

  it.live(
    'a thread with no terminal bound sees only the allowlisted host environment',
    () =>
      Effect.gen(function* () {
        const { kernel } = yield* workspace({ plugins: [terminalEnvironment(terminals)] })
        // The daemon runs with the allowlist; an unbound thread must not fall back to any terminal's variables.
        const daemonHost = { ...(yield* Host), env: Effect.succeed({ ...allowlist }) }
        const result = yield* kernel
          .invoke(shellRun, { command: 'env | sort' })
          .pipe(withInvocation(agentIn('unbound-thread')), Effect.provideService(Host, daemonHost))
        assert.isTrue(result._tag === 'Completed')
        if (result._tag !== 'Completed') return
        const names = result.stdout
          .split('\n')
          .map(line => line.split('=')[0])
          .filter(name => name !== '' && name !== 'PWD' && name !== 'SHLVL' && name !== '_')
        assert.deepStrictEqual(names, ['HOME', 'NOTRECODE_MODEL', 'PATH'])
      }),
    spawns(1),
  )
})
