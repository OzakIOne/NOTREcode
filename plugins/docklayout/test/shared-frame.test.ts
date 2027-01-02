// @vitest-environment happy-dom
import { describe, expect, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import type { IslandParams } from '@notrecode/web-plugin'
import type { FrameState, FrameStateAt } from '@notrecode/web-plugin/frame-state'
import type { PageStateValues } from '@notrecode/web-plugin/sandboxed-page'
import { Deferred, Effect, FileSystem, Path, type Schema, Stream } from 'effect'
import { contributeUi } from '@notrecode/runtime-contracts/ui'
import { uiContributions } from '@notrecode/runtime-contracts/ui-contribution'
import { documentVersion, emptyLayout, Layouts } from '@notrecode/runtime-contracts/layout'
import { uiHostPlugin } from '@notrecode/runtime-contracts/ui-host'
import { layoutPlugin } from '../src/plugin.ts'
import { createRegistry } from '../src/ui/body.ts'
import { PluginUi } from '../src/ui/sources.ts'
import { exposureBase, services } from './harness.ts'
import { appeared } from '@notrecode/web-testing/appeared'
import { mounted } from './ui-host.ts'

/**
 * A plugin's sandboxed panel that declares `shared` keeps its values in its thread's shared panel, through the same
 * `notre.state` messages an agent's page sends (plans/work/pages-that-remember.md, slice 6). The panel is named by the
 * declaration and the panel's params: what the frame sends never chooses a thread, and it never calls `sharedPanels.*`.
 */

/** What the host asked for, what the frame sent through the port, and the frame's posting function. */
const recordingState = (notice: string | null) => {
  const received: Array<unknown> = []
  const posts: Array<(message: PageStateValues) => void> = []
  let detached = 0
  const asked: Array<FrameStateAt> = []
  const frameState = (at: FrameStateAt) =>
    Effect.sync((): FrameState => {
      asked.push(at)
      return {
        port: {
          attach: post => {
            posts.push(post)
            return { receive: data => received.push(data), detach: () => detached++ }
          },
          withoutScripts: () => undefined,
        },
        notice: Stream.succeed(notice),
      }
    })
  return { received, posts, asked, detachedCount: () => detached, frameState }
}

const boardPanel = (shared: { readonly kind: string; readonly id?: string }) =>
  definePlugin({
    id: 'graph',
    version: '1.0.0',
    setup: Effect.succeed([
      contributeUi({
        plugin: 'graph',
        entries: [{ _tag: 'PanelKind', plugin: 'graph', id: 'graph.board', title: 'Board', source: { _tag: 'Frame', path: 'ui/boards/main.html', shared } }],
      }),
    ]),
  })

const mountBoard = (options: {
  readonly shared: { readonly kind: string; readonly id?: string }
  readonly params: Readonly<Record<string, string>>
  readonly frameState?: ((at: FrameStateAt) => Effect.Effect<FrameState>) | undefined
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped()
    yield* fs.makeDirectory(path.join(root, 'ui', 'boards'), { recursive: true })
    yield* fs.writeFileString(path.join(root, 'ui', 'boards', 'main.html'), '<!doctype html><p>board</p>')
    const kernel = yield* makeKernel([exposureBase, uiHostPlugin({ folders: { graph: path.join(root, 'ui') } }), layoutPlugin(), boardPanel(options.shared)])
    const registry = createRegistry<IslandParams>()
    PluginUi.registerContributions({
      registry,
      entries: yield* kernel.invoke(uiContributions, {}),
      invoke: (operation, input) => kernel.invoke(operation, input),
      grants: PluginUi.grantTable([{ id: 'graph', exposes: ['graph.*'], calls: ['sharedPanels.*'] }]),
      frameState: options.frameState,
    })
    const layout = Layouts.openPanel(emptyLayout, { kind: 'graph.board', params: options.params })
    const emitted = yield* Deferred.make<Schema.Json>()
    const element = yield* mounted({ registry, defaultDocument: () => ({ version: documentVersion, layout, states: {} }) }, message => {
      if (message._tag === 'BodyEmitted') Deferred.doneUnsafe(emitted, Effect.succeed(message.event))
    })
    const frame = yield* appeared(element, 'iframe[data-wb-frame="Board"]')
    // happy-dom loads no frame page over the network: a `srcdoc` gives the frame a window of its own to talk from.
    frame.setAttribute('srcdoc', '<p>board</p>')
    const frameWindow = frame instanceof HTMLIFrameElement ? frame.contentWindow : null
    if (frameWindow === null) return yield* Effect.die('the frame has no window')
    /** Posts `data` to the page as the frame would, from its opaque origin unless told otherwise. */
    const send = (data: Schema.Json, origin = 'null') => window.dispatchEvent(new MessageEvent('message', { data, origin, source: frameWindow }))
    /** Resolves with the page's next message to the frame of `type`, after `act` ran. */
    const next = (type: string, act: () => void) =>
      Effect.callback<unknown>(resume => {
        const onAnswer = (event: MessageEvent) => {
          if (typeof event.data !== 'object' || event.data === null || event.data.type !== type) return
          frameWindow.removeEventListener('message', onAnswer)
          resume(Effect.succeed(event.data))
        }
        frameWindow.addEventListener('message', onAnswer)
        act()
        return Effect.sync(() => frameWindow.removeEventListener('message', onAnswer))
      })

    return { element, frame, send, next, emitted }
  })

describe('a plugin panel that shares its values', () => {
  it.effect('opens the declared panel of its own thread and passes its state messages through the port, from its frame alone', () =>
    Effect.gen(function* () {
      const state = recordingState('Saved for everyone in this thread')
      const board = yield* mountBoard({ shared: { kind: 'board', id: 'board' }, params: { threadId: 't1', board: 'roadmap' }, frameState: state.frameState })
      const line = yield* appeared(board.element, '[data-wb-frame-notice]')
      expect(line.getAttribute('role')).toBe('status')
      expect(line.textContent).toBe('Saved for everyone in this thread')
      expect(board.element.querySelector('[data-wb-frame-shared="board"] iframe[data-wb-frame="Board"]')).not.toBeNull()
      expect(state.asked).toEqual([{ thread: 't1', kind: 'board', id: 'roadmap', plugin: 'graph' }])

      // A message from another origin is a frame that navigated away: the port never hears it.
      board.send({ type: 'notre.state-on' }, 'https://elsewhere.example')
      expect(state.received).toEqual([])
      board.send({ type: 'notre.state-on' })
      board.send({ type: 'notre.state-set', n: 1, key: 'a', value: 1, pressed: false, at: 0 })
      expect(state.received).toEqual([{ type: 'notre.state-on' }, { type: 'notre.state-set', n: 1, key: 'a', value: 1, pressed: false, at: 0 }])
      const values: PageStateValues = { type: 'notre.state-values', post: 1, seen: 0, values: { a: 1 } }
      expect(yield* board.next('notre.state-values', () => state.posts[0]?.(values))).toEqual(values)

      // A frame that loads again starts over on a new attachment.
      board.send({ type: 'notre.state-on' })
      expect(state.posts).toHaveLength(2)
      expect(state.detachedCount()).toBe(1)
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  it.effect('hears a frame that asked for its values before its panel was open', () =>
    Effect.gen(function* () {
      const state = recordingState(null)
      const opening = yield* Deferred.make<void>()
      const asked = yield* Deferred.make<void>()
      const board = yield* mountBoard({
        shared: { kind: 'board' },
        params: { threadId: 't1' },
        frameState: at => Deferred.succeed(asked, undefined).pipe(Effect.andThen(Deferred.await(opening)), Effect.andThen(state.frameState(at))),
      })
      yield* Deferred.await(asked)
      // The page script asks once, when it loads: another origin's message is still nobody's ask.
      board.send({ type: 'notre.state-on' }, 'https://elsewhere.example')
      board.send({ type: 'notre.state-on' })
      expect(state.received).toEqual([])
      yield* board.next('notre.init', () => Deferred.doneUnsafe(opening, Effect.void))
      expect(state.received).toEqual([{ type: 'notre.state-on' }])
      expect(state.posts).toHaveLength(1)
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  it.effect('never calls the shared panels itself, even when the plugin was granted them', () =>
    Effect.gen(function* () {
      const state = recordingState(null)
      const board = yield* mountBoard({ shared: { kind: 'board' }, params: { threadId: 't1' }, frameState: state.frameState })
      expect(state.asked).toEqual([{ thread: 't1', kind: 'board', id: 'board', plugin: 'graph' }])
      expect(
        yield* board.next('notre.result', () =>
          board.send({ type: 'notre.invoke', id: 'r1', operation: 'sharedPanels.set', input: { thread: 't2', kind: 'board', id: 'board', values: {} } }),
        ),
      ).toEqual({
        type: 'notre.result',
        id: 'r1',
        ok: false,
        error: {
          message: "sharedPanels.set is not called from a plugin's frame",
          hint: 'Declare `shared` on the frame source and keep the values with notre.state; the page saves them in that panel.',
        },
      })
      expect(board.element.querySelector('[data-wb-frame-notice]')).toBeNull()
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  it.effect('opens panels of its own thread only', () =>
    Effect.gen(function* () {
      const state = recordingState(null)
      const board = yield* mountBoard({ shared: { kind: 'board' }, params: { threadId: 't1' }, frameState: state.frameState })
      board.send({ type: 'notre.open', kind: 'thread', params: { threadId: 't2' } })
      board.send({ type: 'notre.open', kind: 'plugin', params: { plugin: 'graph' } })
      expect(yield* Deferred.await(board.emitted)).toEqual({ _tag: 'OpenPanel', kind: 'plugin', params: { plugin: 'graph', threadId: 't1' } })
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  it.effect('on a page that cannot keep values says so under the frame', () =>
    Effect.gen(function* () {
      const board = yield* mountBoard({ shared: { kind: 'board' }, params: { threadId: 't1' } })
      expect((yield* appeared(board.element, '[data-wb-frame-notice]')).textContent).toBe(
        'Changes here are not saved: this page cannot keep a plugin panel’s values. Update the web app.',
      )
    }).pipe(Effect.scoped, Effect.provide(services)),
  )
})
