import { Kernel } from '@notrecode/kernel/kernel-service'
import { presetCallOperations } from '@notrecode/mcp/contracts/tools'
import { agentPresetsResolve, type PresetOverlay, ToolPolicy } from '@notrecode/runtime-contracts/tool-policy'
import { Effect, type Schema } from 'effect'
import { AgentLoopFailure } from './contracts.ts'
import { registered } from './registry.ts'
import type { ResolvedAgent } from './settings.ts'

/** The agent's operation ids its preset (if any) leaves it: the tools and catalog never grow, they only lose entries. */
const filterTools = (agent: ResolvedAgent, operationIds: ReadonlyArray<string>) => {
  const preset = agent.preset
  return preset === undefined ? operationIds : operationIds.filter(operationId => ToolPolicy.permits(preset.tools, operationId))
}

/**
 * The refusal the model reads when a rule of the agent's preset matches this call, or `undefined`: the reason and the
 * step that grants it, so the agent can tell its user instead of retrying.
 */
const refusal = (agent: ResolvedAgent, operationId: string, input: typeof Schema.Json.Type) => {
  const preset = agent.preset
  if (preset === undefined) return Effect.succeed(undefined)
  const listed = ToolPolicy.listRefusal({ preset, operationId, input, ownAgent: agent.participantId, operations: presetCallOperations })
  if (listed !== undefined) return Effect.succeed(listed)
  return ToolPolicy.ruleRefusal({ id: preset.id, tools: preset.tools }, operationId, input)
}

/**
 * The preset a thread's next turn runs with, when a presets plugin is loaded; `undefined` without one or without a
 * preset, so such a thread builds exactly the prompt and tools it did before presets existed. `agent` is the agent that
 * turn runs: the preset it names (`presetId`) applies where the thread chose none.
 */
const presetFor = (threadId: string, agent?: ResolvedAgent) => {
  const agentPreset = agent?.presetId
  return Effect.gen(function* () {
    if (!(yield* registered(agentPresetsResolve.id))) return undefined
    const kernel = yield* Kernel
    const resolution = yield* kernel.invoke(agentPresetsResolve, agentPreset === undefined ? { threadId } : { threadId, agentPreset })

    return resolution.preset ?? undefined
  }).pipe(
    Effect.catchTag('PresetResolveFailed', error => Effect.fail(new AgentLoopFailure({ message: error.message, hint: error.hint }))),
    Effect.withSpan('agent preset resolve', { attributes: { threadId } }),
  )
}

/**
 * The agent as a preset shapes it: the role prompt after the agent's own, approvals and the step cap only ever stricter,
 * the tool policy kept for `DeferredTools`. A preset cannot loosen what the agent's configuration set.
 */
const withPreset = (agent: ResolvedAgent, preset: PresetOverlay | undefined): ResolvedAgent =>
  preset === undefined
    ? agent
    : {
        ...agent,
        systemPrompt: preset.instructions.trim() === '' ? agent.systemPrompt : `${agent.systemPrompt}\n\n${preset.instructions}`,
        approvalMode: preset.approvals === 'ask' ? 'ask' : agent.approvalMode,
        maxSteps: preset.maxSteps === null ? agent.maxSteps : agent.maxSteps === undefined ? preset.maxSteps : Math.min(agent.maxSteps, preset.maxSteps),
        preset: { id: preset.id, tools: preset.tools },
      }

/** How a thread's agent reads once its preset is applied: the agent a turn sends, and the preset that shaped it. */
interface ThreadAgent {
  readonly agent: ResolvedAgent
  readonly preset: PresetOverlay | undefined
}

/**
 * The agent a thread's next turn runs and the preset it runs it under: the preset the thread chose, else the one that
 * agent names. `agent.tools`, `agent.context` and compaction read it here, so the tools and the prompt they report are
 * the ones a turn sends; `undefined` for a call that names no thread.
 */
const threadAgent = (input: { readonly agent: ResolvedAgent; readonly threadId: string | undefined }) =>
  input.threadId === undefined
    ? Effect.succeed<ThreadAgent>({ agent: input.agent, preset: undefined })
    : Effect.map(presetFor(input.threadId, input.agent), preset => ({ agent: withPreset(input.agent, preset), preset }))

/** How the agent loop reads and applies a thread's agent preset. */
export class AgentPresets {
  static readonly presetFor = presetFor
  static readonly threadAgent = threadAgent
  static readonly withPreset = withPreset
  static readonly filterTools = filterTools
  static readonly refusal = refusal
}
