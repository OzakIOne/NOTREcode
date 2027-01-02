import { assert, describe, it } from '@effect/vitest'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { commentsPlugin } from '@notrecode/comments'
import { commentsAdd, commentsList } from '@notrecode/comments/contracts'
import { commentOwnerTargetOffer } from '@notrecode/comments/owner-targets'
import { loadConfig } from '@notrecode/runtime/config'
import { Contributions, makeContributions } from '@notrecode/runtime-contracts/contributions'
import { RuntimeConfig } from '@notrecode/runtime-contracts/services'
import { threadsPlugin } from '@notrecode/threads'
import { ConfigProvider, Effect, FileSystem, Schema } from 'effect'
import { membersBuiltin } from '../src/builtin.ts'
import { membersAdd, membersCandidates, orgsCreate, orgsProjectsAdd } from '../src/contracts.ts'
import { database, root } from './harness.ts'

/** A person with that id. */
const as = (id: string): Invocation => ({ participant: { id, kind: 'human' }, scope: {}, correlationId: `corr-${id}` })

/** The runtime's whole config, as `loadConfig` builds it: `server.tokens` sits beyond the fields `RuntimeConfigShape` names. */
const runtimeConfig = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const home = yield* fs.makeTempDirectoryScoped()
  const config = yield* loadConfig({ project: null, homeSettings: new Map() }).pipe(
    Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } }))),
  )

  return {
    ...config,
    participant: { id: 'root', kind: 'human' as const },
    server: { ...config.server, tokens: [{ token: 'secret:CI_BOT', participant: { id: 'ci-bot', kind: 'agent' as const } }] },
  }
})

describe('the members built-in', () => {
  it.effect("owns the installation as the runtime's participant and offers each server token participant as a candidate", () =>
    Effect.gen(function* () {
      const plugins = yield* Effect.promise(() => membersBuiltin.load(Schema.decodeUnknownSync(membersBuiltin.config)({})))
      const kernel = yield* makeKernelWithBus([threadsPlugin, ...plugins])
      yield* kernel.invoke(orgsCreate, { id: 'acme' }).pipe(withInvocation(root))

      const candidates = yield* kernel.invoke(membersCandidates, { org: 'acme' }).pipe(withInvocation(root))
      assert.deepInclude(candidates, { participant: 'ci-bot', source: 'token', name: null, member: false })
      assert.deepInclude(candidates, { participant: 'root', source: 'local', name: null, member: true })
    }).pipe(Effect.provideServiceEffect(RuntimeConfig, runtimeConfig), Effect.provide([database, NodeServices.layer])),
  )

  it.effect('guards the comments the packages beside it offer as an owner target, naming none of their operations', () =>
    Effect.gen(function* () {
      const plugins = yield* Effect.promise(() => membersBuiltin.load(Schema.decodeUnknownSync(membersBuiltin.config)({})))
      const kernel = yield* makeKernelWithBus([threadsPlugin, commentsPlugin(), ...plugins])
      yield* kernel.invoke(orgsCreate, { id: 'studio' }).pipe(withInvocation(root))
      yield* kernel.invoke(orgsProjectsAdd, { org: 'studio', project: 'design' }).pipe(withInvocation(root))
      yield* kernel.invoke(membersAdd, { org: 'studio', participant: 'designer', project: 'design', role: 'member' }).pipe(withInvocation(root))
      yield* kernel.invoke(membersAdd, { org: 'studio', participant: 'vic', project: 'design', role: 'viewer' }).pipe(withInvocation(root))
      const stored = yield* kernel
        .invoke(commentsAdd, { project: 'design', anchor: { kind: 'notice', id: 'shape-1' }, text: 'Move it left' })
        .pipe(withInvocation(root))
      assert.strictEqual(stored.project, 'design', 'a project holds comments of its own')

      const mine = yield* kernel.invoke(commentsList, { project: 'design' }).pipe(withInvocation(as('designer')))
      assert.isTrue(mine.canComment, 'a member of the project comments there')
      const seen = yield* kernel.invoke(commentsList, { project: 'design' }).pipe(withInvocation(as('vic')))
      assert.isFalse(seen.canComment, 'a viewer reads them without Comment: the offer is how members knows which operation adds one')
      assert.deepStrictEqual(seen.editable, [])
    }).pipe(
      Effect.provideServiceEffect(RuntimeConfig, runtimeConfig),
      // What a package's built-in entry offers members' point: comments declares its own owner target, so nothing here names
      // a `comments.*` operation.
      Effect.provideService(
        Contributions,
        makeContributions(async () => [commentOwnerTargetOffer]),
      ),
      Effect.provide([database, NodeServices.layer]),
    ),
  )
})
