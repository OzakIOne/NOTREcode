// @vitest-environment happy-dom
import { Component, UiSchema } from '@effect/ui'
import { BrowserHost, Html } from '@effect/ui/html'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { CurrentInvocation, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { agent, human } from '@notrecode/kernel-test/invocation'
import { threadsCreate } from '@notrecode/threads/contracts'
import { IslandInstance, IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Layer, Schema, Stream } from 'effect'
import { questionsAsk } from '../src/question-contracts.ts'
import { Reviews } from '../src/ui/reviews.ts'
import { scratch, session } from './harness.ts'

/**
 * Two Visual reviews panels on one page, as the dock layout hosts them: each has its own thread and its own place in it,
 * so going to another review in one leaves the other where it was.
 */

const alice = human('alice')
const Stored = Schema.decodeUnknownEffect(Schema.Struct({ id: Schema.String }))
const picture = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

const connection = (kernel: KernelShape) =>
  KernelClient.of({
    participant: alice.participant,
    invoke: (operation, input) => kernel.invoke(operation, input).pipe(withInvocation(alice)),
    invokeById: (operation, input) => kernel.invokeEncoded(operation, input).pipe(withInvocation(alice)),
    stream: (operation, input) => kernel.stream(operation, input).pipe(Stream.provideService(CurrentInvocation, alice)),
    generations: Stream.empty,
    status: Stream.empty,
    nextAttempt: Stream.empty,
    retryNow: Effect.void,
    protocol: Effect.succeed(2),
    backlog: Effect.succeed({ streams: 0, queued: 0 }),
  })

/** A thread with two reviews that wait, named after it. */
const reviewed = Effect.fn('test thread with two reviews')(function* (kernel: KernelShape, title: string) {
  const thread = yield* kernel.invoke(threadsCreate, { title }).pipe(withInvocation(alice))
  const shot = yield* Effect.flatMap(
    kernel.invokeEncoded('artifacts.put', { base64: btoa(`${atob(picture)}${title}`), name: `${title}.png` }).pipe(withInvocation(alice)),
    Stored,
  )
  for (const which of ['first', 'second'])
    yield* kernel
      .invoke(questionsAsk, {
        threadId: thread.id,
        questions: [{ question: `${title}, ${which}?`, review: { changes: [{ title: `${title} ${which}`, after: shot.id }] } }],
      })
      .pipe(withInvocation(agent('agent:coder', { onBehalfOf: alice.participant, scope: { thread: thread.id } })))

  return thread.id
})

const panelBody = (instance: string, params: Readonly<Record<string, string>>) =>
  Reviews.pipe(
    Component.provide([
      Layer.succeed(IslandParams, IslandParams.of(params)),
      Layer.succeed(IslandInstance, IslandInstance.of({ id: instance, live: () => true })),
    ]),
  )

const HostMessage = UiSchema.TaggedEnum({ Emitted: {} })

const twoPanels = (one: string, other: string) => {
  const left = panelBody('p8', { thread: one })
  const right = panelBody('p9', { thread: other })
  return Html.component({ name: 'TwoReviewsPanels', model: Schema.Null, message: HostMessage }).make({
    init: () => null,
    update: { Emitted: $ => $ },
    view: h =>
      h.div.children(
        h.section.attr('data-panel', 'p8').children(left(h, { key: 'p8', props: {}, onEmit: () => HostMessage.Emitted() })),
        h.section.attr('data-panel', 'p9').children(right(h, { key: 'p9', props: {}, onEmit: () => HostMessage.Emitted() })),
      ),
  })
}

/** Resolves once `predicate` holds for `element`: the panels' Commands answer on their own fibers. */
const settled = (element: Element, predicate: () => boolean) =>
  Effect.callback<void>(resume => {
    if (predicate()) return resume(Effect.void)
    const observer = new MutationObserver(() => {
      if (!predicate()) return
      observer.disconnect()
      resume(Effect.void)
    })
    observer.observe(element, { subtree: true, childList: true, attributes: true, characterData: true })
    return Effect.sync(() => observer.disconnect())
  })

describe('two Visual reviews panels on one page', () => {
  it.live('each shows its own thread, and going to the next review in one leaves the other', () =>
    Effect.gen(function* () {
      const { home, workspace } = yield* scratch
      yield* session(
        { home, workspace, turns: [] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const machines = yield* reviewed(kernel, 'Machines')
          const settings = yield* reviewed(kernel, 'Settings')
          const element = yield* Effect.acquireRelease(
            Effect.sync(() => document.body.appendChild(document.createElement('div'))),
            created => Effect.sync(() => created.remove()),
          )
          yield* BrowserHost.mountEffect(twoPanels(machines, settings), {}, element, { head: false }).pipe(
            Effect.provideService(KernelClient, connection(kernel)),
          )
          const inPanel = (panel: string, selector: string) => element.querySelector<HTMLElement>(`[data-panel="${panel}"] ${selector}`)
          const titleOf = (panel: string) => inPanel(panel, '[data-review-title]')?.textContent ?? ''
          const placeOf = (panel: string) => inPanel(panel, '[data-review-all]')?.textContent ?? ''
          yield* settled(element, () => titleOf('p8') !== '' && titleOf('p9') !== '')
          assert.include(titleOf('p8'), 'Machines first')
          assert.include(titleOf('p9'), 'Settings first')

          inPanel('p8', '[data-review-all]')?.click()
          yield* settled(element, () => document.querySelector('[data-reviews-list]') !== null)
          const rows = [...document.querySelectorAll<HTMLElement>('[data-reviews-list] button')]
          rows.find(row => row.textContent?.includes('Machines, second?'))?.click()
          yield* settled(element, () => titleOf('p8').includes('second'))
          assert.include(placeOf('p8'), '2 of 2')
          assert.include(titleOf('p9'), 'Settings first')
          assert.include(placeOf('p9'), '1 of 2')
        }),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
