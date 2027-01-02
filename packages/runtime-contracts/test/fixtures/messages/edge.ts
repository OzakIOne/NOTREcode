import { report } from './report.ts'

/**
 * The fixture bundled once for both edge runtimes: workerd serves its `fetch`, and a page loads the same file as a module
 * and calls that same `fetch`. One entry and one code path, because the claim is that these two runtimes run the same
 * code — a second bundle, or a second export for the page to call, would let them drift apart while the test still
 * passed.
 *
 * `version` is the runtime's own user-agent string, so a failure names the engine it happened in.
 */
const answer = () => ({ version: navigator.userAgent, report: report() })

export default {
  fetch: () => new Response(JSON.stringify(answer()), { headers: { 'content-type': 'application/json' } }),
}
