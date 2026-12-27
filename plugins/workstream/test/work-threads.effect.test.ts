// @vitest-environment happy-dom
import { Component } from '@effect/ui'
import { BrowserHost } from '@effect/ui/html'
import { assert, describe, it } from '@effect/vitest'
import { SceneKernel } from '@notrecode/ui-scenes/kernel'
import { KernelClient } from '@notrecode/web-plugin/client'
import { viewer } from '@notrecode/web-plugin/viewer'
import { Effect, Layer, Option } from 'effect'
import { WorkThreads } from '../src/ui/work-threads.ts'

/** The Threads block of a task's sheet on a real DOM: what it lists, what it leaves out, and what a press asks for. */

const root = '/dev/invented'
const threads = [
  { id: 't-1', title: 'Draw the minimap' },
  { id: 't-2', title: 'Measure the scroll' },
]

const until = (element: Element, selector: string, ready: (node: Element | null) => boolean = node => node !== null) =>
  Effect.callback<Element | null>(resume => {
    const done = () => {
      const node = element.querySelector(selector)
      if (!ready(node)) return false
      resume(Effect.succeed(node))
      return true
    }
    if (done()) return
    const observer = new MutationObserver(() => {
      if (done()) observer.disconnect()
    })
    observer.observe(element, { subtree: true, childList: true, attributes: true, characterData: true })
    return Effect.sync(() => observer.disconnect())
  })

const press = (element: Element, selector: string) =>
  until(element, selector).pipe(
    Effect.map(node => {
      assert.isTrue(node instanceof HTMLElement, selector)
      if (node instanceof HTMLElement) node.click()
    }),
  )

type Fixtures = Parameters<typeof SceneKernel.make>[0]['fixtures']

const facts: Fixtures = [
  {
    operation: 'threads.many',
    reply: { ok: true, output: { threads: threads.map(({ id }) => ({ id, createdBy: { id: 'p-robin' } })), missing: [] } },
  },
  { operation: 'participants.resolve', reply: { ok: true, output: { profiles: [{ participant: 'p-robin', name: 'Robin' }] } } },
  { operation: 'threads.access', reply: { ok: true, output: { mayShare: true } } },
  { operation: 'runs.list', reply: { ok: true, output: [{ threadId: 't-1', state: 'running' }] } },
]

const links: Fixtures = [
  { operation: 'workstream.link', reply: { ok: true, output: { threadId: 't-1', nodes: [], sources: [] } } },
  { operation: 'workstream.unlink', reply: { ok: true, output: { threadId: 't-1', nodes: [] } } },
]

const mount = (options: { readonly fixtures: Fixtures; readonly threads?: typeof threads; readonly lead?: boolean }) =>
  Effect.gen(function* () {
    const element = document.createElement('div')
    document.body.append(element)
    yield* Effect.addFinalizer(() => Effect.sync(() => element.remove()))
    const { client } = yield* SceneKernel.make({ scene: 'work-threads', fixtures: options.fixtures })
    const asked: Array<{ readonly id: string; readonly input: unknown }> = []
    const island = Component.provide([
      Layer.succeed(
        KernelClient,
        KernelClient.of({
          ...client,
          invoke: (operation, input) => {
            asked.push({ id: operation.id, input })
            return client.invoke(operation, input)
          },
        }),
      ),
    ])(WorkThreads)
    yield* BrowserHost.mountEffect(
      island,
      { id: 'tm000003', root, text: 'Minimap in the editor', threads: options.threads ?? threads, lead: options.lead ?? false },
      element,
      { head: false },
    )

    return { element, asked }
  })

describe("the threads of a task's sheet", () => {
  it.effect('each linked thread says who started it and whether it runs, and offers Share to who may share it', () =>
    Effect.gen(function* () {
      const { element } = yield* mount({ fixtures: facts })
      yield* until(element, '[data-work-linked="t-1"] [data-work-linked-meta="running"]', node => node?.textContent === 'Robin · Running')
      yield* until(element, '[data-work-linked="t-2"] [data-work-linked-meta="idle"]', node => node?.textContent === 'Robin')
      yield* until(element, '[data-work-linked-share="t-2"]')
      // An icon, so its name is the only thing it says: the same words the tooltip shows, and no label beside the glyph.
      const share = element.querySelector('[data-work-linked-share="t-2"]')
      assert.strictEqual(share?.getAttribute('aria-label'), 'Share this thread…')
      assert.strictEqual(share?.getAttribute('data-tip'), 'Share this thread…')
      assert.strictEqual(share?.textContent, '')
    }).pipe(Effect.scoped),
  )

  it.effect('a thread the reader started names nobody, and still says that it runs', () =>
    Effect.gen(function* () {
      const before = viewer.participant
      viewer.participant = Option.some('p-robin')
      yield* Effect.addFinalizer(() => Effect.sync(() => (viewer.participant = before)))
      const { element } = yield* mount({ fixtures: facts })
      yield* until(element, '[data-work-linked="t-1"] [data-work-linked-meta="running"]', node => node?.textContent === 'Running')
      yield* until(element, '[data-work-linked-share="t-2"]')
      assert.isNull(element.querySelector('[data-work-linked="t-2"] [data-work-linked-meta]'))
    }).pipe(Effect.scoped),
  )

  it.effect('with members, participants and runs off it still lists, starts and links, and offers no Share', () =>
    Effect.gen(function* () {
      const { element } = yield* mount({ fixtures: [] })
      yield* until(element, '[data-work-linked-open="t-2"]')
      assert.isNull(element.querySelector('[data-work-linked-share]'))
      assert.isNull(element.querySelector('[data-work-linked-meta]'))
      assert.isNull(element.querySelector('[role="alert"]'))
      assert.isNotNull(element.querySelector('[data-work-threads-action="start"]'))
      assert.isNotNull(element.querySelector('[data-work-threads-action="link"]'))
    }).pipe(Effect.scoped),
  )

  it.effect('Unlink leaves Undo in the row, and Undo links the thread again', () =>
    Effect.gen(function* () {
      const { element, asked } = yield* mount({ fixtures: links })
      yield* press(element, '[data-work-linked-unlink="t-1"]')
      yield* until(element, '[data-work-linked-removed="t-1"]')
      assert.strictEqual(element.querySelector('[data-work-threads]')?.getAttribute('data-work-threads'), '1')
      yield* press(element, '[data-work-linked-undo="t-1"]')
      yield* until(element, '[data-work-linked="t-1"]')
      assert.deepStrictEqual(asked, [
        { id: 'workstream.unlink', input: { threadId: 't-1', nodes: ['tm000003'] } },
        { id: 'workstream.link', input: { threadId: 't-1', nodes: ['tm000003'], root } },
      ])
      // The row is back where it was, not at the end.
      assert.deepStrictEqual(
        [...element.querySelectorAll('[data-work-linked]')].map(node => node.getAttribute('data-work-linked')),
        ['t-1', 't-2'],
      )
    }).pipe(Effect.scoped),
  )

  it.effect('an Unlink that fails puts the row back and says why', () =>
    Effect.gen(function* () {
      const { element } = yield* mount({ fixtures: [] })
      yield* press(element, '[data-work-linked-unlink="t-1"]')
      yield* until(element, '[role="alert"]')
      yield* until(element, '[data-work-linked="t-1"]')
    }).pipe(Effect.scoped),
  )

  it.effect('a task with no thread says so, and a started one joins the list', () =>
    Effect.gen(function* () {
      const { element, asked } = yield* mount({
        threads: [],
        lead: true,
        fixtures: [
          {
            operation: 'workstream.start',
            reply: { ok: true, output: { threadId: 't-9', nodes: [], sources: [], title: 'Minimap in the editor' } },
          },
        ],
      })
      yield* until(element, '[data-work-threads-empty]')
      yield* press(element, '[data-work-threads-action="start"]')
      yield* until(element, '[data-work-linked="t-9"]')
      assert.deepStrictEqual(asked, [{ id: 'workstream.start', input: { nodes: ['tm000003'], root } }])
    }).pipe(Effect.scoped),
  )
})
