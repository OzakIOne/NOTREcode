import type { ExternalProtocol } from '@notrecode/agent-runtime-contracts/protocol'
import { runtimeHome } from '@notrecode/runtime-contracts/profile'
import { Effect } from 'effect'
import { CliLedger } from './cli-ledger.ts'
import { PlainChatRoot } from './mcp-gateway.ts'
import { externalAgentPlugin } from './plugin.ts'

/** Let a plugin register its own local CLI with the same process ledger and private chat directories as the built-ins. */
export const localAgentPlugin = (protocol: ExternalProtocol, description: string) => {
  const plugin = externalAgentPlugin({ id: protocol.id, protocol: protocol.id, description }, { protocols: [protocol] })
  return {
    ...plugin,
    setup: Effect.flatMap(runtimeHome, home =>
      plugin.setup.pipe(Effect.provideService(CliLedger, { home }), Effect.provideService(PlainChatRoot, home + '/chats')),
    ),
  }
}
