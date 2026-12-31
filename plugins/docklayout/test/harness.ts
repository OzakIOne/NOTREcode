import * as NodeServices from '@effect/platform-node/NodeServices'
import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { temporaryDatabase } from '@notrecode/storage-test/database'
import { toolsExposed } from '@notrecode/runtime-contracts/exposure'
import { Effect, Layer } from 'effect'

/** A fresh SQLite file per test, with the Node platform services the plugin's setup and the tests use. */
export const services = Layer.provideMerge(temporaryDatabase('layout.db'), NodeServices.layer)

/** The `tools.exposed` base the mcp plugin provides, so `exposeTools` marks load without it. */
export const exposureBase = definePlugin({
  id: 'exposure-base',
  version: '1.0.0',
  operations: [toolsExposed],
  setup: Effect.succeed([contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })]),
})
