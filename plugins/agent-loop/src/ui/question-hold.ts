import { Effect, Stream } from 'effect'
import { composerAnswers } from '@notrecode/web-plugin/composer-answers'

/**
 * The fold of the docked form, each time it or the form changes. Typing in the message box moves the same channel and says
 * nothing here: a single question's fold is its card's own, and a key pressed elsewhere must not open it again.
 */
export const lineFolds = (panel: string) =>
  composerAnswers.of(panel).changes.pipe(
    Stream.changesWith((left, right) => left.docked === right.docked && left.folded === right.folded),
    Stream.map(answer => answer.folded),
  )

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
