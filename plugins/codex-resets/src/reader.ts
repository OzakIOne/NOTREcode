import { Clock, Effect, Option, SynchronizedRef } from 'effect'
import { HttpClient, HttpClientRequest } from 'effect/http'
import { ResetStatus } from './status.ts'

interface Snapshot {
  readonly data: ReturnType<typeof ResetStatus.decode>['data']
  readonly checkedAt: number
  readonly etag: string | undefined
}

interface Cache {
  readonly retryAt: number
  readonly last: Snapshot | null
  readonly stale: boolean
  readonly missed: number
}

export const makeReader = Effect.gen(function* () {
  const cache = yield* SynchronizedRef.make<Cache>({ retryAt: 0, last: null, stale: true, missed: 0 })

  return (pollMinutes: number) =>
    SynchronizedRef.updateAndGetEffect(cache, previous =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        if (now < previous.retryAt) return previous
        const retryAt = now + Math.max(30, pollMinutes) * 60000
        const last = previous.last
        const result = yield* Effect.gen(function* () {
          const request = HttpClientRequest.get('https://codex-resets.com/api/v1/status').pipe(
            HttpClientRequest.setHeaders({
              'user-agent': 'ResetReader/1',
              accept: 'application/json',
              ...(last?.etag ? { 'if-none-match': last.etag } : {}),
            }),
          )
          const response = yield* HttpClient.execute(request)
          if (response.status === 304 && last) return { ...last, checkedAt: now }
          if (response.status !== 200) return yield* Effect.fail('unavailable')
          const body = yield* response.json
          const data = yield* Effect.try(() => ResetStatus.decode(body).data)

          return { data, checkedAt: now, etag: response.headers.etag }
        }).pipe(Effect.timeout('10 seconds'), Effect.withSpan('codex-resets fetch'), Effect.option)

        return { retryAt, last: Option.getOrElse(result, () => last), stale: Option.isNone(result), missed: Option.isNone(result) ? previous.missed + 1 : 0 }
      }),
    )
})
