import { agentRun } from '@notrecode/agent-loop/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { SettingsRehearsal } from '@notrecode/runtime-contracts/settings-rehearsal'
import { contributeUi } from '@notrecode/runtime-contracts/ui'
import { migrate } from '@notrecode/storage'
import { Effect } from 'effect'
import { SqlClient } from 'effect/sql'
import { agentsEnable, agentsEvents, agentsRemove, agentsSave, agentsTemplates, agentsThreads, operations } from './contracts.ts'
import { makeDirectory } from './directory.ts'
import { exposures } from './exposures.ts'
import type { AgentsOptions } from './options.ts'
import { makeStore, migrations } from './store.ts'
import { agentsPanel, agentsSettingsLink } from './ui-metadata.ts'

/**
 * The agent directory, ported from `@dshfiles/agents` (MIT): saved agents as identities (a handle, a name, a glyph and a
 * colour) with a brief, a model, a reasoning effort and a tool preset, and the record of what each one did. The agents
 * live in the loop's configuration (`agent-loop.agents`), which this plugin writes; its own SQLite tables hold the
 * threads each agent ran in and its history. `agents.templates` lists the roles an agent can be created from, with the
 * routes this install can call. The Agents panel is its island (`./ui/agents`).
 */
export const agentsPlugin = (options: AgentsOptions = {}) =>
  definePlugin({
    id: 'agents',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'agents', migrations })

      const directory = makeDirectory(makeStore(sql), options)
      const settings = yield* SettingsRehearsal.store

      return [
        contribute(agentsSave).admit({ name: 'person-settings', guard: input => SettingsRehearsal.verdict(settings, directory.save(input)) }),
        contribute(agentsEnable).admit({ name: 'person-settings', guard: input => SettingsRehearsal.verdict(settings, directory.enable(input)) }),
        contribute(agentsRemove).admit({ name: 'person-settings', guard: input => SettingsRehearsal.verdict(settings, directory.remove(input)) }),
        contribute(agentsSave).impl({ name: 'config', strength: 'default', run: directory.save }),
        contribute(agentsEnable).impl({ name: 'config', strength: 'default', run: directory.enable }),
        contribute(agentsRemove).impl({ name: 'config', strength: 'default', run: directory.remove }),
        contribute(agentsThreads).impl({ name: 'sqlite', strength: 'default', run: directory.threads }),
        contribute(agentsEvents).impl({ name: 'sqlite', strength: 'default', run: directory.events }),
        contribute(agentsTemplates).impl({ name: 'builtin', strength: 'default', run: () => directory.templates }),
        // Every turn an agent starts adds its thread to that agent's list before `agent.run` answers, so the Threads tab
        // a caller opens next has it; a record that fails is logged and never fails the turn.
        whenLoaded(
          contribute(agentRun).finalize({
            name: 'agents-threads',
            map: (output, input) =>
              output.started
                ? directory.turnStarted(input).pipe(
                    Effect.catchCause(cause => Effect.logWarning('the agent directory did not record a thread', cause)),
                    Effect.as(output),
                  )
                : Effect.succeed(output),
          }),
        ),
        exposures,
        contributeUi({ plugin: 'agents', entries: [agentsPanel, agentsSettingsLink] }),
      ]
    }),
  })
