import type { ReasoningEffort } from '@notrecode/runtime-contracts/reasoning-effort'
import { RoutePick } from '@notrecode/runtime-contracts/route-pick'

/** The facts the block names. Each is optional: a fact nobody knows is left out, never guessed. */
export interface EnvironmentFacts {
  /** The model the turn runs (`claude-code/opus`, `anthropic/claude-opus-5-5`). */
  readonly model?: string | undefined
  /** The reasoning effort the turn asks the provider for. */
  readonly reasoningEffort?: ReasoningEffort | undefined
  /** The thread's workspace root, as the resolution answers it. */
  readonly workspace?: string | undefined
}

/** Everything before the first `/` (`claude-code/opus` → `claude-code`), or the whole id when it holds none. */
const namespaceOf = (model: string) => (model.includes('/') ? model.slice(0, model.indexOf('/')) : model)

/**
 * The CLI a built-in runtime's model runs on (`claude-code/opus` → `claude-code CLI`), and never an account's name, id,
 * address or profile folder. The CLI is all that is known when a prompt is assembled: one is signed in with its
 * provider's subscription or with an API key (`plugins/ai-accounts/src/drivers.ts` reads both a Codex `chatgpt` and an
 * `api-key` sign-in), and the turn's account is picked after this. Any other prefix is left out rather than guessed: an
 * `anthropic/…` id is served by an API key or by a CLI that takes `provider/model` pairs (OpenCode, pi).
 */
const cliOf = (model: string): string | undefined => {
  const namespace = namespaceOf(model)
  return RoutePick.ownsModelNamespace(namespace) ? `${namespace} CLI` : undefined
}

/**
 * The block every turn carries while `environment` is on: what an agent runs on, in at most five lines, so it can weigh
 * its own budget, delegation and model without asking. Built from the facts alone — no time, counter, quota or run id —
 * so two turns on the same model, effort and workspace send the same bytes and a provider cache still serves them.
 */
export const environmentBlock = (facts: EnvironmentFacts): string | null => {
  const cli = facts.model === undefined ? undefined : cliOf(facts.model)
  const lines = [
    facts.model === undefined ? undefined : `Model: ${facts.model}`,
    cli === undefined ? undefined : `Provider: ${cli}`,
    facts.reasoningEffort === undefined ? undefined : `Reasoning effort: ${facts.reasoningEffort}`,
    facts.workspace === undefined ? undefined : `Workspace: ${facts.workspace}`,
  ].filter((line): line is string => line !== undefined)

  return lines.length === 0 ? null : ['## Your environment', ...lines].join('\n')
}
