import { assert, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { pairedTools, webmcpBrowser, openSession, platform, seeVisible, desktop, phone } from '@notrecode/web-plugin/testing'

const turns = 250
const human = { id: 'local', kind: 'human', installation: null } as const
const agent = { id: 'agent', kind: 'agent', installation: null } as const

/** A `threads.export` document of `turns` questions and answers, a minute apart. */
const exported = (now: number, n: number) => {
  const start = now - turns * 2 * 60_000
  const message = (turn: number, author: typeof human | typeof agent, text: string) => ({
    id: `${author.id}${turn}`,
    thread: 'long',
    seq: turn * 2 + (author === human ? 1 : 2),
    parts: [{ _tag: 'Text', text }],
    author,
    onBehalfOf: null,
    correlationId: `${author.id}${turn}`,
    at: start + turn * 2 * 60_000 + (author === human ? 0 : 60_000),
  })
  return {
    format: 'notrecode.threads.export',
    version: 1,
    exportedAt: now,
    thread: {
      id: 'long',
      title: `Visit ${n}`,
      project: null,
      createdBy: human,
      createdAt: start,
      updatedAt: now,
      archivedAt: null,
      forkedFrom: null,
      importedFrom: null,
    },
    messages: Array.from({ length: turns }, (_, turn) => [
      message(turn, human, `Question ${turn + 1}?`),
      message(turn, agent, `Visit ${n} answer ${turn + 1}. ${'An invented account of the last change. '.repeat(2)}`),
    ]).flat(),
  }
}

const Imported = Schema.Struct({ id: Schema.String })

it.layer(platform, { excludeTestServices: true })(it => {
  it.effect(
    'restores the middle message after nine other threads displace its page',
    () =>
      Effect.gen(function* () {
        const { open, invoke, pageErrors } = yield* openSession('[]', { browserArgs: webmcpBrowser })
        const ids = yield* Effect.forEach(Array.from({ length: 10 }), (_, n) =>
          Effect.map(
            invoke('threads.import', { document: exported(Date.UTC(2026, 11, 1, 18), n), asNew: true }),
            x => Schema.decodeUnknownSync(Imported)(x).id,
          ),
        )
        for (const viewport of [desktop, phone]) {
          const page = yield* open(viewport)
          const tools = yield* pairedTools(page, viewport)
          const visit = (index: number) =>
            Effect.gen(function* () {
              const threadId = ids[index]
              assert.isDefined(threadId)
              const result = yield* tools.call('page.thread.open', { threadId })
              assert.isFalse(result.isError, result.content[0]?.text)
            })
          const newest = (index: number) => seeVisible(page, `#messages [data-turn="agent"]:has-text("Visit ${index} answer 250.")`, 20000)
          yield* visit(0)
          yield* newest(0)
          const anchor = yield* Effect.promise(() =>
            page.evaluate(async () => {
              const pane = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
              if (!pane) throw new Error('No thread scroll box')
              const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
              let stable = 0
              for (let step = 0; step < 600; step++) {
                const row = [...pane.querySelectorAll<HTMLElement>('[data-message-id]')].find(item => item.textContent?.includes('Visit 0 answer 125.'))
                if (row) {
                  const top = row.getBoundingClientRect().top - pane.getBoundingClientRect().top
                  stable = Math.abs(top + 13) < 2 ? stable + 1 : 0
                  if (stable === 8) return { id: row.dataset.messageId, top }
                  pane.scrollTop += top + 13
                  pane.dispatchEvent(new Event('scroll'))
                  await frame()
                  continue
                }
                stable = 0
                pane.scrollTop -= 360
                pane.dispatchEvent(new Event('scroll'))
                await frame()
              }
              throw new Error('Did not reach answer 125')
            }),
          )
          assert.closeTo(anchor.top, -13, 2)
          for (let index = 1; index < ids.length; index++) {
            yield* visit(index)
            yield* newest(index)
          }
          yield* visit(0)
          const selector = `#messages [data-message-id="${anchor.id}"]`
          yield* seeVisible(page, selector, 20000)
          const offsets = yield* Effect.promise(() =>
            page.locator(selector).evaluate(async row => {
              const pane = row.closest('[id^="thread-scroll"]')
              if (!pane) throw new Error('Missing scroll box')
              const positions = []
              for (let frame = 0; frame < 12; frame++) {
                await new Promise(resolve => requestAnimationFrame(resolve))
                positions.push(row.getBoundingClientRect().top - pane.getBoundingClientRect().top)
              }
              return positions
            }),
          )
          for (const offset of offsets) assert.closeTo(offset, anchor.top, 2, viewport.name)
          yield* Effect.promise(() => page.close())
        }
        assert.deepStrictEqual(pageErrors, [])
        // Two real browsers page back through 250 messages each and reopen ten threads.
      }).pipe(Effect.scoped),
    180000,
  )
})
