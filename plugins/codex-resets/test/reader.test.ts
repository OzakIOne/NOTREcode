import { expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { makeReader } from '../src/reader.ts'
import { ResetStatus } from '../src/status.ts'
import fixture from './status.json' with { type: 'json' }

it.effect('offline is unknown and a second read reuses the failed attempt', () =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const offline = HttpClient.mapRequest(client, HttpClientRequest.setUrl('http://127.0.0.1:0/'))
    const read = yield* makeReader
    const check = read(30).pipe(Effect.provideService(HttpClient.HttpClient, offline))
    const result = yield* check
    expect(result.stale).toBe(true)
    expect(result.last).toBeNull()
    expect(yield* check).toBe(result)
  }).pipe(Effect.provide(FetchHttpClient.layer)),
)

it('a forecast alone cannot lift a maximum', () => {
  const data = ResetStatus.decode({
    data: {
      ...fixture.data,
      scheduled_reset: null,
      active_watch: {
        level: 'strong',
        forecast_window: 'today',
        observed_at: fixture.data.latest_reset.announced_at,
        expires_at: fixture.data.scheduled_reset.scheduled_for,
        reset_chance_percent: 90,
        source: fixture.data.latest_reset.source,
        text: 'forecast',
      },
    },
  }).data
  expect(ResetStatus.liftsMaximum(data.scheduled_reset, Date.parse(fixture.data.scheduled_reset.scheduled_for) - 1, 12)).toBe(false)
})
