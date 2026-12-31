import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, Schema } from 'effect'
import { desktop, platform, servedSession, waitStep } from '@notrecode/web-testing'

/**
 * A page an agent wrote that fails, on the real `notre serve`, seen by people who may not post in its thread. Its error
 * reports are kept from people who may post: a signed-in person who may look and not post has theirs refused, and their card
 * stays, with the count the others reported.
 */

const page =
  '<!doctype html><html><head><title>Packing list</title><meta name="notre-page" content="lake-packing"></head>' +
  '<body><h1>A weekend by the lake</h1><p id="drawn">not drawn</p>' +
  '<script>document.getElementById("drawn").textContent="drawn by the page";throw new Error("broken on purpose")</script></body></html>'
const ask = 'Plan the weekend'
const script = JSON.stringify([
  { match: ask, toolCalls: [{ name: 'artifacts_put', params: { text: page, mediaType: 'text/html', name: 'packing.html' } }] },
  { match: ask, text: ['Here is the list.'] },
])

const Created = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))

const card = '#messages figure[data-artifact-card="html"]'
const errors = `${card} [data-artifact-errors]`

/** What a page's connection asked for and which of those the server refused: the frames of the served page's socket. */
const wire = (tab: Page) => {
  const asked = new Map<string, string>()
  const sent: Array<string> = []
  const refused: Array<string> = []
  const told: Array<() => void> = []
  // A message holds one frame per line (`frames.ts`), and a client's `Joined` frame carries several calls.
  const Frame = Schema.Struct({
    _tag: Schema.String,
    id: Schema.optional(Schema.String),
    operation: Schema.optional(Schema.String),
    calls: Schema.optional(Schema.Array(Schema.Unknown)),
  })
  const decodeLine = Schema.decodeUnknownOption(Schema.fromJsonString(Frame))
  const decodeCall = Schema.decodeUnknownOption(Frame)
  const framesOf = (payload: string) => {
    const frames = payload.split('\n').flatMap(line => {
      const frame = decodeLine(line)
      return frame._tag === 'Some' ? [frame.value] : []
    })
    return frames.flatMap(frame => [
      frame,
      ...(frame.calls ?? []).flatMap(call => {
        const inner = decodeCall(call)
        return inner._tag === 'Some' ? [inner.value] : []
      }),
    ])
  }
  tab.on('websocket', socket => {
    socket.on('framesent', ({ payload }) => {
      for (const frame of typeof payload === 'string' ? framesOf(payload) : []) {
        if (frame.operation === undefined) continue
        sent.push(frame.operation)
        if (frame.id !== undefined) asked.set(frame.id, frame.operation)
      }
    })
    socket.on('framereceived', ({ payload }) => {
      for (const frame of typeof payload === 'string' ? framesOf(payload) : []) {
        if (frame._tag !== 'Failure' || frame.id === undefined) continue
        const operation = asked.get(frame.id)
        if (operation === undefined) continue
        refused.push(operation)
        for (const wake of told.splice(0)) wake()
      }
    })
  })

  return {
    sent,
    /** Until the server refused `operation` to this page. */
    refusal: (operation: string) =>
      Effect.promise(async () => {
        while (!refused.includes(operation)) await new Promise<void>(resolve => told.push(resolve))
      }).pipe(
        Effect.timeoutOrElse({
          duration: '30 seconds',
          orElse: () => Effect.die(new Error(`${operation} was not refused in 30 s; the page sent ${[...new Set(sent)].join(', ')}`)),
        }),
      ),
  }
}

/** Two drawn frames of the app, so what an answer changes is on the screen. */
const settled = (tab: Page) =>
  Effect.promise(() => tab.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))))

describe("web: a failing page's card, seen by people who may not post", () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'stays for a reader whose report is refused, with the count the others reported',
      () =>
        Effect.gen(function* () {
          const { call, loginLink, open, pageErrors } = yield* servedSession({
            mintedOwner: true,
            guests: ['mate'],
            script,
            plugins: {
              'agent-loop': { config: { agents: [{ id: 'default', model: 'scripted/default', tools: ['artifacts.put'] }] } },
              'shared-panels': { enabled: true, config: {} },
            },
          })
          yield* call('owner', 'config.set', { key: 'approvals.mode', value: 'full-access' })
          // With an organization a grant decides: Lee may read the thread and approve, which draws the tool call's card
          // (`redactToolContent` hides its result from a reader who may not), and not post in it.
          yield* call('owner', 'orgs.create', { id: 'lake-club', name: 'Lake club' })
          const thread = Schema.decodeUnknownSync(Created)(yield* call('owner', 'threads.create', { title: 'A weekend by the lake' })).id
          yield* call('owner', 'messages.send', { thread, parts: [{ _tag: 'Text', text: ask }] })
          yield* call('owner', 'agent.run', { threadId: thread, wait: true })
          yield* call('owner', 'threads.share', { thread, with: 'mate', rights: ['read', 'approve'] })
          const signIn = Effect.fn('page errors sign in')(function* (person: string) {
            const tab = yield* open(desktop, person)
            const link = yield* loginLink(person)
            yield* Effect.promise(() => tab.goto(link))
            yield* waitStep({
              page: tab,
              step: `${person} is connected`,
              locator: tab.locator('#connection[data-status="connected"]'),
              state: 'attached',
              timeout: 60_000,
            })

            return tab
          })
          const toThread = (tab: Page) => Effect.promise(() => tab.goto(`${new URL(tab.url()).origin}/?thread=${encodeURIComponent(thread)}`))
          /** The card, its page drawn and failed, and the count under it. */
          const cardFails = Effect.fn('failing card drawn')(function* (tab: Page, who: string) {
            yield* waitStep({ page: tab, step: `${who}: the card is drawn`, locator: tab.locator(card).first(), timeout: 30_000 })
            yield* Effect.promise(() => tab.locator(card).first().scrollIntoViewIfNeeded())
            yield* Effect.promise(() =>
              tab.locator(`${card} iframe`).first().contentFrame().locator('#drawn', { hasText: 'drawn by the page' }).waitFor({ timeout: 30_000 }),
            )
            yield* waitStep({ page: tab, step: `${who}: the count is under the card`, locator: tab.locator(errors).first(), timeout: 30_000 })
          })

          // The owner may post: their card's report is kept, the count the others read.
          const sam = yield* signIn('owner')
          yield* toThread(sam)
          yield* cardFails(sam, 'the owner')

          // Lee may not post: the report is refused, and the card stays with the count.
          const lee = yield* signIn('mate')
          const leeWire = wire(lee)
          yield* toThread(lee)
          yield* cardFails(lee, 'the reader')
          yield* leeWire.refusal('artifacts.pageErrors.report')
          yield* settled(lee)
          assert.strictEqual(yield* Effect.promise(() => lee.locator(card).count()), 1, 'the card stays after the refusal')
          assert.include(yield* Effect.promise(() => lee.locator(errors).first().innerText()), 'The page reported 1 error today.')
          assert.deepStrictEqual(
            pageErrors.filter(error => !error.includes('broken on purpose')),
            [],
          )
        }),
      // A served boot, the agent's step and two windows on a loaded fleet host.
      240_000,
    )
  })
})
