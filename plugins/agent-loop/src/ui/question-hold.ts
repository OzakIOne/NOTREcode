import { Effect, Stream } from 'effect'
import { composerAnswers } from '@notrecode/web-plugin/composer-answers'

/**
 * What a card holds over its thread's box while a form of several is docked there: the channel reads it as data, and the
 * fold ends with its form. Released when the stream is interrupted.
 */
export const holdLine = (options: { readonly panel: string; readonly key: string }) => {
  const channel = composerAnswers.of(options.panel)
  return Stream.unwrap(
    Effect.acquireRelease(
      Effect.sync(() => {
        const previous = channel.current()
        const fresh = previous.docked !== options.key
        channel.publish({ ...previous, docked: options.key, ...(fresh ? { folded: false } : {}) })
      }),
      () =>
        Effect.sync(() => {
          if (channel.current().docked !== options.key) return
          channel.publish({ ...channel.current(), docked: '', folded: false })
        }),
    ).pipe(Effect.as(Stream.never)),
  )
}
