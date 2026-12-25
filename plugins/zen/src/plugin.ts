import { definePlugin } from '@notrecode/kernel/plugin'
import { contributeUi } from '@notrecode/runtime-contracts/ui'
import { Effect } from 'effect'
import { zenUiEntries } from './ui-metadata.ts'

/**
 * The Zen mobile UI plugin: a phone-only (`<= 767 px`) composable chrome whose tabs (`zen.tabs`), new-thread setup
 * controls (`zen.thread.start`), thread header actions (`zen.thread.header`) and settings extensions (`zen.settings`)
 * are all standard replaceable slot contributions.
 */
export const zenPlugin = () =>
  definePlugin({
    id: 'zen',
    version: '0.1.0',
    setup: Effect.succeed([contributeUi({ plugin: 'zen', entries: zenUiEntries })]),
  })
