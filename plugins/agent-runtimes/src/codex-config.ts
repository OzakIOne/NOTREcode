import type { ExternalReasoningEffort, McpGatewayServer } from '@maocode/agent-runtime-contracts'

/** A TOML key or a TOML basic string: a JSON string literal is both, quoting only what needs it. */
const tomlKey = (key: string) => (/^[A-Za-z0-9_-]+$/u.test(key) ? key : JSON.stringify(key))

/** Codex's `-c mcp_servers.<name>.…` overrides, TOML values: the server for this run only, never the user's config.toml. */
const codexGatewayArgs = (gateway: McpGatewayServer | null | undefined) => {
  if (gateway == null) return []
  const prefix = `mcp_servers.${gateway.name}`
  const env = Object.entries(gateway.env).map(([key, value]) => `${tomlKey(key)} = ${JSON.stringify(value)}`)
  return [
    '-c',
    `${prefix}.command=${JSON.stringify(gateway.command)}`,
    '-c',
    `${prefix}.args=${JSON.stringify(gateway.args)}`,
    ...(env.length === 0 ? [] : ['-c', `${prefix}.env={ ${env.join(', ')} }`]),
  ]
}

/**
 * The `-c` overrides a Codex turn runs with, the same for `codex exec` and `codex app-server` (both read root-level
 * overrides): maocode's MCP server for this run and the turn's reasoning effort.
 */
export const codexConfigArgs = (input: {
  readonly gateway: McpGatewayServer | null | undefined
  readonly effort: ExternalReasoningEffort | null | undefined
  /** The brief of the turn's agent profile: Codex's `developer_instructions`, a TOML string (JSON's quoting is valid TOML). */
  readonly instructions?: string | null | undefined
}) => [
  ...codexGatewayArgs(input.gateway),
  ...(input.effort == null ? [] : ['-c', `model_reasoning_effort=${JSON.stringify(input.effort)}`]),
  ...(input.instructions == null || input.instructions === '' ? [] : ['-c', `developer_instructions=${JSON.stringify(input.instructions)}`]),
]
