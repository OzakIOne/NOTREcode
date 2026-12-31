import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentContext } from '@notrecode/agent-loop'
import { scratch, session } from '@notrecode/agent-loop-test/harness'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { human as asHuman } from '@notrecode/kernel-test/invocation'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, type Scope } from 'effect'
import { goalsCreate } from '../src/contracts.ts'

const model = 'scripted/default'

/** The case boots a runtime with its SQLite files through `session`: about 1 s alone, more on a loaded machine. */
const kernelBoot = 15_000

const live = <A, E>(name: string, test: () => Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), timeout)

const startThread = (text: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const thread = yield* kernel.invoke(threadsCreate, { title: 'task' })
    yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text }] })

    return thread.id
  })

const human = (threadId: string) => withInvocation(asHuman('local', { scope: { thread: threadId }, correlationId: `note-${threadId}` }))

describe('goal tools in an agent’s prompt', () => {
  live(
    'goal tools stay deferred, except goals.complete and goals.block on a thread whose goal is active',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            agentLoop: { defaultModel: model, agents: [{ id: 'default', tools: ['fs.read'], deferredTools: ['goals.*'], deferred: 'always' }] },
            turns: [],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const plain = yield* startThread('no goal here')
            const working = yield* startThread('ship the feature')
            yield* kernel.invoke(goalsCreate, { threadId: working, objective: 'Ship the feature with tests.', start: false }).pipe(human(working))
            const names = (threadId: string) => Effect.map(kernel.invoke(agentContext, { threadId }), context => context.tools.map(tool => tool.name))
            assert.deepStrictEqual(yield* names(plain), ['fs_read', 'tools_search'])
            assert.deepStrictEqual(yield* names(working), ['fs_read', 'goals_complete', 'goals_block', 'tools_search'])
          }),
        )
      }),
    kernelBoot,
  )
})
