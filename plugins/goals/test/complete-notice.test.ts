import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import type { NotificationEvent } from '@notrecode/runtime-contracts/notifications'
import { personGateStandIn } from '@notrecode/runtime-contracts/person-only-testing'
import { threadsCreate } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Ref } from 'effect'
import { goalsComplete, goalsCreate, goalsPause } from '../src/index.ts'
import { agentIn, session } from './harness.ts'

/**
 * The owner is told of a completion by their agent in full access only when a person's step was needed for it: a goal
 * any agent may complete tells nobody, a paused one does.
 */
describe('completing a goal in full access', () => {
  // 20 s: a whole local runtime on a scratch home.
  it.live(
    'tells the owner only when their agent completed a goal only a person could',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-goals-notice-' })
        const kept = yield* Ref.make<ReadonlyArray<NotificationEvent>>([])
        yield* session({
          home,
          script: () => ({ text: ['working'] }),
          plugins: [personGateStandIn(true, event => Ref.update(kept, notices => [...notices, event]))],
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const open = yield* kernel.invoke(threadsCreate, { title: 'any agent completes' })
            yield* kernel.invoke(goalsCreate, { threadId: open.id, objective: 'Ship the parser fix.', start: false })
            yield* kernel
              .invoke(goalsComplete, { threadId: open.id, evidence: 'the parser suite passes on this branch' })
              .pipe(withInvocation(agentIn(open.id)))
            assert.deepStrictEqual(yield* Ref.get(kept), [], 'a goal any agent may complete tells nobody')

            const paused = yield* kernel.invoke(threadsCreate, { title: 'person paused' })
            yield* kernel.invoke(goalsCreate, { threadId: paused.id, objective: 'Wait for the person.', start: false })
            yield* kernel.invoke(goalsPause, { threadId: paused.id, reason: 'I want to look first' })
            const completed = yield* kernel
              .invoke(goalsComplete, { threadId: paused.id, evidence: 'everything is finished, see the land log' })
              .pipe(withInvocation(agentIn(paused.id)))
            assert.strictEqual(completed.phase, 'complete')
            assert.deepStrictEqual(
              (yield* Ref.get(kept)).map(notice => notice.kind),
              ['person-gate.acted'],
            )
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    20_000,
  )
})
