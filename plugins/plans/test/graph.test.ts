import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel, type KernelShape, withInvocation } from '@notrecode/kernel'
import type { CheckDefinition } from '@notrecode/project-checks/contracts'
import { messagesList, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Path, type Scope } from 'effect'
import { SqlClient } from 'effect/sql'
import { type PlanDefinition, plansGet, plansStart, type Step } from '../src/index.ts'
import { alice, session } from './harness.ts'

/**
 * The plan's graph: a step that declares `needs` starts only once every step it needs has proved itself, and steps
 * that need nothing of each other are free to run. The diamond (A → B, A → C, B/C → D) is written with D first, so
 * declaration order alone cannot pass these tests: only the edges can.
 */

const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped()
  return { root, home: path.join(root, 'plans.db') }
})

const scenario = (
  title: string,
  body: (kernel: KernelShape) => Effect.Effect<void, unknown, Kernel | SqlClient.SqlClient | Scope.Scope>,
  checks: ReadonlyArray<CheckDefinition>,
) =>
  it.effect(
    title,
    () =>
      Effect.gen(function* () {
        const { root, home } = yield* scratch
        yield* session({ home, checks: { root, definitions: checks }, use: Effect.flatMap(Kernel, kernel => body(kernel)) })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    20_000,
  )

const threadOf = (kernel: KernelShape, title: string) => kernel.invoke(threadsCreate, { title }).pipe(withInvocation(alice))

/** A step that says it ran by posting one marker, so a test reads the real order the engine ran it in. */
const marked = (key: string, check: string, needs?: ReadonlyArray<string>): Step => {
  const step: Step = {
    key,
    title: `Step ${key}`,
    run: [
      {
        _tag: 'Invoke',
        operation: 'messages.send',
        input: { thread: '{{plan.thread}}', parts: [{ _tag: 'Text', text: `${key} ran` }] },
      },
    ],
    condition: { _tag: 'Checks', checks: [check] },
  }
  return needs === undefined ? step : { ...step, needs }
}

/** The markers the steps posted, in the order the thread holds them. */
const markersOf = (kernel: KernelShape, threadId: string) =>
  kernel.invoke(messagesList, { thread: threadId, limit: 50 }).pipe(
    withInvocation(alice),
    Effect.map(page =>
      page.messages.flatMap(message =>
        message.parts.flatMap(part =>
          part._tag === 'Text' && 'text' in part && typeof part.text === 'string' && part.text.endsWith(' ran') ? [part.text] : [],
        ),
      ),
    ),
  )

describe('a plan is a graph of steps', () => {
  scenario(
    'runs a diamond A → B, A → C, B/C → D in edge order, whatever order the steps are declared in',
    kernel =>
      Effect.gen(function* () {
        const thread = yield* threadOf(kernel, 'the diamond')
        const plan: PlanDefinition = {
          title: 'A diamond',
          steps: [marked('d', 'green', ['b', 'c']), marked('b', 'green', ['a']), marked('c', 'green', ['a']), marked('a', 'green')],
        }
        const started = yield* kernel.invoke(plansStart, { threadId: thread.id, plan }).pipe(withInvocation(alice))
        assert.strictEqual(started.state, 'completed', 'every check passes, so the whole diamond completes')

        assert.deepStrictEqual(
          yield* markersOf(kernel, thread.id),
          ['a ran', 'b ran', 'c ran', 'd ran'],
          'D came first in the declaration and still ran last: its predecessors had to pass first',
        )
      }),
    [{ id: 'green', command: 'true' }],
  )

  scenario(
    'keeps a dependent step from running when a predecessor’s check never passes',
    kernel =>
      Effect.gen(function* () {
        const thread = yield* threadOf(kernel, 'the diamond B fails')
        const plan: PlanDefinition = {
          title: 'A diamond whose B fails',
          steps: [
            marked('d', 'green', ['b', 'c']),
            // One round, so the failing check parks B on its cap instead of spending the default twenty.
            { ...marked('b', 'red', ['a']), loop: { maxRounds: 1 } },
            marked('c', 'green', ['a']),
            marked('a', 'green'),
          ],
        }
        const started = yield* kernel.invoke(plansStart, { threadId: thread.id, plan }).pipe(withInvocation(alice))
        assert.strictEqual(started.state, 'waiting', 'a step that never proves itself holds the plan: it does not fail it')

        const ran = yield* markersOf(kernel, thread.id)
        assert.include(ran, 'a ran', 'A proved itself before either dependent started')
        assert.include(ran, 'b ran', 'B tried its round before its check failed')
        assert.notInclude(ran, 'd ran', 'D waits on B’s check, which never passed')

        const read = yield* kernel.invoke(plansGet, { id: started.id }).pipe(withInvocation(alice))
        assert.deepStrictEqual(
          read.steps.map(entry => [entry.key, entry.state]),
          [
            ['d', 'pending'],
            ['b', 'waiting'],
            ['c', 'pending'],
            ['a', 'done'],
          ],
          'one at a time: the parked B also holds its independent sibling C, and D reads as never started',
        )
      }),
    [
      { id: 'green', command: 'true' },
      // Not required: a green-only step skips it, and a skipped check never proves a step (project-checks keeps `done`
      // honest about the checks this plan did not run).
      { id: 'red', command: 'false', required: false },
    ],
  )

  scenario(
    'refuses a graph whose edge names no step of the plan, and one that loops back on itself',
    kernel =>
      Effect.gen(function* () {
        const thread = yield* threadOf(kernel, 'a graph that cannot run')
        const unknown: PlanDefinition = { title: 'Unknown edge', steps: [marked('a', 'green'), marked('b', 'green', ['ghost'])] }
        const refusedUnknown = yield* Effect.flip(kernel.invoke(plansStart, { threadId: thread.id, plan: unknown }).pipe(withInvocation(alice)))
        assert.strictEqual(refusedUnknown._tag, 'PlansRefused')
        assert.include(refusedUnknown.message, 'ghost')

        const cycle: PlanDefinition = {
          title: 'A cycle',
          steps: [marked('a', 'green', ['b']), marked('b', 'green', ['a'])],
        }
        const refusedCycle = yield* Effect.flip(kernel.invoke(plansStart, { threadId: thread.id, plan: cycle }).pipe(withInvocation(alice)))
        assert.strictEqual(refusedCycle._tag, 'PlansRefused')
        assert.include(refusedCycle.message, 'cycle')
      }),
    [{ id: 'green', command: 'true' }],
  )
})
