import { assert, it } from '@effect/vitest'
import { Effect, FileSystem, Schema } from 'effect'
import { openSession, platform, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'

const artifacts = `${import.meta.dirname}/../artifacts`
const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

it.layer(platform, { excludeTestServices: true })(it => {
  it.effect(
    'only my bubbles follow the accent in both themes and can go back to grey',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        yield* fs.makeDirectory(`${artifacts}/message-tint`, { recursive: true })
        const { openAt, paths, invoke } = yield* openSession('[]', { artifacts })
        const author = { id: 'Maya', kind: 'human', installation: null }
        const at = Date.UTC(2026, 11, 27, 10)
        const document = {
          format: 'notrecode.threads.export',
          version: 1,
          exportedAt: at,
          thread: {
            id: 'release',
            title: 'Release notes',
            project: null,
            createdBy: author,
            createdAt: at,
            updatedAt: at,
            archivedAt: null,
            forkedFrom: null,
            importedFrom: null,
          },
          messages: [
            {
              id: 'opening',
              thread: 'release',
              seq: 1,
              parts: [{ _tag: 'Text', text: 'What should go first in the release notes?' }],
              author,
              onBehalfOf: null,
              correlationId: 'opening',
              at,
            },
          ],
        }
        const { id } = Schema.decodeUnknownSync(Schema.Struct({ id: Schema.String }))(yield* invoke('threads.import', { document, asNew: true }))
        const send = (text: string) => invoke('messages.send', { thread: id, parts: [{ _tag: 'Text', text }] })
        yield* send('Can we lead with the new search shortcuts?')
        yield* send('Include the keyboard shortcut for opening a thread, too.')
        for (const mode of ['light', 'dark'] as const) {
          yield* invoke('config.set', { key: 'web.theme', value: { mode, name: 'default' } })
          for (const viewport of viewports) {
            const others: Array<string> = []
            const colors: Array<string> = []
            for (const tint of [false, true]) {
              yield* invoke('config.set', { key: 'web.tintOwnMessages', value: tint })
              const page = yield* openAt({ ...viewport, colorScheme: mode }, `/?panel=p1&view=thread&thread=${id}`)
              const bubble = '#messages [data-part="message-bubble"]:has-text("Include the keyboard")'
              yield* seeVisible(page, bubble, 20_000)
              yield* seeVisible(page, '#messages [data-part="author-face"]', 20_000)
              yield* seeVisible(page, viewport.name === 'desktop' ? 'button:has-text("scripted/")' : 'button:has-text("default")', 20_000)
              yield* Effect.promise(() => page.evaluate(() => globalThis.document.fonts.ready.then(() => undefined)))
              yield* paths.shoot(page, `message-tint/${viewport.name}-${mode}-${tint ? 'after' : 'before'}.png`)
              const other = '#messages [data-part="message-bubble"]:has-text("What should go first")'
              others.push(yield* Effect.promise(() => page.locator(other).evaluate(el => getComputedStyle(el).backgroundColor)))
              colors.push(yield* Effect.promise(() => page.locator(bubble).evaluate(el => getComputedStyle(el).backgroundColor)))
              yield* Effect.promise(() => page.close())
            }
            assert.deepStrictEqual(others, [colors[0], colors[0]])
            assert.notStrictEqual(colors[0], colors[1])
            if (mode === 'dark') {
              assert.strictEqual(colors[1], 'rgb(20, 54, 67)')
            }
          }
        }
      }).pipe(Effect.scoped),
    // One scratch server and eight fresh pages.
    180_000,
  )
})
