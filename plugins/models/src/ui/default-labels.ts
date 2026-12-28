import type { EffectiveModelDefaults } from '@notrecode/runtime-contracts/model-defaults'
import { Efforts } from '@notrecode/runtime-contracts/reasoning-effort'

const brands = new Map([
  ['openai', 'OpenAI'],
  ['anthropic', 'Anthropic'],
  ['claude-code', 'Claude Code'],
  ['opencode', 'OpenCode'],
])
export class DefaultLabels {
  static providerName = (id: string) => brands.get(id) ?? id.charAt(0).toUpperCase() + id.slice(1)
  static tokenCount = (n: number) => (n % 1000 === 0 ? `${n / 1000}k` : n.toLocaleString('en-US'))

  static sourceLines = (value: typeof EffectiveModelDefaults.Type, provider: string, label = DefaultLabels.providerName(provider)) => {
    const name = (source: string) => (source === provider ? label : source)
    return [
      value.effort ? `${Efforts.label(value.effort)} effort, from ${name(value.effortSource)}` : '',
      value.contextCap ? `${DefaultLabels.tokenCount(value.contextCap)} context, from ${name(value.contextSource)}` : '',
    ].filter(Boolean)
  }
}
