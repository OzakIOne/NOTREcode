import type { IntegrationPhases } from './contracts.ts'

/** A duration measures the landing attempt. It cannot prove the remote moved. */
export const landingSummary = (phases: IntegrationPhases, pushBase: boolean) => {
  const action = pushBase ? 'landing with push enabled' : 'local landing, no push'
  const landing = phases.push === undefined ? 'landing time unavailable' : `${phases.push}ms ${action}`

  return `${phases.queued ?? 0}ms queued, ${phases.rebase ?? 0}ms rebase, ${Object.keys(phases.gates ?? {}).length} gates, ${landing}`
}
