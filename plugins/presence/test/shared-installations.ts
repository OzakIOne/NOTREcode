import { builtin } from '@notrecode/runtime'
import { threadsCreate } from '@notrecode/threads/contracts'
import { Effect, Schema } from 'effect'
import { makePresencePlugin } from '../src/index.ts'
import { capabilitiesAccept, capabilitiesGrant, Invitation, ResourceIds } from '@notrecode/federation/contracts'
import { startAgentInstallation } from '@notrecode/federation-test/agent-installation'
import { as, overTheWire } from '@notrecode/federation-test/harness'
const presenceBuiltin = builtin({
  id: 'presence',
  description: 'Presence.',
  enabledByDefault: true,
  config: Schema.Struct({}),
  plugins: () => [makePresencePlugin()],
})

export const startShared = (operations: readonly [string, ...ReadonlyArray<string>]) =>
  Effect.gen(function* () {
    const a = yield* startAgentInstallation({ name: 'a', turns: [{ text: ['ready'] }], builtins: [presenceBuiltin] })
    const b = yield* startAgentInstallation({ name: 'b', turns: [{ text: ['ready'] }], builtins: [presenceBuiltin] })
    const alice = yield* a.participant('alice')
    const bob = yield* b.participant('bob')
    const thread = yield* a.kernel.invoke(threadsCreate, { title: 'shared composer' }).pipe(as(alice))
    const resource = ResourceIds.of({ owner: a.did, thread: thread.id })
    const invitation = yield* a.kernel.invoke(capabilitiesGrant, { resource, grantee: bob.id, operations: [...operations], ttlMs: 3_600_000 }).pipe(as(alice))
    yield* b.kernel.invoke(capabilitiesAccept, overTheWire(Invitation, invitation))

    return { a, b, alice, bob, thread, resource }
  })
