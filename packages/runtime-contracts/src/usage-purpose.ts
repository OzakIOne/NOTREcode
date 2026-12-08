import { Schema } from 'effect'

/**
 * Why a model call ran, on its own: the models contract names a request's purpose, and the page's
 * first load reads that contract, so it must not carry the usage operations along (`apps/web/test/bundle-budget.test.ts`).
 */

/**
 * Why a model call was made: an agent's own step, a compaction summary, a one-line turn summary, a keep-warm ping that
 * refreshes an idle thread's prompt cache, or another side call (a judge, a handoff, an advisor). Usage groups by it, so
 * a person sees where tokens went beyond the agent's turns.
 */
export const UsagePurpose = Schema.Literals(['agent', 'compaction', 'summary', 'cache-warm', 'other'])
export type UsagePurpose = typeof UsagePurpose.Type
