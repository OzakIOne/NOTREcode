import * as NodeServices from '@effect/platform-node/NodeServices'
import { defaultAgentCatalog, defaultTools } from '@notrecode/agent-loop/settings'
import { capabilityBuiltins } from '@notrecode/capability-builtins/builtins'
import { type Capability, serverCapabilities } from '@notrecode/capability-builtins'
import { withConfigBuiltin } from '@notrecode/config/builtin'
import type { ScriptedStep } from '@notrecode/models'
import { pluginManagerBuiltin } from '@notrecode/plugin-manager/builtin'
import { builtinPlugins, type BuiltinPlugin } from '@notrecode/runtime'

/** The tools the dev agent may call besides the real ones: the demo plugin's (`demo.write` has an `ask` guard) and its goal tools. */
const demoAgentTools: ReadonlyArray<string> = ['demo.write', 'demo.notify', 'goals.get', 'goals.create', 'goals.complete', 'goals.block', 'goals.extend']

/**
 * The dev app's one agent: every operation a `notre serve` agent starts with (`defaultTools`: the file and shell tools),
 * so a scripted turn drives the real tool path instead of being refused as an unknown tool, plus the demo plugin's for
 * the approval card. Its catalog is `notre serve`'s, behind `tools_search`: naming `tools` alone leaves an agent with no
 * catalog, so a scratch instance could never show a plugin's tool call (a whiteboard drawing) the way a real server does.
 * An operation whose plugin is off (no `--project`: no fs or shell) is filtered out of the model call.
 */
export const devAgent = () => ({
  id: 'default',
  tools: [...defaultTools, ...demoAgentTools],
  deferredTools: defaultAgentCatalog,
})

export interface WebProfileOptions {
  readonly scriptedTurns: ReadonlyArray<ScriptedStep> | undefined
  /** The project root the file and shell tools resolve in; without one they do not load. */
  readonly project: string | null
  /** Load the test-only offline demo model (`NOTRECODE_OFFLINE_MODEL=1`). */
  readonly offlineModel?: boolean
}

/**
 * The capabilities the dev app turns on: the ones every server profile does (`notre serve`'s, so the CLI and a scratch
 * page agree on what is enabled), plus the page's own: Settings › Past sessions reads and imports the other harnesses'
 * sessions through `sessions.*`, and Settings › AI accounts calls `ai-accounts.*`. A project is required by the entries
 * that read one, so a run without `--project` loads the rest only.
 */
const webCapabilities: ReadonlySet<Capability> = new Set([...serverCapabilities, 'ai-accounts', 'sessions'])

/**
 * The kernel built-ins the web app needs: the runtime's own (threads, runs, usage, decisions), the capability built-ins
 * the CLI declares (one shared list in `@notrecode/capability-builtins`), and the dev app's default agent. The dev entry
 * passes the demo tool plugin as an extra base plugin; every capability is reached through the same operations the CLI
 * and agents use.
 */
export const webBuiltins = (options: WebProfileOptions): ReadonlyArray<BuiltinPlugin> =>
  withConfigBuiltin([
    ...builtinPlugins,
    pluginManagerBuiltin,
    ...capabilityBuiltins({
      project: options.project,
      platform: NodeServices.layer,
      enabled: webCapabilities,
      scriptedTurns: options.scriptedTurns,
      offlineModel: options.offlineModel === true,
      // The scripted provider lists both ids the dev UI switches a thread's model between; a turn that names none
      // starts on the first, which the agent-loop entry resolves.
      scriptedModelIds: ['default', 'alt'],
      agentLoop: { agents: [devAgent()] },
    }),
  ])
