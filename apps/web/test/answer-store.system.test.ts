import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, Option, Schedule, Schema } from 'effect'
import { framesOf } from '@notrecode/transport/frames'
import { callsOf, openSession, platform } from '@notrecode/web-testing'

/**
 * The page keeps its catalogs' answers in Cache Storage (`notrecode-answers-v1`), so a reload or a second tab reads them with the
 * etag it holds and the server answers `NotModified` with no body. What a store on the device may never hold: a field
 * named like a credential, or the transport token.
 */
const answerCacheName = 'notrecode-answers-v1'
const catalogs = ['ui.contributions', 'ui.operations', 'plugins.list', 'tools.list']
const bootCatalogs = ['ui.contributions', 'ui.operations']
const tabKept = ['threads.list', 'threads.facts']
const notOnDevice = [...tabKept, 'onboarding.status']
const credentialField = /(token|secret|password|passwd|apikey|api_?key|credential|private_?key|oauth|access_?token|refresh_?token|cookie)$/iu

const StoredEntry = Schema.Struct({ url: Schema.String, body: Schema.String })
const decodeEntries = Schema.decodeUnknownSync(Schema.Array(StoredEntry))

const storedEntries = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(async name => {
      const cache = await caches.open(name)
      return Promise.all((await cache.keys()).map(async request => ({ url: request.url, body: (await (await cache.match(request))?.text()) ?? '' })))
    }, answerCacheName),
  ).pipe(Effect.map(decodeEntries))

const decodeStored = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))

const isJsonObject = Schema.is(Schema.JsonObject)

const fieldNames = (value: Schema.Json): ReadonlyArray<string> =>
  Array.isArray(value) ? value.flatMap(fieldNames) : isJsonObject(value) ? Object.entries(value).flatMap(([key, inner]) => [key, ...fieldNames(inner)]) : []

// The contracts entry maps operation ids (`server.ownerToken` names an operation, it holds none) to fingerprints.
const StoredContracts = Schema.Struct({ value: Schema.Record(Schema.String, Schema.String.check(Schema.isPattern(/^[0-9a-f]{16}$/u))) })
const isStoredContracts = Schema.is(StoredContracts)

const WireFrame = Schema.Struct({ _tag: Schema.String, id: Schema.optional(Schema.String), operation: Schema.optional(Schema.String) })
const decodeFrame = Schema.decodeUnknownOption(Schema.fromJsonString(WireFrame))

describe('answer store', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a reload reads the catalogs NotModified from answers that hold no credential',
      () =>
        Effect.gen(function* () {
          const { open, invoke } = yield* openSession(JSON.stringify([]))
          const addThread = (title: string) =>
            Effect.gen(function* () {
              const { id } = Schema.decodeUnknownSync(Schema.Struct({ id: Schema.String }))(yield* invoke('threads.create', { title }))
              yield* invoke('messages.send', { thread: id, parts: [{ _tag: 'Text', text: title }] })

              return id
            })
          yield* addThread('A thread with facts')
          const first = yield* open({ name: 'desktop', width: 1280, height: 800 })
          const token = yield* Effect.promise(() => first.locator('meta[name="notrecode-token"]').getAttribute('content'))
          assert.isNotNull(token, 'the dev page carries the transport token (the no-token check would prove nothing without it)')
          // Polled through `evaluate`, which awaits the page's promise; `waitForFunction` takes a pending one as truthy.
          const entries = yield* storedEntries(first).pipe(
            Effect.repeat({
              schedule: Schedule.spaced('200 millis'),
              until: stored => bootCatalogs.every(operation => stored.some(entry => decodeURIComponent(entry.url).includes(`\n${operation}\n`))),
            }),
            Effect.timeout('60 seconds'),
          )
          for (const entry of entries) {
            const stored = decodeStored(entry.body)
            if (decodeURIComponent(entry.url).endsWith('\u0000contracts')) {
              assert.isTrue(isStoredContracts(stored), `${decodeURIComponent(entry.url)} holds only operation fingerprints`)
              continue
            }
            assert.deepStrictEqual(
              fieldNames(stored).filter(name => credentialField.test(name)),
              [],
              `${decodeURIComponent(entry.url)} holds a credential field`,
            )
            assert.notInclude(entry.body, token ?? 'no token', `${decodeURIComponent(entry.url)} holds the transport token`)
          }

          const sent = new Map<string, string>()
          const answered = new Map<string, string>()
          // The dev session gives each page its own context, so a reload stands in for a second tab: both read the same origin's Cache Storage.
          first.on('websocket', socket => {
            socket.on('framesent', frame => {
              for (const call of callsOf(frame.payload)) {
                const decoded = decodeFrame(call)
                if (Option.isSome(decoded) && decoded.value.id !== undefined && decoded.value.operation !== undefined)
                  sent.set(decoded.value.id, decoded.value.operation)
              }
            })
            socket.on('framereceived', frame => {
              // One message may carry several frames.
              for (const text of framesOf(String(frame.payload))) {
                const decoded = decodeFrame(text)
                if (Option.isSome(decoded) && decoded.value.id !== undefined) answered.set(decoded.value.id, decoded.value._tag)
              }
            })
          })
          yield* Effect.promise(() => first.reload())
          yield* Effect.promise(() => first.locator('#connection[data-status="connected"]').waitFor({ state: 'attached', timeout: 0 }))
          yield* Effect.promise(() => first.waitForLoadState('networkidle'))

          const catalogAnswers = [...sent].filter(([, operation]) => catalogs.includes(operation)).map(([id, operation]) => `${operation} ${answered.get(id)}`)
          assert.include(catalogAnswers, 'ui.contributions NotModified', `the reloaded page's catalog reads: ${catalogAnswers.join(', ')}`)
          assert.deepStrictEqual(
            catalogAnswers.filter(answer => answer.endsWith(' Result')),
            [],
            'a catalog the first tab stored came back whole after the reload',
          )

          // The tab hands its thread lists to the page it loads next, once this one has them.
          const listAnswers = () =>
            [...sent].filter(([, operation]) => tabKept.includes(operation)).map(([id, operation]) => `${operation} ${answered.get(id)}`)
          const listsAnswered = Effect.sync(listAnswers).pipe(
            Effect.repeat({
              schedule: Schedule.spaced('100 millis'),
              until: answers => tabKept.every(operation => answers.some(answer => answer === `${operation} Result` || answer === `${operation} NotModified`)),
            }),
            Effect.timeout('30 seconds'),
          )
          yield* listsAnswered
          sent.clear()
          answered.clear()
          yield* Effect.promise(() => first.reload())
          const reloadedLists = yield* listsAnswered
          for (const operation of tabKept)
            assert.include(reloadedLists, `${operation} NotModified`, `the reloaded page's list reads: ${reloadedLists.join(', ')}`)
          assert.isNull(yield* Effect.promise(() => first.evaluate(() => sessionStorage.getItem('notrecode.tab-answers'))), 'taken once')

          // Leave before the change so the old document cannot refresh its held answers through a subscription.
          const url = first.url()
          yield* Effect.promise(() => first.goto('about:blank'))
          const added = yield* addThread('Arrived while away')
          sent.clear()
          answered.clear()
          yield* Effect.promise(() => first.goto(url))
          const changed = yield* listsAnswered
          for (const operation of tabKept) assert.include(changed, `${operation} Result`, changed.join(', '))
          yield* Effect.promise(() => first.locator(`#threads li[data-thread="${added}"]`).first().waitFor({ state: 'visible' }))

          // Their answers name threads, and a setup check may read a secret: none of them is in the device's lasting store.
          const onDevice = (yield* storedEntries(first)).map(entry => decodeURIComponent(entry.url))
          assert.deepStrictEqual(
            onDevice.filter(key => notOnDevice.some(operation => key.includes(`\n${operation}\n`))),
            [],
            'an answer kept for this page or tab only reached the device',
          )
        }),
      { timeout: 180_000 },
    )
  })
})
