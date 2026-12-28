import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, type Scope } from 'effect'
import { missingJournalMessages } from '../src/missing-journal-messages.ts'
import { scratch, session } from './harness.ts'

const live = <A, E>(name: string, test: () => Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), 20_000)

describe('resuming a run against a changed thread', () => {
  live('names only the journal seqs the thread no longer holds', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, agentLoop: { defaultModel: 'scripted/default' }, turns: [] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'journal check' })
          yield* Effect.forEach(
            Array.from({ length: 512 }, (_, index) => index),
            index => kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: String(index) }] }),
          )
          let rows = 0
          const missing = yield* missingJournalMessages([1, 512, null, undefined, 0, 900], query =>
            kernel.invoke(messagesList, { thread: thread.id, ...query }).pipe(
              Effect.tap(page =>
                Effect.sync(() => {
                  rows += page.messages.length
                }),
              ),
            ),
          )
          assert.deepStrictEqual(missing, [900])
          assert.strictEqual(rows, 2)
        }),
      )
    }),
  )
})
