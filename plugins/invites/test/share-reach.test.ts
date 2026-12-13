import { assert, describe, it } from '@effect/vitest'
import { type KernelShape, makeKernel, OperationDenied } from '@notrecode/kernel'
import type { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Stream } from 'effect'
import { reachOf } from '../src/ui/share.ts'

/**
 * The page's connection over a kernel that loads neither web-auth nor the tunnel (both off in the shipped profile), refusing
 * what it does not serve as the server's exposure does: `by: 'transport'`. `refusedContracts` lists the contract reads it
 * refused, which are what take a slot item out of the header (`reportingNotExposed` in the web shell).
 */
const servedBy = (kernel: KernelShape) => {
  const refusedContracts: Array<string> = []
  const refused = (operationId: string) =>
    Effect.fail(new OperationDenied({ operationId, by: 'transport', reason: `${operationId} is not exposed by this server`, hint: '' }))
  const client: KernelClient['Service'] = {
    participant: { id: 'local', kind: 'human' },
    invoke: (operation, input) =>
      kernel.invoke(operation, input).pipe(
        Effect.catchTag('ResolutionError', () => {
          refusedContracts.push(operation.id)
          return refused(operation.id)
        }),
      ),
    invokeById: (operation, input) => kernel.invokeEncoded(operation, input).pipe(Effect.catchTag('ResolutionError', () => refused(operation))),
    stream: (operation, input) => kernel.stream(operation, input),
    generations: Stream.empty,
    status: Stream.empty,
    nextAttempt: Stream.empty,
    retryNow: Effect.void,
    protocol: Effect.succeed(2),
    backlog: Effect.succeed({ streams: 0, queued: 0 }),
  }
  return { client, refusedContracts }
}

describe('Share reach', () => {
  it.effect('reads the public origin and the tunnel by id, so a tunnel that is off leaves Share in the header', () =>
    Effect.gen(function* () {
      const served = servedBy(yield* makeKernel([]))
      const reach = yield* reachOf(served.client)
      assert.deepStrictEqual(served.refusedContracts, [], 'no refused contract read hides Share')
      assert.strictEqual(reach.tunnel, false, 'no tunnel offers no Make reachable')
      assert.strictEqual(reach.origin, null)
    }),
  )
})
