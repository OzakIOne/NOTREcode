import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { configSet } from '@notrecode/config/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { agent, human } from '@notrecode/kernel-test/invocation'
import { memoryNote, memorySearch } from '@notrecode/memory/contracts'
import type { ModelRequest } from '@notrecode/models/contracts'
import { agentPresetsResolve, type PresetOverlay } from '@notrecode/runtime-contracts/tool-policy'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, type Scope } from 'effect'
import { agentRun, agentTools } from '../src/index.ts'
import { scratch, session } from './harness.ts'

const model = 'scripted/default'

/** The commands a preset can take away; the orchestrator's keeps none of them. */
const shellTools = ['shell_run', 'shell_output', 'shell_kill']

/** An orchestrator's preset: it keeps the reading tools and never runs a command itself. */
const orchestratorPreset: PresetOverlay = {
  id: 'orchestrator',
  name: 'Orchestrator',
  instructions: 'Delegate; never run a command yourself.',
  model: null,
  tools: { allow: null, deny: ['shell.*'] },
  approvals: 'inherit',
  memory: 'own',
  maxSteps: null,
}

/**
 * The `agentPresets.resolve` seam: the preset the thread's agent names (`agentPreset`) applies where the thread chose
 * none, as the presets plugin resolves it. `asked` keeps every id the loop passed, so a caller that passes none is
 * visible in the failure.
 */
const presetSeam = (asked: Array<string | undefined>) =>
  definePlugin({
    id: 'fixture-agent-preset',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(agentPresetsResolve).impl({
        name: 'fixture',
        run: input => {
          asked.push(input.agentPreset)
          const named = input.agentPreset === orchestratorPreset.id
          return Effect.succeed({
            threadId: input.threadId ?? null,
            preset: named ? orchestratorPreset : null,
            selectedBy: named ? ('agent' as const) : ('none' as const),
            source: named ? ('home' as const) : null,
          })
        },
      }),
    ]),
  })

/** One orchestrator agent that names the preset, as the Agents panel saves it. */
const savedOrchestrator = { defaultModel: model, agents: [{ id: 'orchestrator', name: 'Orchestrator', model, preset: orchestratorPreset.id }] }

const live = <A, E>(name: string, test: () => Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>) =>
  // Boots the local runtime profile with the config built-in, whose `config.set` saves the thread's agent.
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), 30_000)

describe('the preset a thread’s saved agent names', () => {
  live('agent.tools lists the tools that thread’s next turn really gets, never the shell its preset hides', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const asked: Array<string | undefined> = []
      const requests: Array<ModelRequest> = []
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          config: true,
          plugins: [presetSeam(asked)],
          agentLoop: savedOrchestrator,
          turns: [
            request => {
              requests.push(request)
              return { text: ['done'] }
            },
          ],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'delegate' })
          yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'Plan the work.' }] })
          yield* kernel.invoke(configSet, { key: 'agent-loop.agent', value: 'orchestrator', scope: 'thread', thread: thread.id })

          const offered = yield* kernel.invoke(agentTools, { threadId: thread.id })
          const names = offered.alwaysLoaded.map(ref => ref.toolName)
          assert.include(names, 'fs_read', 'the orchestrator reads')
          for (const shell of shellTools) assert.notInclude(names, shell, 'the saved agent names a preset without the shell, so agent.tools must not list it')

          assert.strictEqual((yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })).state, 'completed')
          const offeredToTheTurn = (requests[0]?.tools ?? []).map(tool => tool.name)
          assert.include(offeredToTheTurn, 'fs_read', 'the turn the thread runs reads too, under the same preset')
          for (const shell of shellTools) assert.notInclude(offeredToTheTurn, shell, 'the turn the thread runs gets no shell either')
        }),
      )
      assert.include(asked, orchestratorPreset.id, "the loop asked the presets plugin for the agent's own preset")
    }),
  )

  live('an agent’s own memory search is scoped to the role its saved agent’s preset names', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const asked: Array<string | undefined> = []
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          config: true,
          memory: {},
          without: ['reviews'],
          plugins: [presetSeam(asked)],
          agentLoop: savedOrchestrator,
          turns: [],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'role notes' })
          yield* kernel.invoke(configSet, { key: 'agent-loop.agent', value: 'orchestrator', scope: 'thread', thread: thread.id })
          const as = withInvocation(human('local', { scope: { thread: thread.id }, correlationId: 'role-notes' }))
          // Both notes answer the query; the reviewer's repeats every term, so it ranks first on its own and only the
          // preset's role boost can put the orchestrator's note above it.
          yield* kernel.invoke(memoryNote, { scope: 'role:orchestrator', kind: 'feedback', text: 'Role lesson: push the plan to the executor.' }).pipe(as)
          yield* kernel
            .invoke(memoryNote, {
              scope: 'role:reviewer',
              kind: 'feedback',
              text: 'Role lesson: push the plan to the executor. Push plan executor role lesson push plan executor.',
            })
            .pipe(as)
          // The agent's own recall names no role; the loop fills it from the preset its thread's agent names.
          const recall = withInvocation(
            agent('agent:orchestrator', { onBehalfOf: human('local').participant, scope: { thread: thread.id }, correlationId: 'recall' }),
          )
          const found = yield* kernel.invoke(memorySearch, { query: 'push the plan to the executor' }).pipe(recall)
          const own = found.filter(hit => hit.note.scope.startsWith('role:')).map(hit => hit.note.scope)
          assert.isAbove(own.length, 1, 'the search stays global: both role notes are found')
          assert.strictEqual(own[0], 'role:orchestrator', "the saved agent's own-memory preset ranks its role first")
        }),
      )
      assert.include(asked, orchestratorPreset.id, "the search asked the presets plugin for the agent's own preset")
    }),
  )
})
