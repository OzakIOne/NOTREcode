import { Schema } from 'effect'

/**
 * The supervisor/sidecar wire: one JSON object per line over the child's stdin and stdout. Every frame is decoded with
 * this Schema on both sides, so a sidecar that answers something else fails as a refusal instead of reaching a caller as
 * data.
 *
 * This module imports `effect` and nothing of NOTREcode's own: the child imports it too, and a child runs before any
 * kernel exists. The operation contracts (src/contracts.ts) build on these shapes.
 */
export const BrowserNode = Schema.Struct({ ref: Schema.String, role: Schema.String, name: Schema.String })
export const BrowserConsoleEntry = Schema.Struct({ kind: Schema.String, text: Schema.String })
export const BrowserNetworkEntry = Schema.Struct({ url: Schema.String, method: Schema.String, status: Schema.Int })

export const SidecarBody = Schema.Union([
  Schema.Struct({ method: Schema.Literal('navigate'), url: Schema.String }),
  Schema.Struct({ method: Schema.Literal('click'), ref: Schema.String }),
  Schema.Struct({ method: Schema.Literal('fill'), ref: Schema.String, value: Schema.String }),
  Schema.Struct({ method: Schema.Literal('snapshot') }),
  Schema.Struct({ method: Schema.Literal('screenshot') }),
  Schema.Struct({ method: Schema.Literal('console') }),
  Schema.Struct({ method: Schema.Literal('network') }),
  Schema.Struct({ method: Schema.Literal('close') }),
])
export type SidecarBody = typeof SidecarBody.Type

export const SidecarRequest = Schema.Union([
  Schema.Struct({ id: Schema.Int, method: Schema.Literal('navigate'), url: Schema.String }),
  Schema.Struct({ id: Schema.Int, method: Schema.Literal('click'), ref: Schema.String }),
  Schema.Struct({ id: Schema.Int, method: Schema.Literal('fill'), ref: Schema.String, value: Schema.String }),
  Schema.Struct({ id: Schema.Int, method: Schema.Literals(['snapshot', 'screenshot', 'console', 'network', 'close']) }),
])
export type SidecarRequest = typeof SidecarRequest.Type

export const SidecarReply = Schema.Union([
  Schema.Struct({ id: Schema.Int, ok: Schema.Literal(true), value: Schema.Unknown }),
  /** `hint`: the step that repairs it, when the sidecar knows the cause better than its supervisor. */
  Schema.Struct({ id: Schema.Int, ok: Schema.Literal(false), error: Schema.String, hint: Schema.optional(Schema.String) }),
])
export type SidecarReply = typeof SidecarReply.Type

/** What the sidecar's own answers decode to, checked again at the operation contract's boundary. */
export const SidecarSnapshot = Schema.Struct({
  generation: Schema.Int,
  url: Schema.String,
  title: Schema.String,
  nodes: Schema.Array(BrowserNode),
})
export const SidecarConsole = Schema.Array(BrowserConsoleEntry)
export const SidecarNetwork = Schema.Array(BrowserNetworkEntry)
export const SidecarScreenshot = Schema.Struct({ base64: Schema.String })
