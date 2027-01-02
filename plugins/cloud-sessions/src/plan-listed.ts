import type { CloudProvider } from './contracts.ts'

/** Plans the provider's own page lists or excludes. Anything else, a new plan name included, stays unknown. */
export const planListed = (provider: CloudProvider, plan: string | null): 'yes' | 'no' | 'unknown' => {
  const name = plan?.toLowerCase() ?? ''
  if (provider === 'codex') return /^(?:free|go)$/u.test(name) ? 'no' : /^(?:plus|pro|business|enterprise|edu)/u.test(name) ? 'yes' : 'unknown'
  // Claude Enterprise depends on the person's seat, which nothing here can read.
  return name === 'free' ? 'no' : /^(?:pro|max|ultra|team)/u.test(name) ? 'yes' : 'unknown'
}
