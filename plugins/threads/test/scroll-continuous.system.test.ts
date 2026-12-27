import { assert, describe, it } from '@effect/vitest'
import { Console, Effect, Schema } from 'effect'
import { openSession, platform, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * A reader who keeps the wheel turning up a long thread never meets a wall while older pages are still to come:
 * earlier pages land during the motion and the top reserve gives them their exact height, so the timeline's
 * height does not change, the text follows only the wheel, and every turn moves the view.
 */

const viewport: Viewport = { name: 'desktop', width: 1280, height: 3000 }
const messages = 400
/** One page has 80 messages: the thread's newest page and three more pages above it. */
const pages = 3
const oldestTarget = messages - (pages + 1) * 80 + 1
/** What one frame of the wheel turns, in px. */
const step = 60
/** Enough frames to meet three pages at this pace. */
const frames = 400

const human = { id: 'local', kind: 'human', installation: null } as const
const agent = { id: 'agent', kind: 'agent', installation: null } as const

const exported = (now: number) => ({
  format: 'notrecode.threads.export',
  version: 1,
  exportedAt: now,
  thread: {
    id: 'smooth',
    title: 'A thread to scroll smoothly',
    project: null,
    createdBy: human,
    createdAt: now - messages * 60_000,
    updatedAt: now,
    archivedAt: null,
    forkedFrom: null,
    importedFrom: null,
  },
  messages: Array.from({ length: messages }, (_, index) => ({
    id: `s${index + 1}`,
    thread: 'smooth',
    seq: index + 1,
    parts: [{ _tag: 'Text', text: `Row ${index + 1}.` }],
    author: agent,
    onBehalfOf: null,
    correlationId: `s${index + 1}`,
    at: now - (messages - index) * 60_000,
  })),
})

const WithId = Schema.Struct({ id: Schema.String })

interface Frame {
  readonly top: number
  readonly height: number
  readonly oldest: number
  readonly moved: number
  readonly residual: number
}

describe('web: scrolling up a long thread without a pause', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'lands older pages during the motion without changing the scroll height or standing still',
      () =>
        Effect.gen(function* () {
          const { openAt, pageErrors, invoke } = yield* openSession('[]')
          const { id } = Schema.decodeUnknownSync(WithId)(yield* invoke('threads.import', { document: exported(Date.UTC(2026, 11, 27, 10)), asNew: true }))
          const page = yield* openAt(viewport, `/?panel=p1&view=thread&thread=${encodeURIComponent(id)}`)
          yield* seeVisible(page, `#messages [data-message-id]:has-text("Row ${messages}.")`, 20_000)
          yield* Effect.promise(() =>
            page.waitForFunction(() => (document.querySelector<HTMLElement>('[data-part="timeline-history-reserve"]')?.style.height ?? '') !== ''),
          )
          // The reserve reports its room and one page's height to the thread view in a frame of its own.
          yield* Effect.promise(() =>
            page.evaluate(async () => {
              for (let count = 0; count < 2; count += 1) await new Promise(resolve => requestAnimationFrame(resolve))
            }),
          )
          const framesSeen = yield* Effect.promise(() =>
            page.evaluate(
              async ({ frames, step, oldestTarget }): Promise<Array<Frame>> => {
                const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
                const column = document.querySelector('[data-part="timeline-history-reserve"]')?.parentElement
                if (scroller === null || !column) throw new Error('the timeline drew no scroll box')
                const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
                /** A finger held on the list while it moves, as a touch scroll keeps the motion alive between frames. */
                const finger = { clientX: 160, clientY: 300, identifier: 1 }
                const touch = (type: string, touches: Array<typeof finger>) => {
                  const event = new Event(type, { bubbles: true })
                  Object.defineProperty(event, 'touches', { value: touches })
                  Object.defineProperty(event, 'changedTouches', { value: [finger] })
                  Object.defineProperty(event, 'targetTouches', { value: touches })
                  scroller.dispatchEvent(event)
                }
                touch('touchstart', [finger])
                touch('touchmove', [finger])
                const seen: Array<Frame> = []
                let previous: { top: number; marker: Element | undefined; y: number | undefined } | undefined
                for (let index = 0; index < frames; index += 1) {
                  scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -step, bubbles: true, cancelable: true }))
                  scroller.scrollTop -= step
                  await frame()
                  const rows = [...document.querySelectorAll<HTMLElement>('#messages [data-message-id]')]
                  const nums = rows.flatMap(row => {
                    const match = /Row (\d+)\./u.exec(row.textContent ?? '')
                    return match === null ? [] : [Number(match[1])]
                  })
                  const oldest = nums.length === 0 ? Number.POSITIVE_INFINITY : Math.min(...nums)
                  const pane = scroller.getBoundingClientRect()
                  let marker = previous?.marker
                  let y = previous?.y
                  if (marker === undefined || !marker.isConnected || y === undefined || y < pane.top + 80 || y > pane.bottom - 80) {
                    marker = undefined
                    for (const at of [0.3, 0.5, 0.7]) {
                      for (const x of [0.25, 0.5, 0.75]) {
                        const element = document.elementFromPoint(pane.left + x * pane.width, pane.top + at * pane.height)
                        if (
                          marker === undefined &&
                          element !== null &&
                          scroller.contains(element) &&
                          element.getBoundingClientRect().height < 160 &&
                          [...element.childNodes].some(node => node.nodeType === 3 && node.textContent?.trim() !== '')
                        ) {
                          marker = element
                          y = element.getBoundingClientRect().top
                        }
                      }
                    }
                  }
                  const top = scroller.scrollTop
                  const height = column.getBoundingClientRect().height
                  const markerY = marker?.getBoundingClientRect().top
                  const residual =
                    previous !== undefined && previous.marker === marker && previous.y !== undefined && markerY !== undefined
                      ? Math.round(markerY - previous.y + (top - previous.top))
                      : 0
                  const moved = previous === undefined ? 0 : Math.round(top - previous.top)
                  previous = { top, marker, y: markerY }
                  seen.push({ top, height, oldest, moved, residual })
                  if (oldest <= oldestTarget) break
                }
                touch('touchend', [])
                return seen
              },
              { frames, step, oldestTarget },
            ),
          )
          const heights = [...new Set(framesSeen.map(frame => frame.height))]
          const moved = framesSeen.slice(1).filter(frame => frame.moved < 0)
          const stalled = framesSeen.slice(1).filter(frame => frame.moved >= 0 && frame.oldest > oldestTarget)
          const shifts = framesSeen.filter(frame => Math.abs(frame.residual) > 3)
          yield* Console.log(
            `continuous scroll: ${JSON.stringify({
              frames: framesSeen.length,
              heights,
              oldest: framesSeen.at(-1)?.oldest,
              stalled: stalled.length,
              shifts: shifts.slice(0, 5),
            })}`,
          )
          assert.isAtMost(framesSeen.at(-1)?.oldest ?? messages, oldestTarget, 'at least three pages landed')
          // Not `scrollHeight`, which rounds: the rows' heights are fractions and a landing page costs a few 64ths of a
          // pixel (36085.5 → 36085.453 measured on m1), enough to read 36134 and then 36133.
          assert.isBelow(Math.max(...heights) - Math.min(...heights), 0.5, `the height changed in motion: ${heights.join(', ')}`)
          assert.deepStrictEqual(shifts, [], 'the text moves with the wheel and by nothing else')
          assert.strictEqual(stalled.length, 0, 'the reader never stands still while older pages exist')
          assert.isAbove(moved.length, 0)
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      180_000,
    )
  })
})
