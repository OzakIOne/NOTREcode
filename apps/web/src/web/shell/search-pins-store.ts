import { Command } from '@effect/ui'
import { SearchPin } from '@notrecode/runtime-contracts/search-pin'
import { pageCode } from '@notrecode/web-plugin/page-part'
import { Effect, Schema } from 'effect'
import { KernelClient } from '../kernel-client.ts'
import { ShellMessage } from './shell-model.ts'

/**
 * Writes `web.searchPins` (`config.set`); every open page follows the change back (`shell-subscriptions.ts`). A refused
 * write puts the pins back as they were and says what to do.
 */
export class SaveSearchPins extends Command.Service<SaveSearchPins>()('shell/SaveSearchPins', {
  args: { pins: Schema.Array(SearchPin), before: Schema.Array(SearchPin) },
  success: ShellMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ pins, before }) =>
        pageCode(() => import('./save-setting.ts')).pipe(
          Effect.flatMap(({ saveSetting }) =>
            saveSetting({ client, key: 'web.searchPins', value: [...pins], lost: 'The pinned results were not saved', next: 'Pin it again' }),
          ),
          // The page follows the setting back: an answer that put these pins again would undo a press made meanwhile.
          Effect.map(saved => (saved ? ShellMessage.MovedFocus() : ShellMessage.ReceivedSearchPins({ pins: before }))),
        )
    }),
  )
}
