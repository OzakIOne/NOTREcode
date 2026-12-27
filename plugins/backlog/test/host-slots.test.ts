import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Clock, Effect, type Scope } from 'effect'
import { backlogClaim, backlogCreate, backlogGet, backlogStart, backlogUpdate, type Item } from '../src/contracts.ts'
import { as, initRepo, scratch, session, scriptedRoute } from './harness.ts'

/**
 * Per-host attempt slots (`backlog.slots`): a `backlog.start` on a host already running its cap waits, named with the
 * items holding the slots, and a start on another host is unaffected. A host that is not listed has no cap.
 */

const live = <A, E>(name: string, body: () => Effect.Effect<A, E, Scope.Scope | NodeServices.NodeServices>) =>
  it.live(name, () => Effect.scoped(Effect.provide(body(), NodeServices.layer)), 20_000) // boots the local runtime, a real jj repo and an agent turn

const linksOf = (item: Item) => item.links.map(link => `${link.type}:${link.relation}:${link.target}`)

/** A live clock whose wall-clock reading is `at`, with everything else — nanos and sleep — on the real clock. */
const frozenAt = (live: Clock.Clock, at: number): Clock.Clock => ({
  currentTimeMillis: Effect.succeed(at),
  currentTimeMillisUnsafe: () => at,
  currentTimeNanos: live.currentTimeNanos,
  currentTimeNanosUnsafe: () => live.currentTimeNanosUnsafe(),
  monotonicTimeNanos: live.monotonicTimeNanos,
  monotonicTimeNanosUnsafe: () => live.monotonicTimeNanosUnsafe(),
  sleep: duration => live.sleep(duration),
})

/**
 * One clock reading for everything under `effect`: two starts at one clock time, which a real millisecond gives only
 * sometimes. Time still sleeps on the real clock, so a scripted turn keeps its own pace.
 */
const atOnce = <A, E, R>(at: number, effect: Effect.Effect<A, E, R>) =>
  Effect.flatMap(Clock.Clock, live => Effect.provideService(effect, Clock.Clock, frozenAt(live, at)))

describe('backlog host attempt slots', () => {
  live("a start over a host's slot cap is refused with the items holding it", () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const project = yield* initRepo(dirs.root)
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          backlog: { slots: { local: 1 } },
          // One turn: only the start on the other host gets to run.
          turns: [{ text: ['done'] }],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          // An attempt already running on `local`: doing, with an attempt thread and no host link, so it counts as local.
          const busy = yield* kernel.invoke(backlogCreate, { title: 'busy', status: 'doing' })
          yield* kernel.invoke(backlogUpdate, { id: busy.id, addLinks: [{ type: 'thread', target: 'th-busy', relation: 'attempt' }] })
          const second = yield* kernel.invoke(backlogCreate, { title: 'second' })

          const refused = yield* Effect.flip(kernel.invoke(backlogStart, { route: scriptedRoute, id: second.id, project }))
          assert.strictEqual(refused._tag, 'TransitionRefused', 'the one local slot is taken')
          if (refused._tag === 'TransitionRefused') {
            assert.include(refused.message, 'local runs 1 of 1')
            assert.include(refused.message, `b:${busy.id}`, 'the refusal names the item holding the slot')
          }

          const unclaimed = (yield* kernel.invoke(backlogGet, { id: second.id })).item
          assert.isNull(unclaimed.claim, 'a refused start leaves no claim behind')
          assert.strictEqual(unclaimed.status, second.status, 'and does not move the item')

          const started = yield* kernel.invoke(backlogStart, { route: scriptedRoute, id: second.id, project, host: 'wsl-box' })
          assert.includeMembers(linksOf(started.item), ['host:attempt:wsl-box'], 'the attempt records the host it counted against')
          assert.strictEqual(started.item.claim?.holder.kind, 'agent')
        }),
      )
    }),
  )

  // The reviewer's find: the slot of a start still preparing was keyed by its claim's clock reading, so two separate
  // starts in one millisecond were one slot, and the host took one more attempt than its cap.
  live('two starts claimed at one clock time hold two slots, and the next start waits', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const project = yield* initRepo(dirs.root)
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, backlog: { slots: { local: 2 } }, turns: [{ text: ['done'] }] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const first = yield* kernel.invoke(backlogCreate, { title: 'First', status: 'todo' })
          const second = yield* kernel.invoke(backlogCreate, { title: 'Second', status: 'todo' })
          const third = yield* kernel.invoke(backlogCreate, { title: 'Third', status: 'todo' })

          // One clock reading for the two reservations: each is a start that reserved `local` and is still preparing — a
          // live claim, the host it took, no thread yet — and both claim it in the same millisecond.
          yield* atOnce(
            1_000,
            Effect.gen(function* () {
              yield* Effect.forEach(
                [first.id, second.id],
                id =>
                  Effect.gen(function* () {
                    yield* kernel.invoke(backlogClaim, { id }).pipe(as({ id: 'agent:alice', kind: 'agent' }))
                    yield* kernel.invoke(backlogUpdate, { id, addLinks: [{ type: 'host', target: 'local', relation: 'attempt' }] })
                  }),
                { discard: true },
              )

              const refused = yield* Effect.flip(kernel.invoke(backlogStart, { id: third.id, project, route: scriptedRoute }))
              assert.strictEqual(refused._tag, 'TransitionRefused', 'local runs its two attempts, so the third waits')
              if (refused._tag === 'TransitionRefused') {
                assert.include(refused.message, 'local runs 2 of 2')
                assert.include(refused.message, `b:${first.id}`, 'the refusal names both items holding the slots')
                assert.include(refused.message, `b:${second.id}`)
              }
            }),
          )
        }),
      )
    }),
  )
})
