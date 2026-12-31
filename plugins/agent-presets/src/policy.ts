import type { PresetOverlay, PresetToolPolicy } from '@notrecode/runtime-contracts/tool-policy'
import type { AgentPreset, ToolPolicy } from './contracts.ts'

const policyOf = (tools: ToolPolicy | undefined): PresetToolPolicy =>
  tools === undefined || tools === 'inherit' ? { allow: null, deny: [] } : { allow: tools.allow ?? null, deny: tools.deny ?? [], rules: tools.rules ?? [] }

/** What the agent loop applies: the preset with its defaults filled. */
const overlayOf = (preset: AgentPreset): PresetOverlay => ({
  id: preset.id,
  name: preset.name,
  instructions: preset.instructions,
  model: preset.model ?? null,
  tools: policyOf(preset.tools),
  approvals: preset.approvals ?? 'inherit',
  memory: preset.memory ?? 'shared',
  maxSteps: preset.budget?.maxSteps ?? null,
})

/** True when every operation `inner` matches is matched by `outer` (`prefix.*` covers ids and narrower prefixes). */
const covers = (outer: string, inner: string) => {
  if (outer === inner) return true
  if (!outer.endsWith('.*')) return false
  const prefix = outer.slice(0, -1)
  return inner.startsWith(prefix)
}

/**
 * Why switching from `current` to `next` would loosen the agent, or `undefined` when it would not. Checked
 * syntactically and conservatively: an allow list must stay inside the current one, every current deny and call rule
 * must stay, the approvals must not change, the step cap must not rise. A thread without a preset has the loosest policy, so only the
 * approvals and the step cap can make a switch from it looser.
 */
const loosening = (current: PresetOverlay | null, next: PresetOverlay | null): string | undefined => {
  const loosest: Pick<PresetOverlay, 'tools' | 'approvals' | 'maxSteps'> = { tools: { allow: null, deny: [] }, approvals: 'inherit', maxSteps: null }
  const from = current ?? loosest
  const to = next ?? loosest
  if (from.approvals !== to.approvals) return `it changes approvals from ${from.approvals} to ${to.approvals}`
  const allowFrom = from.tools.allow
  const allowTo = to.tools.allow
  if (allowFrom !== null) {
    if (allowTo === null) return 'it allows every tool where the current preset allows a list'
    const wider = allowTo.filter(pattern => !allowFrom.some(outer => covers(outer, pattern)))
    if (wider.length > 0) return `it allows ${wider.join(', ')} beyond the current preset`
  }
  const dropped = from.tools.deny.filter(pattern => !to.tools.deny.some(outer => covers(outer, pattern)))
  if (dropped.length > 0) return `it no longer denies ${dropped.join(', ')}`
  const kept = to.tools.rules ?? []
  const lifted = (from.tools.rules ?? []).filter(
    rule => !kept.some(next => next.tool === rule.tool && next.match === rule.match && next.unlessPath === rule.unlessPath),
  )
  if (lifted.length > 0) return `it no longer refuses ${lifted.map(rule => `${rule.tool} (${rule.reason})`).join(', ')}`
  if (from.maxSteps !== null && (to.maxSteps === null || to.maxSteps > from.maxSteps))
    return `it raises the step cap from ${from.maxSteps} to ${to.maxSteps ?? 'the agent default'}`
  return undefined
}

export class PresetPolicy {
  static readonly overlayOf = overlayOf
  static readonly loosening = loosening
}
