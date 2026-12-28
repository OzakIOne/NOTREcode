import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Console, Effect, Schema } from 'effect'
import { onCalls, openSession, platform, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * A jump to a message far back lands on a full screen, and the first scroll after it meets messages, not the grey rows
 * that stand for messages not read yet (owner, 2026-12-24: "it arrived maybe 1-2s later then it showed this", "it did it
 * again after scrolling a tiny bit down"). An agent's tool calls fold into one row, so a page of 80 messages drew less than
 * one screen.
 *
 * The page's socket goes through a proxy that answers the jump and none of the reads after it: what the reader sees is
 * what the jump alone brought.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
]

const messages = 1500
/** The reader's own last message: every message after it is an agent at work. */
const own = 700

const reader = { id: 'web-dev', kind: 'human', installation: null } as const
const agent = { id: 'agent', kind: 'agent', installation: null } as const

/** An agent says something every tenth message up to `own`, every thirtieth after it, and calls a tool in the others. */
const parts = (seq: number) =>
  seq === own || seq % (seq < own ? 10 : 30) === 0
    ? [{ _tag: 'Text', text: `Row ${seq}.\n\nmore\n\nmore` }]
    : [
        { _tag: 'ToolCall', callId: `call-${seq}`, tool: 'fs.read', input: { path: `/src/module-${seq}.ts` } },
        { _tag: 'ToolResult', callId: `call-${seq}`, output: 'export const value = 1', isError: false },
      ]

const exported = (now: number) => ({
  format: 'notrecode.threads.export',
  version: 1,
  exportedAt: now,
  thread: {
    id: 'folded',
    title: 'A long day of work',
    project: null,
    createdBy: reader,
    createdAt: now - messages * 60_000,
    updatedAt: now,
    archivedAt: null,
    forkedFrom: null,
    importedFrom: null,
  },
  messages: Array.from({ length: messages }, (_, index) => ({
    id: `f${index + 1}`,
    thread: 'folded',
    seq: index + 1,
    parts: parts(index + 1),
    author: index + 1 === own ? reader : agent,
    onBehalfOf: null,
    correlationId: `f${index + 1}`,
    at: now - (messages - index) * 60_000,
  })),
})

const Imported = Schema.Struct({ id: Schema.String })

/** Answers everything but the pages read by their place, once `held`; `asked` lists those pages by direction and place. */
interface Link {
  held: boolean
  readonly asked: Array<{ readonly order: string; readonly cursor: number }>
}

const proxied = (page: Page, link: Link) =>
  Effect.promise(() =>
    page.routeWebSocket(
      () => true,
      ws => {
        const server = ws.connectToServer()
        onCalls(ws, message => {
          const text = message.toString()
          if (link.held && text.includes('"messages.list"') && !text.includes('"around"')) {
            link.asked.push({ order: /"order":"(\w+)"/u.exec(text)?.[1] ?? 'none', cursor: Number(/"cursor":(\d+)/u.exec(text)?.[1] ?? 0) })
            return
          }
          server.send(message)
        })
      },
    ),
  )

const Watch = Schema.Struct({ frames: Schema.Number, grey: Schema.Number, below: Schema.Number, above: Schema.Number, top: Schema.Number })

/** Looks at every frame from the first that shows `row`: how many showed grey, and the least messages reached past the pane. */
const watched = (page: Page, row: string) =>
  Effect.promise(() =>
    page.evaluate(row => {
      const watch = { frames: 0, grey: 0, below: 100_000, above: 100_000, top: 0 }
      Object.assign(globalThis, { jumpWatch: watch })
      const look = () => {
        requestAnimationFrame(look)
        const pane = document.querySelector('[id^="thread-scroll"]')?.getBoundingClientRect()
        const drawn = [...document.querySelectorAll('#messages [data-message-id]')]
        const target = drawn.find(each => each.textContent?.includes(row))?.getBoundingClientRect()
        if (pane === undefined || target === undefined) return
        if (watch.frames === 0 && (target.bottom < pane.top || target.top > pane.bottom)) return
        const greys = [...document.querySelectorAll('[data-part$="-reserve"]')].map(each => each.getBoundingClientRect())
        const [first, last] = [drawn[0]?.getBoundingClientRect(), drawn.at(-1)?.getBoundingClientRect()]
        watch.above = Math.min(watch.above, Math.round(pane.top - (first?.top ?? pane.top)))
        watch.below = Math.min(watch.below, Math.round((last?.bottom ?? pane.bottom) - pane.bottom))
        watch.top = Math.round(document.querySelector('[id^="thread-scroll"]')?.scrollTop ?? 0)
        watch.frames += 1
        if (greys.some(box => box.height > 0 && box.bottom > pane.top + 1 && box.top < pane.bottom - 1)) watch.grey += 1
      }
      requestAnimationFrame(look)
    }, row),
  )

const looked = (page: Page) => Effect.promise(() => page.evaluate('globalThis.jumpWatch')).pipe(Effect.map(Schema.decodeUnknownSync(Watch)))

/** Scrolls by `distance` px in steps of 40, one a frame, as a wheel or a thumb does. */
const scrolled = (page: Page, distance: number) =>
  Effect.promise(() =>
    page.evaluate(async distance => {
      const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
      if (scroller === null) throw new Error('the timeline drew no scroll box')
      for (let step = 0; step < Math.abs(distance); step += 40) {
        scroller.scrollTop += Math.sign(distance) * 40
        await new Promise(resolve => requestAnimationFrame(resolve))
      }
    }, distance),
  )

describe('web: a jump far back in a thread of agent work', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    for (const viewport of viewports)
      it.effect(
        `lands on a full screen, with half a screen more on both sides, before any other page is answered, on a ${viewport.name}`,
        () =>
          Effect.gen(function* () {
            const session = yield* openSession('[]', { artifacts: new URL('../artifacts', import.meta.url).pathname })
            const { id } = Schema.decodeUnknownSync(Imported)(
              yield* session.invoke('threads.import', { document: exported(Date.UTC(2026, 11, 24, 6)), asNew: true }),
            )
            const page = yield* session.openAt(viewport, `/?panel=p1&view=thread&thread=${encodeURIComponent(id)}`)
            const link: Link = { held: false, asked: [] }
            yield* proxied(page, link)
            yield* Effect.promise(() => page.reload())
            yield* seeVisible(page, `#messages [data-message-id]:has-text("Row ${messages}.")`, 60_000)
            const button = page.locator('[data-part="thread-own"]')
            yield* scrolled(page, -400)
            yield* Effect.promise(() => button.waitFor({ state: 'attached' }))

            link.held = true
            link.asked.length = 0
            yield* watched(page, `Row ${own}.`)
            yield* Effect.promise(() => button.evaluate((element: HTMLElement) => element.click()))
            yield* Effect.promise(() => page.waitForFunction('globalThis.jumpWatch.frames > 20'))
            const landed = yield* looked(page)
            const asked = [...link.asked]
            yield* session.paths.shoot(page, `jump-fills-${viewport.name}.png`)
            yield* scrolled(page, viewport.height / 2)
            const down = yield* looked(page)
            yield* scrolled(page, -viewport.height)
            const after = yield* looked(page)

            yield* Console.log(`jump on ${viewport.name}: ${JSON.stringify({ landed, down, after, asked })}`)
            assert.strictEqual(landed.grey, 0, 'no grey beside the message they went to')
            assert.strictEqual(after.grey, 0, 'nor half a screen further, down or up')
            // A page of the place they left may still be asked for as they press.
            const beside = asked.filter(page => Math.abs(page.cursor - own) <= 240).map(page => page.order)
            assert.deepStrictEqual(beside.toSorted(), ['asc', 'desc'], 'the pages on both sides are asked for once each, before the reader scrolls')
            assert.deepStrictEqual(session.pageErrors, [], 'no page errors')
          }).pipe(Effect.scoped),
        // Justified: one dev process, Chromium and a 1,500-message import.
        180_000,
      )
  })
})
