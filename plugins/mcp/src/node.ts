import * as NodeHttpClient from '@effect/platform-node/NodeHttpClient'

/**
 * The HTTP client `notre mcp serve` forwards its client's calls through on Node. A tool call may take minutes
 * (`agent.delegate` starts a batch, a workspace setup runs), and the Fetch client's undici stops waiting for response
 * headers after 300 s: that aborted a long call mid-start and its client read "Internal error" (2026-12-20, b:w9q5).
 * Node's own client leaves the timeout to the caller's Effect timeout.
 */
export const nodeHttpClientLayer = NodeHttpClient.layerNodeHttp
