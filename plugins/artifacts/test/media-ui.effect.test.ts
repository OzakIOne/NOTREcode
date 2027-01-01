import { NearView } from '@notrecode/web-plugin/reach-edge'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { ZoomImage } from '@notrecode/threads/web/image-zoom'
import { IslandEvents } from '@notrecode/web-plugin'
import { toasts } from '@notrecode/web-plugin/toast'
import { Effect } from 'effect'
import type { MediaItem } from '../src/contracts.ts'
import { allMediaCommand, mediaCommand, mediaMenuItem, mediaPanel } from '../src/ui-metadata.ts'
import mediaIsland, {
  DecodeSwaps,
  LoadFolder,
  LoadMedia,
  LoadThumbs,
  Media,
  MediaEvents,
  MediaMessage,
  MediaNoDeps,
  mediaUrl,
  LoadOlder,
} from '../src/ui/media.ts'

/**
 * The Media panel: every picture, card and file of a thread as Google Photos' day-grouped grid, newest at the top
 * of the grid. Writing-plugins rule 7: two panels read their own thread and keep their own filters. The viewer steps
 * through what the grid shows, and Jump to message is two page commands, opening the thread and revealing the message.
 */

const day = (date: number, hour: number, minute = 0) => new Date(2026, 11, date, hour, minute).getTime()

const item = (over: Partial<MediaItem> & Pick<MediaItem, 'id' | 'name'>): MediaItem => ({
  thread: 'thread-a',
  threadTitle: 'Fix the header',
  messageId: over.id.split(':')[0] ?? over.id,
  seq: 1,
  turn: 1,
  at: day(4, 10),
  sender: { id: 'alice', kind: 'human' },
  kind: 'screenshot',
  source: 'attachment',
  uri: `artifact:sha256:${over.id.replace(/\W/gu, '').padEnd(64, '0')}`,
  mediaType: 'image/png',
  width: 1280,
  height: 800,
  src: 'data:image/png;base64,AAAA',
  pair: null,
  ...over,
})

const before = item({ id: 'm1:0', name: 'before.png', pair: 'before', at: day(4, 10) })
const after = item({ id: 'm1:1', name: 'after.png', pair: 'after', at: day(4, 10) })
const card = item({
  id: 'm2:0',
  name: 'plan.html',
  kind: 'card',
  mediaType: 'text/html',
  width: null,
  height: null,
  sender: { id: 'claude', kind: 'agent' },
  turn: 1,
  at: day(5, 9),
})
const named = item({
  id: 'm3:0',
  name: 'phone.png',
  kind: 'screenshot',
  source: 'named',
  uri: 'docs/phone.png',
  src: null,
  mediaType: null,
  width: null,
  height: null,
  sender: { id: 'claude', kind: 'agent' },
  turn: 2,
  at: day(5, 11),
})
/** What `artifacts.media` answers: newest first. */
const threadA = [named, card, after, before]
const other = item({ id: 'n1:0', name: 'other.png', thread: 'thread-b', threadTitle: 'Other' })

const loaded = (scope: string, items: ReadonlyArray<MediaItem>, instance = 'p1') => MediaMessage.Loaded({ instance, scope, items: [...items] })

describe('the Media panel', () => {
  it.effect('its entries: a thread panel kind, the thread ⋯ entry, and an all-threads palette command', () =>
    Effect.sync(() => {
      assert.deepInclude(mediaPanel, { _tag: 'PanelKind', id: 'media', params: ['threadId', 'folder'], multiple: true })
      assert.deepStrictEqual(mediaPanel.source, { _tag: 'Island', module: '@notrecode/artifacts/ui/media' })
      assert.deepStrictEqual(mediaCommand.run, { _tag: 'OpenPanel', kind: 'media', params: { threadId: '{input.threadId}' } })
      // Never an empty thread: the layout hands such a panel the focused thread, or draws nothing with none focused.
      assert.deepStrictEqual(allMediaCommand.run, { _tag: 'OpenPanel', kind: 'media', params: { threadId: 'all' } })
      assert.deepInclude(mediaMenuItem, { menu: 'tab', command: 'page.artifacts.media', input: { threadId: '{threadId}' } })
      assert.strictEqual(mediaIsland.component, Media)
      assert.strictEqual(MediaEvents, IslandEvents)
    }),
  )

  it.effect('opens the folder directly, requests only visible thumbnails and keeps errors distinct from empty', () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(MediaNoDeps, {})
      scene
        .resolve(mediaUrl.reading, mediaUrl.defaults)
        .resolve(LoadMedia, MediaMessage.FolderOpened({ scope: 't1', instance: 'p' }))
        .resolve(LoadFolder, MediaMessage.Files({ paths: ['.tmp/test.png'], next: null, error: '' }))
        .mounted(NearView, true)
        .expectExact(LoadThumbs.make({ wanted: [{ thread: 't1', uri: '.tmp/test.png' }] }))
        .resolve(LoadThumbs, MediaMessage.Thumbs({ read: { 't1\n.tmp/test.png': 'data:image/png;base64,AAAA' }, failed: {} }))
        .expect(Locator.attr('data-media-folder-count'))
        .toHaveText('1 picture in .tmp')
      const failed = yield* HtmlScene.make(MediaNoDeps, {})
      failed
        .resolve(mediaUrl.reading, mediaUrl.defaults)
        .resolve(LoadMedia, MediaMessage.Failed({ message: 'Read failed' }))
        .expect(Locator.attr('data-media-error'))
        .toHaveCount(1)
        .expect(Locator.attr('data-media-empty'))
        .toHaveCount(0)
    }),
  )

  it.effect('two panels: each draws its own thread by day, and a filter in one leaves the other alone', () =>
    Effect.gen(function* () {
      const one = yield* HtmlScene.make(MediaNoDeps, {})
      const two = yield* HtmlScene.make(MediaNoDeps, {})
      one
        .resolve(mediaUrl.reading, mediaUrl.defaults)
        .resolve(LoadMedia, loaded('thread-a', threadA))
        .resolve(LoadThumbs, MediaMessage.Thumbs({ read: { 'thread-a\ndocs/phone.png': 'data:image/png;base64,AAAA' }, failed: {} }))
        .expect(Locator.attr('data-media-scope'))
        .toHaveAttribute('data-media-scope', 'thread-a')
        .expect(Locator.attr('data-media-day'))
        .toHaveCount(2)
        // A message's two pictures are one before/after tile; the card and the named image are their own.
        .expect(Locator.attr('data-media-tile'))
        .toHaveCount(3)
        .expect(Locator.attr('data-media-pair'))
        .toHaveCount(1)
        .expect(Locator.attr('data-media-tile', 'm3:0'))
        .toHaveAttribute('aria-label', /Screenshot phone\.png, turn 2, from claude/u)
        .expect(Locator.attr('data-media-scroller'))
        .toHaveAttribute('data-media-order', 'newest')
      two
        .resolve(mediaUrl.reading, mediaUrl.defaults)
        .resolve(LoadMedia, loaded('thread-b', [other], 'p2'))
        .expect(Locator.attr('data-media-tile'))
        .toHaveCount(1)
      one
        .click(Locator.attr('data-media-filter'))
        .click(Locator.attr('data-media-sender', 'agent'))
        .resolve(mediaUrl.writing, undefined)
        .expect(Locator.attr('data-media-tile'))
        .toHaveCount(2)
        .expect(Locator.attr('data-media-tile', 'm1:0'))
        .toBeAbsent()
      two.expect(Locator.attr('data-media-tile', 'n1:0')).toExist().expect(Locator.attr('data-media-filter')).toHaveAttribute('aria-expanded', 'false')
    }),
  )

  it.effect('Media anchors zoom to the pointer, clamps a drag and forgets both sides when stepping away', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(MediaNoDeps, {})
      const box = { width: 400, height: 300 }
      const gesture = { _tag: 'Zoomed', factor: 2, cx: 80, cy: 120, box } as const
      s.resolve(mediaUrl.reading, mediaUrl.defaults)
        .resolve(LoadMedia, loaded('thread-a', [card, after, before]))
        .send(MediaMessage.Opened({ id: before.id }))
        .resolve(mediaUrl.writing, undefined)
        .send(MediaMessage.PictureGesture({ id: after.id, gesture }))
      assert.deepStrictEqual(s.model.pictures[after.id], { uri: after.id, scale: 2, x: -80, y: -120 })
      assert.isUndefined(s.model.pictures[before.id])
      s.send(MediaMessage.PictureGesture({ id: after.id, gesture: { _tag: 'Panned', dx: -900, dy: 500, box } }))
      assert.deepStrictEqual(s.model.pictures[after.id], { uri: after.id, scale: 2, x: -400, y: 0 })
      s.send(MediaMessage.PictureGesture({ id: before.id, gesture }))
        .send(MediaMessage.Stepped({ delta: -1 }))
        .resolve(mediaUrl.writing, undefined)
        .send(MediaMessage.PictureGesture({ id: after.id, gesture }))
      assert.strictEqual(s.model.open, card.id)
      assert.deepStrictEqual(s.model.pictures, {})
    }),
  )

  it.effect('the viewer steps through the grid, shows a pair side by side, and Jump to message opens the thread there', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(MediaNoDeps, {})
      s.resolve(mediaUrl.reading, mediaUrl.defaults)
        .resolve(LoadMedia, loaded('thread-a', threadA))
        .resolve(LoadThumbs, MediaMessage.Thumbs({ read: {}, failed: { 'thread-a\ndocs/phone.png': 'the path is outside the workspace' } }))
        .expect(Locator.attr('data-media-unreadable', 'm3:0'))
        .toHaveAttribute('data-tip', 'the path is outside the workspace')
        .click(Locator.attr('data-media-tile', 'm1:0'))
        .resolve(mediaUrl.writing, undefined)
        .expectMount(ZoomImage({ uri: 'm1:0' }))
        .expectMount(ZoomImage({ uri: 'm1:1' }))
        .expect(Locator.attr('data-media-viewer'))
        .toHaveAttribute('data-media-viewer', 'm1:0')
        .expect(Locator.attr('data-media-compare'))
        .toExist()
        .expect(Locator.attr('data-media-title'))
        .toHaveText('Before and after · before.png → after.png')
        .expect(Locator.attr('data-media-facts'))
        .toHaveText(/^3 of 3 · #1 · alice · /u)
        // The pair is one stop: ← goes from it to the next tile, never to its own after side.
        .click(Locator.attr('data-media-previous'))
        .resolve(mediaUrl.writing, undefined)
        .expect(Locator.attr('data-media-viewer'))
        .toHaveAttribute('data-media-viewer', 'm2:0')
        .click(Locator.attr('data-media-jump'))
        .emitted(
          IslandEvents.RunCommand({ command: 'thread.open', input: { threadId: 'thread-a', title: 'Fix the header' } }),
          IslandEvents.RunCommand({ command: 'timeline.message.reveal', input: { messageId: 'm2' } }),
        )
        .resolve(mediaUrl.writing, undefined)
        .expect(Locator.attr('data-media-viewer'))
        .toHaveAttribute('data-media-viewer', '')
    }),
  )

  it.effect('only the visible end asks for older items, including after a sparse page', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(MediaNoDeps, {})
      s.resolve(mediaUrl.reading, mediaUrl.defaults)
        .resolve(LoadMedia, MediaMessage.Loaded({ instance: 'p1', scope: 'thread-a', items: [], cursor: 'older' }))
        .expect(Locator.attr('data-media-empty'))
        .toBeAbsent()
        .mounted(NearView, true)
        .expectExact(LoadOlder.make({ scope: 'thread-a', cursor: 'older' }))
        .resolve(LoadOlder, MediaMessage.Appended({ items: [card], cursor: null }))
        .expect(Locator.attr('data-media-tile'))
        .toHaveCount(1)
        .expect(Locator.attr('data-media-end'))
        .toBeAbsent()
    }),
  )

  it.effect('a copied image reports through the page toast, not a line over the grid', () =>
    Effect.gen(function* () {
      const heard: Array<string> = []
      const stop = toasts.subscribe(input => heard.push(input.message))
      const s = yield* Story.make(MediaNoDeps, {})
      s.resolve(mediaUrl.reading, mediaUrl.defaults)
        .resolve(LoadMedia, loaded('thread-a', []))
        .send(MediaMessage.CopySettled({ copied: true }))
      assert.strictEqual(s.model.notice, '')
      assert.deepStrictEqual(heard, ['Copied.'])
      stop()
    }),
  )

  it.effect('a refresh that re-signs a served picture keeps its old address until the new one is decoded', () =>
    Effect.gen(function* () {
      const served = (token: string) => item({ id: 'm1:0', name: 'shot.png', src: `/artifacts/a?token=${token}` })
      const s = yield* Story.make(MediaNoDeps, {})
      s.resolve(mediaUrl.reading, mediaUrl.defaults)
        .resolve(LoadMedia, loaded('thread-a', [served('1.aa')]))
        .resolve(LoadThumbs, MediaMessage.Thumbs({ read: {}, failed: {} }))
        .send(MediaMessage.Reloaded({ items: [served('2.bb')] }))
      assert.strictEqual(s.model.items[0]?.src, '/artifacts/a?token=1.aa')
      s.resolve(DecodeSwaps, MediaMessage.Decoded({ swaps: { 'm1:0': '/artifacts/a?token=2.bb' } }))
      assert.strictEqual(s.model.items[0]?.src, '/artifacts/a?token=2.bb')
    }),
  )

  it.effect('an unreadable file says why, and Remove from media keeps it out of this panel (r84)', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(MediaNoDeps, {})
      s.resolve(mediaUrl.reading, mediaUrl.defaults)
        .resolve(LoadMedia, loaded('thread-a', threadA))
        .resolve(
          LoadThumbs,
          MediaMessage.Thumbs({ read: {}, failed: { 'thread-a\ndocs/phone.png': 'This file is gone.' }, gone: ['thread-a\ndocs/phone.png'] }),
        )
        .expect(Locator.attr('data-media-unreadable-card'))
        .toBeAbsent()
        .click(Locator.attr('data-media-filter'))
        .click(Locator.attr('data-media-gone'))
        .resolve(mediaUrl.writing, undefined)
        .click(Locator.attr('data-media-clear'))
        .resolve(mediaUrl.writing, undefined)
        .expect(Locator.attr('data-media-unreadable-card'))
        .toBeAbsent()
        .click(Locator.attr('data-media-undo'))
        .resolve(mediaUrl.writing, undefined)
        .expect(Locator.attr('data-media-unreadable-card'))
        .toExist()
        .expect(Locator.text('This file is gone.'))
        .toExist()
        .expect(Locator.text('docs/phone.png'))
        .toExist()
        .expect(Locator.attr('data-media-tile'))
        .toHaveCount(3)
        .click(Locator.attr('data-media-remove', 'm3:0'))
        .resolve(mediaUrl.writing, undefined)
        .expect(Locator.attr('data-media-tile', 'm3:0'))
        .toBeAbsent()
        .expect(Locator.attr('data-media-tile'))
        .toHaveCount(2)
    }),
  )

  it.effect('a picture the browser cannot fetch leaves the grid instead of drawing a broken image', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(MediaNoDeps, {})
      s.resolve(mediaUrl.reading, mediaUrl.defaults)
        .resolve(LoadMedia, loaded('', [other, card]))
        .expect(Locator.attr('data-media-tile'))
        .toHaveCount(2)
        .fire(Locator.inside(Locator.attr('data-media-tile', 'n1:0'), Locator.tag('img')), 'error')
        .expect(Locator.attr('data-media-tile', 'n1:0'))
        .toBeAbsent()
        .expect(Locator.attr('data-media-tile'))
        .toHaveCount(1)
    }),
  )

  it.effect('a link names the filters and the open item, and a panel with no thread is All media', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(MediaNoDeps, {})
      s.resolve(mediaUrl.reading, { ...mediaUrl.defaults, kind: 'card', open: 'm2:0' })
        .resolve(LoadMedia, loaded('', [...threadA, other]))
        .expect(Locator.attr('data-media-tile'))
        .toHaveCount(1)
        .expect(Locator.attr('data-media-scroller'))
        .toHaveAttribute('data-media-order', 'newest')
        .expect(Locator.attr('data-media-viewer'))
        .toHaveAttribute('data-media-viewer', 'm2:0')
        .expect(Locator.attr('data-panel-title'))
        .toHaveText('All media')
    }),
  )
})
