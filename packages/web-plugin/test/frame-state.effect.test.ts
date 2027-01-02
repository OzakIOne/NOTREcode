import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema, Stream } from 'effect'
import { KernelClient } from '../src/client.ts'
import { openFrameState } from '../src/frame-state.ts'

/**
 * A plugin's sandboxed panel keeps its values in a shared panel its own plugin declared, of the thread it is open for
 * (plans/work/pages-that-remember.md, slice 6). Each refusal reaches no panel and draws one line that says what to do.
 */

const board = {
  kind: 'board',
  plugin: 'graph',
  writers: 'people',
  limits: { keys: 1_000, valueBytes: 16_000, totalBytes: 256_000 },
  startsFrom: null,
  whenThreadGoes: 'removed',
  personal: false,
  reads: null,
  secret: false,
}

/** A client whose only answer is the list of shared panel kinds; anything else it is asked fails the test. */
const listing = (kinds: ReadonlyArray<unknown>): KernelClient['Service'] => ({
  participant: { id: 'local', kind: 'human' },
  invoke: operation =>
    operation.id === 'sharedPanels.kinds' ? Effect.orDie(Schema.decodeUnknownEffect(operation.output)(kinds)) : Effect.die(`no ${operation.id} in this test`),
  invokeById: operation => Effect.die(`no ${operation} in this test`),
  stream: operation => Stream.die(`no ${operation.id} in this test`),
  generations: Stream.empty,
  status: Stream.empty,
  nextAttempt: Stream.empty,
  retryNow: Effect.void,
  protocol: Effect.succeed(2),
  backlog: Effect.succeed({ streams: 0, queued: 0 }),
})

const lineOf = (at: Parameters<typeof openFrameState>[0], kinds: ReadonlyArray<unknown> = [board]) =>
  openFrameState(at).pipe(
    Effect.flatMap(state => Stream.runHead(state.notice)),
    Effect.map(line => (line._tag === 'Some' ? line.value : null)),
    Effect.provideService(KernelClient, listing(kinds)),
    Effect.scoped,
  )

describe('a plugin panel that keeps its values in a shared panel', () => {
  it.effect('opened from no thread keeps nothing and says where to open it', () =>
    Effect.gen(function* () {
      assert.strictEqual(
        yield* lineOf({ thread: undefined, kind: 'board', id: 'main', plugin: 'graph' }),
        'Changes here are not saved: this panel keeps its values in a thread. Open it from a thread.',
      )
    }),
  )

  it.effect('naming a kind nobody declares keeps nothing and names the plugin to turn on', () =>
    Effect.gen(function* () {
      assert.strictEqual(
        yield* lineOf({ thread: 't1', kind: 'board', id: 'main', plugin: 'graph' }, []),
        'Changes here are not saved: no plugin declares the shared panel board. Turn graph on again, or ask its author to declare it.',
      )
    }),
  )

  it.effect('naming a kind another plugin declared keeps nothing in it', () =>
    Effect.gen(function* () {
      assert.strictEqual(
        yield* lineOf({ thread: 't1', kind: 'board', id: 'main', plugin: 'sketch' }),
        'Changes here are not saved: the shared panel board belongs to graph. Ask the author of sketch to declare a kind of its own.',
      )
    }),
  )
})
