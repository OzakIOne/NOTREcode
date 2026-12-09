import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { uiContributions } from '@maocode/runtime-contracts/ui'
import { layoutPlugin } from '@maocode/docklayout/plugin'
import { makeKernel } from '@maocode/kernel'
import { makeServerClientsPlugin } from '@maocode/server-clients'
import { SqlitePlatform } from '@maocode/storage-sqlite'
import { Effect, Layer } from 'effect'

/**
 * The `server-clients` web surface the plugin contributes: the status-bar chip (`statusbar.items`) and the Clients
 * panel, both Effect UI modules (drawn against the real plugin in `clients-ui.test.ts`).
 */

const database = Layer.mergeAll(SqlitePlatform.node({ filename: ':memory:' }), NodeServices.layer)

describe('server clients web surface', () => {
  it.live('contributes the chip to statusbar.items and a Clients panel kind that can repeat', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([layoutPlugin(), makeServerClientsPlugin()])
      const entries = yield* kernel.invoke(uiContributions, {})
      const summary = entries.flatMap(entry =>
        entry._tag === 'ToolView' ||
        entry._tag === 'ComposerCommand' ||
        entry._tag === 'PageCommand' ||
        entry._tag === 'SettingsSection' ||
        entry._tag === 'MentionSource' ||
        entry._tag === 'Theme' ||
        entry._tag === 'MenuItem' ||
        entry._tag === 'PathOpener' ||
        entry._tag === 'CodeBlockAction' ||
        entry._tag === 'StatusItem' ||
        entry._tag === 'ContextCard' ||
        entry._tag === 'PaletteScope' ||
        entry._tag === 'SettingControl' ||
        entry._tag === 'RowKind' ||
        entry._tag === 'ApprovalView'
          ? []
          : entry._tag === 'SlotItem'
            ? { _tag: entry._tag, plugin: entry.plugin, slot: entry.slot, id: entry.id }
            : { _tag: entry._tag, plugin: entry.plugin, id: entry.id, title: entry.title, multiple: entry.multiple },
      )
      assert.deepInclude(summary, { _tag: 'SlotItem', plugin: 'server-clients', slot: 'statusbar.items', id: 'server-clients.remote' })
      assert.deepInclude(summary, { _tag: 'PanelKind', plugin: 'server-clients', id: 'server-clients.clients', title: 'Clients', multiple: true })
      for (const entry of entries) assert.deepNestedInclude(entry, { 'source._tag': 'Module' }, `${entry.id} is an Effect UI module`)
      // The rail counts the unread "new device" notices the server already sends the owner's inbox, like Tailscale's
      // admin flags a machine nobody approved yet; opening the panel marks them read (clients-ui.test.ts).
      const clients = entries.find(entry => entry._tag === 'PanelKind' && entry.id === 'server-clients.clients')
      assert.deepStrictEqual(clients?._tag === 'PanelKind' ? clients.badge : undefined, {
        operation: 'inbox.list',
        input: { kind: 'server-clients.new', limit: 100 },
        field: 'items',
        watch: 'inbox.watch',
        tone: 'accent',
      })
    }).pipe(Effect.provide(database)),
  )
})
