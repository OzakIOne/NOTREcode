import { assert, describe, it } from '@effect/vitest'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host } from '@maocode/host'
import { type Invocation, makeKernel, withInvocation } from '@maocode/kernel'
import { SharedServerEnvironment } from '@maocode/runtime-contracts/shared-server'
import { ShellJobs, toolsCorePlugin, Workspace } from '@maocode/tools-core'
import { shellEnvironment } from '@maocode/tools-core/contracts'
import { Effect, FileSystem, Layer, Option } from 'effect'
import { daemonEnvironment } from '../src/shared-server/environment.ts'

const agentIn = (scope: { readonly thread?: string; readonly project?: string }): Invocation => ({
  participant: { id: 'claude', kind: 'agent', onBehalfOf: { id: 'alice', kind: 'human' } },
  scope,
  correlationId: 'shared-server-environment',
})

/** The two terminals' environments: what each terminal sent over `server.session`, secrets included. */
const terminalA = { PATH: '/usr/bin:/bin', HOME: '/tmp/a', MAO_PROBE: 'a', TERM_SECRET_TOKEN: 'a-only' }
const terminalB = { PATH: '/usr/bin:/bin', MAO_PROBE: 'b', TERM_SECRET_TOKEN: 'b-only' }

/** What the daemon runs with: the allowlist, never a terminal's environment. */
const daemon = { PATH: '/usr/bin:/bin', HOME: '/tmp/daemon', NOTRECODE_MODEL: 'scripted' }

/**
 * The daemon's session state as the plugin sees it: thread → the terminal's environment, project → the allowlist
 * subset of the session that booted it (chunk B's `SessionRegistry` fills this in the daemon).
 */
const sessions = (state: {
  readonly bound: Readonly<Record<string, Readonly<Record<string, string>>>>
  readonly booted: Readonly<Record<string, Readonly<Record<string, string>>>>
}) =>
  Layer.succeed(SharedServerEnvironment, {
    envFor: thread => (thread === undefined ? Option.none() : Option.fromNullishOr(state.bound[thread])),
    projectEnv: project => (project === undefined ? Option.none() : Option.fromNullishOr(state.booted[project])),
  })

/** A kernel with the tools a project runtime holds, and the session environment behind it. */
const runtime = (service: Layer.Layer<SharedServerEnvironment>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'shared-server-environment-' })
    const services = Layer.mergeAll(Workspace.layer(root), ShellJobs.layer, service)
    return yield* makeKernel([toolsCorePlugin()]).pipe(Effect.provide(services))
  }).pipe(Effect.provide(NodeServices.layer))

describe('shared server shell.environment', () => {
  it.effect('a bound thread sees its own terminal environment, and another terminal variables stay out of it', () =>
    Effect.gen(function* () {
      const kernel = yield* runtime(
        sessions({
          bound: { 'thread-a': terminalA, 'thread-b': terminalB },
          booted: { '/pa': daemonEnvironment(terminalA), '/pb': daemonEnvironment(terminalB) },
        }),
      )
      const mine = yield* kernel.invoke(shellEnvironment, {}).pipe(withInvocation(agentIn({ thread: 'thread-a' })))
      assert.deepStrictEqual(mine.env, terminalA)
      const other = yield* kernel.invoke(shellEnvironment, {}).pipe(withInvocation(agentIn({ thread: 'thread-b' })))
      assert.deepStrictEqual(other.env, terminalB)
      assert.strictEqual(other.env.TERM_SECRET_TOKEN, 'b-only', 'a secret-looking variable takes its own thread value')
    }),
  )

  it.effect("a thread no terminal bound in a booted project gets the project's allowlist subset only", () =>
    Effect.gen(function* () {
      const kernel = yield* runtime(sessions({ bound: { 'thread-a': terminalA }, booted: { '/pa': daemonEnvironment(terminalA) } }))
      const unbound = yield* kernel.invoke(shellEnvironment, {}).pipe(withInvocation(agentIn({ project: '/pa' })))
      assert.deepStrictEqual(unbound.env, { PATH: '/usr/bin:/bin', HOME: '/tmp/a' })
      assert.notProperty(unbound.env, 'TERM_SECRET_TOKEN')
      assert.notProperty(unbound.env, 'MAO_PROBE')
      const neverBound = yield* kernel.invoke(shellEnvironment, {}).pipe(withInvocation(agentIn({ thread: 'thread-never-bound', project: '/pa' })))
      assert.deepStrictEqual(neverBound.env, unbound.env, 'a thread bound to nothing borrows no terminal')
    }),
  )

  it.effect("a thread with no session at all keeps the daemon's environment", () =>
    Effect.gen(function* () {
      const kernel = yield* runtime(sessions({ bound: { 'thread-a': terminalA }, booted: { '/pa': daemonEnvironment(terminalA) } }))
      const host = yield* Host
      const daemonEnv = yield* kernel
        .invoke(shellEnvironment, {})
        .pipe(withInvocation(agentIn({ thread: 'thread-e', project: '/pnothere' })), Effect.provideService(Host, { ...host, env: Effect.succeed(daemon) }))
      assert.deepStrictEqual(daemonEnv.env, daemon)
      assert.notProperty(daemonEnv.env, 'TERM_SECRET_TOKEN')
    }),
  )
})
