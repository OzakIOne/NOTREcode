import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { memorySearch } from '@notrecode/memory/contracts'
import { Effect, Option } from 'effect'
import { contextInjectionContributions } from '../context-injection.ts'
import { AgentPresets } from '../presets.ts'
import { ThreadSettings } from '../thread-settings.ts'
import type { ContributionDomain } from './sources.ts'

/**
 * What enters a thread's prompt: the context injection seams (one step's reminder, one persisted snapshot), and the
 * preset's own memory role when an agent recalls its role's notes first.
 */
export const contextDomain: ContributionDomain = {
  file: 'context.ts',
  order: 10,
  build: sources =>
    Effect.succeed([
      ...contextInjectionContributions,
      // An agent running an `own`-memory preset recalls its own role's notes first when it did not name a role itself.
      whenLoaded(
        contribute(memorySearch).prepare({
          name: 'preset-role',
          map: input =>
            Effect.gen(function* () {
              if (input.role !== undefined) return input
              const invocation = yield* CurrentInvocation
              const threadId = invocation.scope.thread
              // A person searching memory names the role themselves; only the agent's own recall is scoped by its preset.
              if (threadId === undefined || invocation.participant.kind !== 'agent') return input
              // The preset the thread's next turn runs under, the one its saved agent names. A broken preset or a saved
              // agent that is gone must not break a search: the ranking then falls back to every note.
              const preset = yield* Effect.gen(function* () {
                const overrides = yield* ThreadSettings.overrides(threadId, ['agent'])
                const named = yield* sources.settings.agent(Option.getOrUndefined(overrides.agent))

                return (yield* AgentPresets.threadAgent({ agent: named, threadId })).preset
              }).pipe(Effect.orElseSucceed(() => undefined))

              return preset?.memory === 'own' ? { ...input, role: preset.id } : input
            }),
        }),
      ),
    ]),
}
