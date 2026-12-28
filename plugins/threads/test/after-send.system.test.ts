import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Console, Effect, FileSystem, Path, Schedule, Schema } from 'effect'
import { fill, openSession, platform, press, seeGone, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * What a thread does after a send (owner 2026-12-27: "sending a message shouldnt scroll to the message sent; i wanna keep
 * my scroll position"), in the real app at 1280 and 390 px. One turn takes a send, a queued message and a steer, then
 * streams long answers, while every frame notes where the line being read sits:
 *
 * - `Stay where I am`: that line never moves, a little above the newest message or so far above that it is not loaded.
 * - `Go to my message`: a send goes to it from both places, and a steer does too.
 * - A reader at the newest message follows the answer with either.
 *
 * `NOTRECODE_SCREENSHOTS=1` writes `plugins/threads/artifacts/after-send/{stay,go}-{near,far,end}-{desktop,phone}.png`.
 */

const artifacts = `${import.meta.dirname}/../artifacts`

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const scenes = [
  { setting: 'stay', place: 'near' },
  { setting: 'stay', place: 'far' },
  { setting: 'stay', place: 'end' },
  { setting: 'go', place: 'near' },
  { setting: 'go', place: 'far' },
] as const

/** More messages than the page keeps, so the top of the thread is read without the newest ones. */
const rows = 400
const human = { id: 'local', kind: 'human', installation: null } as const
const agent = { id: 'agent', kind: 'agent', installation: null } as const
const start = Date.UTC(2026, 11, 23, 9)

const exported = (id: string) => ({
  format: 'notrecode.threads.export',
  version: 1,
  exportedAt: start,
  thread: {
    id,
    title: 'Release notes',
    project: null,
    createdBy: human,
    createdAt: start,
    updatedAt: start + rows * 60_000,
    archivedAt: null,
    forkedFrom: null,
    importedFrom: null,
  },
  messages: Array.from({ length: rows }, (_, index) => ({
    id: `${id}-${index + 1}`,
    thread: id,
    seq: index + 1,
    parts: [{ _tag: 'Text', text: `Row ${index + 1}. The release notes of this week.\n\nWhat changed, and why it matters.` }],
    author: index % 2 === 0 ? human : agent,
    onBehalfOf: null,
    correlationId: `${id}-${index + 1}`,
    at: start + index * 60_000,
  })),
})

const Imported = Schema.Struct({ id: Schema.String })

const row = (index: number) => `#messages [data-message-id]:has-text("Row ${index}.")`
const stop = 'button[aria-label^="Stop"]'
const queued = '[data-part="queue"] [data-part="queue-header"]'

const frames = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(async () => {
      for (let index = 0; index < 8; index += 1) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    }),
  )

/** Moves the reversed scroll box, whose end is 0. */
const scrollBy = (page: Page, by: number) =>
  Effect.promise(() =>
    page.evaluate(distance => {
      document.querySelector('[id^="thread-scroll"]')?.scrollBy({ top: distance, behavior: 'instant' })
    }, by),
  ).pipe(Effect.andThen(frames(page)))

/** Up to the first message: each arrival at the top reads one page more. */
const toTop = (page: Page) =>
  Effect.promise(() =>
    page.waitForFunction(
      () => {
        const box = document.querySelector('[id^="thread-scroll"]')
        if (box === null) return false
        box.scrollTop = -1_000_000
        const text = Array.from(document.querySelectorAll('#messages [data-message-id]'), node => node.textContent ?? '')
        return text.some(said => said.includes('Row 1.')) && !text.some(said => said.includes('Row 400.'))
      },
      undefined,
      { timeout: 30_000 },
    ),
  ).pipe(Effect.andThen(frames(page)))

declare global {
  interface Window {
    afterSend?: { step: string; readonly moves: Record<string, number>; done: boolean }
  }
}

/** Notes, at every frame, how far the line in the middle of the pane is from where it was: the largest distance of each step. */
const watchLine = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const box = document.querySelector('[id^="thread-scroll"]')
      if (box === null) throw new Error('no thread')
      const pane = box.getBoundingClientRect()
      const middle = pane.top + pane.height / 2
      const read = Array.from(document.querySelectorAll<HTMLElement>('#messages [data-message-id]')).find(node => node.getBoundingClientRect().bottom > middle)
      const id = read?.dataset['messageId']
      if (read === undefined || id === undefined) throw new Error('no line in the middle of the pane')
      const from = read.getBoundingClientRect().top
      const watch: NonNullable<Window['afterSend']> = { step: 'send', moves: {}, done: false }
      window.afterSend = watch
      // Read right after the frame is painted: what the page puts back before that, nobody sees.
      const painted = new MessageChannel()
      const next = () => requestAnimationFrame(() => painted.port2.postMessage(null))
      const look = () => {
        if (watch.done) return
        const now = document.querySelector(`#messages [data-message-id="${CSS.escape(id)}"]`)
        const moved = now === null ? 99_999 : Math.round(Math.abs(now.getBoundingClientRect().top - from))
        watch.moves[watch.step] = Math.max(watch.moves[watch.step] ?? 0, moved)
        next()
      }
      painted.port1.onmessage = look
      next()
    }),
  )

const step = (page: Page, name: string) =>
  Effect.promise(() =>
    page.evaluate(next => {
      if (window.afterSend !== undefined) window.afterSend.step = next
    }, name),
  )

const lineMoves = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      if (window.afterSend !== undefined) window.afterSend.done = true
      return window.afterSend?.moves ?? {}
    }),
  )

/** How far above the newest message the pane is, once it had the time to go there. */
const above = (page: Page) =>
  Effect.promise(() => page.evaluate(() => Math.round(Math.abs(document.querySelector('[id^="thread-scroll"]')?.scrollTop ?? Number.NaN))))

const reachesEnd = (page: Page) =>
  Effect.promise(() =>
    page
      .waitForFunction(() => Math.abs(document.querySelector('[id^="thread-scroll"]')?.scrollTop ?? 99) <= 1, undefined, { timeout: 5_000 })
      .then(
        () => true,
        () => false,
      ),
  )

const answer = (name: string) => ({
  text: Array.from({ length: 40 }, (_, line) => `${name}, line ${line + 1}.\n\n`),
})

describe('web: what a thread does after a send', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect.each(viewports)(
      '$name: stays on the line being read, or goes to the message, as the setting says',
      viewport =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const gates = yield* fs.makeTempDirectoryScoped({ prefix: 'after-send-' })
          const gateOf = (scene: (typeof scenes)[number]) => path.join(gates, `${scene.setting}-${scene.place}`)
          const holds = (gate: string) => [
            {
              name: 'shell_run',
              params: { command: `while [ ! -e ${gate} ] && [ -d ${path.dirname(gate)} ]; do sleep 0.05; done`, description: 'Run the test suite' },
            },
          ]
          const script = scenes.flatMap(scene => [
            // The steer ends this command; the next one holds the turn halfway through its answer until the test read the page.
            { toolCalls: holds(path.join(gates, 'never')) },
            { ...answer('First half'), toolCalls: holds(gateOf(scene)) },
            answer('Second half'),
            answer('Queued answer'),
          ])
          yield* fs.makeDirectory(`${artifacts}/after-send`, { recursive: true })
          const { openAt, paths, pageErrors, invoke } = yield* openSession(JSON.stringify(script), { artifacts })
          yield* invoke('config.set', { key: 'agent-loop.agents', value: [{ id: 'default', tools: ['shell.run'] }] })
          yield* invoke('config.set', { key: 'approvals.mode', value: 'full-access' })
          yield* invoke('config.set', { key: 'tools.shellDetachAfterMs', value: 0 })

          const faults: Array<string> = []
          for (const scene of scenes) {
            const name = `${scene.setting}-${scene.place}`
            const check = (what: string, holds: boolean) => {
              if (!holds) faults.push(`${name}: ${what}`)
            }
            yield* invoke('config.set', { key: 'web.afterSend', value: scene.setting })
            const { id } = Schema.decodeUnknownSync(Imported)(yield* invoke('threads.import', { document: exported(name), asNew: true }))
            // An imported thread has no folder, and a command runs in one.
            yield* invoke('threads.setProject', { thread: id, project: gates })
            const stored = (text: string) =>
              invoke('messages.list', { thread: id, order: 'desc', limit: 10 }).pipe(
                Effect.repeat({ schedule: Schedule.spaced('100 millis'), until: found => JSON.stringify(found).includes(text) }),
                Effect.timeout('30 seconds'),
              )
            const page = yield* openAt(viewport, `/?panel=p1&view=thread&thread=${encodeURIComponent(id)}`)
            yield* seeVisible(page, row(rows), 20_000)
            // The draft is written first: several lines, so the message box shrinks at the press.
            yield* fill(page, '#message-draft', 'First line of the message\nSecond line\nThird line\nFourth line')
            const climb =
              scene.place === 'near' ? scrollBy(page, -700) : scene.place === 'far' ? toTop(page).pipe(Effect.andThen(scrollBy(page, 500))) : frames(page)
            yield* climb
            yield* watchLine(page)

            yield* press(page, '#message-draft', 'Enter')
            yield* seeVisible(page, stop, 20_000)
            yield* frames(page)
            if (scene.setting === 'go') {
              check('the send goes to the message', yield* reachesEnd(page))
              yield* seeVisible(page, '#messages [data-turn="user"]:has-text("Fourth line")', 10_000)
              yield* scrollBy(page, -500)
            }

            yield* step(page, 'queued')
            const held = yield* above(page)
            yield* fill(page, '#message-draft', 'Then write the summary')
            yield* press(page, '#message-draft', 'Enter')
            yield* seeVisible(page, queued, 20_000)
            yield* frames(page)
            if (scene.setting === 'go') check('a queued message leaves the reader there', held > 1 && (yield* above(page)) > 1)
            yield* paths.shoot(page, `after-send/${name}-${viewport.name}.png`)

            yield* step(page, 'steer')
            yield* fill(page, '#message-draft', 'Also name the authors')
            yield* press(page, '#message-draft', 'Alt+Enter')
            if (scene.setting === 'go') check('the steer goes to the message', yield* reachesEnd(page))
            yield* stored('First half, line 40.')
            yield* frames(page)

            yield* step(page, 'answers')
            yield* fs.writeFileString(gateOf(scene), '')
            yield* stored('Queued answer, line 40.')
            yield* seeGone(page, queued)
            yield* seeGone(page, stop)
            yield* frames(page)
            const moves = yield* lineMoves(page)
            const end = yield* above(page)
            yield* Console.log(`after-send ${viewport.name} ${name}: ${JSON.stringify(moves)}, ${end} px above the newest`)
            if (scene.place === 'end') check(`the reader at the newest message follows, not ${end} px above`, end <= 1)
            else if (scene.setting === 'stay') for (const [at, moved] of Object.entries(moves)) check(`${at}: the line moved ${moved} px`, moved <= 1)
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(faults, [])
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Boots the dev server and Chromium once, then runs ten turns over five threads of 400 messages.
      240_000,
    )

    it.effect(
      'goes to a message sent before the page hears of the scroll that led away from the newest one',
      () =>
        Effect.gen(function* () {
          const { openAt, pageErrors, invoke } = yield* openSession(JSON.stringify(viewports.map(({ name }) => ({ text: [`Answer on ${name}`] }))), {
            artifacts,
          })
          yield* invoke('config.set', { key: 'web.afterSend', value: 'go' })
          for (const viewport of viewports) {
            const { id } = Schema.decodeUnknownSync(Imported)(yield* invoke('threads.import', { document: exported(viewport.name), asNew: true }))
            const page = yield* openAt(viewport, `/?panel=p1&view=thread&thread=${encodeURIComponent(id)}`)
            yield* seeVisible(page, row(rows), 20_000)
            yield* fill(page, '#message-draft', 'Sent right after a scroll')
            // One task: the browser tells of a scroll in its next frame, so the press comes first. A busy page gives the same order.
            const from = yield* Effect.promise(() =>
              page.evaluate(() => {
                const box = document.querySelector('[id^="thread-scroll"]')
                box?.scrollBy({ top: -700, behavior: 'instant' })
                document.querySelector('#message-draft')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
                return box?.scrollTop ?? 0
              }),
            )
            assert.isBelow(from, -600, 'the reader is above the newest message')
            yield* seeVisible(page, `#messages [data-message-id]:has-text("Answer on ${viewport.name}")`, 20_000)
            assert.isTrue(yield* reachesEnd(page), `${viewport.name}: the send goes to the message`)
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Boots the dev server and Chromium once, then opens a 400-message thread twice.
      120_000,
    )
  })
})
