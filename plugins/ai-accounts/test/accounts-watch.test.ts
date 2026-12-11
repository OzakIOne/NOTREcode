import { assert, describe, it } from '@effect/vitest'
import type { KernelShape } from '@maocode/kernel'
import type { TransportClient } from '@maocode/transport/client'
import { changeSignals } from '@maocode/web-plugin/change-signals'
import { KernelClient } from '@maocode/web-plugin/client'
import { Effect, Fiber, Queue, Schedule, Schema, Stream } from 'effect'
import { type AccountChange, accountsAdd, accountsDisable, accountsList, accountsRemove, accountsWatch } from '../src/contracts.ts'
import { accountsUpdate } from '../src/panel-contracts.ts'
import { accountsKernel } from './harness.ts'

/**
 * Owner, 2026-12-11: "updating something in one place should always be reflected everywhere instantly once saved".
 * Hiding or removing an account in the AI accounts panel left the status bar on its old chips until its next minute
 * tick, because nothing told it the accounts changed. Every write to the accounts store is now published on
 * `accounts.watch`, and every account view follows it through `changeSignals`.
 */

/** The page's connection over a real kernel, as the web transport answers it. */
const pageClient = (kernel: KernelShape): TransportClient => ({
  participant: { id: 'local', kind: 'human' },
  invoke: (operation, input) => kernel.invoke(operation, input),
  invokeById: (operation, input) => kernel.invokeEncoded(operation, input),
  // Over the wire the server decodes with its own contract and the client with the one it holds (a stand-in from
  // `encodedOperation` holds Json), so the stream goes by id, as the page's does.
  stream: (operation, input) =>
    Stream.unwrap(
      Effect.map(Effect.orDie(Schema.encodeEffect(operation.input)(input)), encoded =>
        kernel.streamEncoded(operation.id, encoded).pipe(
          Stream.mapEffect(value => Schema.decodeUnknownEffect(operation.output)(value)),
          Stream.orDie,
        ),
      ),
    ),
  generations: Stream.empty,
  status: Stream.empty,
  nextAttempt: Stream.empty,
  retryNow: Effect.void,
  protocol: Effect.succeed(2),
  backlog: Effect.succeed({ streams: 0, queued: 0 }),
})

describe('accounts.watch', () => {
  it.live('publishes every stored write: added, renamed, disabled, removed', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel()
      const seen = yield* Effect.forkScoped(kernel.stream(accountsWatch, {}).pipe(Stream.take(4), Stream.runCollect))
      // The subscription is live once the stream started; a write before it would be missed by design (a view reads first).
      yield* Effect.yieldNow
      yield* kernel.invoke(accountsAdd, { id: 'claude-a', kind: 'claude', displayName: 'Claude A' })
      yield* kernel.invoke(accountsUpdate, { account: 'claude-a', displayName: 'Claude Work' })
      yield* kernel.invoke(accountsDisable, { account: 'claude-a' })
      yield* kernel.invoke(accountsRemove, { account: 'claude-a', confirm: true })
      const changes: ReadonlyArray<AccountChange> = yield* Fiber.join(seen)
      assert.deepStrictEqual(
        changes.map(change => [change.account, change.change]),
        [
          ['claude-a', 'added'],
          ['claude-a', 'updated'],
          ['claude-a', 'updated'],
          ['claude-a', 'removed'],
        ],
      )
    }),
  )

  it.live("signals a page's view when an account is disabled or removed, so it reads again without a poll", () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel()
      yield* kernel.invoke(accountsAdd, { id: 'codex-a', kind: 'codex', displayName: 'Codex A' })
      const signals = yield* Queue.unbounded<void>()
      yield* Effect.forkScoped(
        Stream.runForEach(changeSignals({ watch: [accountsWatch.id] }), () => Queue.offer(signals, undefined)).pipe(
          Effect.provideService(KernelClient, pageClient(kernel)),
        ),
      )
      // The page's subscription goes live some scheduler turns after it starts: the disable is written until it answers,
      // spaced past the 150 ms a burst settles in.
      yield* Effect.raceFirst(Queue.take(signals), kernel.invoke(accountsDisable, { account: 'codex-a' }).pipe(Effect.repeat(Schedule.spaced('250 millis'))))
      const before = (yield* kernel.invoke(accountsList, {})).length
      yield* Queue.clear(signals)
      yield* kernel.invoke(accountsRemove, { account: 'codex-a', confirm: true })
      yield* Queue.take(signals)
      assert.deepStrictEqual([before, (yield* kernel.invoke(accountsList, {})).length], [1, 0])
    }),
  )
})
