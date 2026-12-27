import { Command } from '@effect/ui'
import { pageCode } from '@notrecode/web-plugin/page-part'
import { Effect, Schema } from 'effect'
import { KernelClient } from '../kernel-client.ts'
import { QuickAction } from './quick-actions.ts'
import { ShellMessage } from './shell-model.ts'

/**
 * Writes `web.quickActions` (`config.set`); every open page follows the change back (`shell-subscriptions.ts`). A
 * failure is a toast saying what to do.
 */
export class SaveQuickActions extends Command.Service<SaveQuickActions>()('shell/SaveQuickActions', {
  args: { actions: Schema.Array(QuickAction) },
  success: ShellMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ actions }) =>
        pageCode(() => import('./save-setting.ts')).pipe(
          Effect.flatMap(({ saveSetting }) =>
            saveSetting({ client, key: 'web.quickActions', value: [...actions], lost: 'The quick action was not saved', next: 'Add it again' }),
          ),
          Effect.as(ShellMessage.MovedFocus()),
        )
    }),
  )
}
