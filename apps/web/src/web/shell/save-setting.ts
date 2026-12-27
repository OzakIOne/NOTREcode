import { pageSettings } from '@notrecode/web-plugin/page-settings'
import { toasts } from '@notrecode/web-plugin/toast'
import { Effect, type Schema } from 'effect'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'

/**
 * Writes one of the page's own settings (`config.set`); every open page follows the change back
 * (`shell-subscriptions.ts`). Answers whether it was saved: a refused write is a toast with what was `lost` and what to
 * do `next`. Loaded with the first press that saves something, not with the page.
 */
export const saveSetting = (input: {
  readonly client: typeof KernelClient.Service
  readonly key: string
  readonly value: Schema.Json
  readonly lost: string
  readonly next: string
}): Effect.Effect<boolean> =>
  pageSettings
    .of()
    .setInstallation({ key: input.key, value: input.value })
    .pipe(
      Effect.provideService(KernelClient, input.client),
      Effect.as(true),
      Effect.catch(error =>
        Effect.sync(() => {
          toasts.show({ message: `${input.lost}: ${describeError(error)} ${input.next} once the server answers.` })
          return false
        }),
      ),
    )
