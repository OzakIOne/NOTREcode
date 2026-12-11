import { encodedOperation } from '@maocode/transport/client'
import { Duration, Effect, Option, Schema, Stream } from 'effect'
import { KernelClient } from './client.ts'

/** How long a burst of writes (a reorder, a refresh that records every account) settles before a view reads again. */
const settle = Duration.millis(150)

const SettingKey = Schema.Struct({ key: Schema.String })
const keyOf = Schema.decodeUnknownOption(SettingKey)

/**
 * When a view must read again: each event of the named `watch` subscriptions (`accounts.watch`, `threads.watch`…) and
 * each written setting whose key `settings` accepts (`config.changes`), settled into one signal per burst. A view that
 * draws stored state follows this instead of a timer, so a change saved anywhere (another panel, the CLI, an agent)
 * shows everywhere at once. A subscription the page cannot reach (its plugin off, the operation not exposed) is left
 * out: the others still signal, and with none the stream never emits.
 */
export const changeSignals = (input: {
  readonly watch?: ReadonlyArray<string> | undefined
  readonly settings?: ((key: string) => boolean) | undefined
}): Stream.Stream<void, never, KernelClient> =>
  Stream.unwrap(
    KernelClient.use(client => {
      const follow = (id: string) => client.stream(encodedOperation(id, 'subscription'), {}).pipe(Stream.catch(() => Stream.empty))
      const accepts = input.settings
      const settings =
        accepts === undefined ? [] : [follow('config.changes').pipe(Stream.filter(change => Option.exists(keyOf(change), decoded => accepts(decoded.key))))]
      const sources = [...(input.watch ?? []).map(follow), ...settings]
      return Effect.succeed(Stream.mergeAll(sources, { concurrency: 'unbounded' }).pipe(Stream.debounce(settle), Stream.as(undefined)))
    }),
  )
