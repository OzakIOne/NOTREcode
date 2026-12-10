// @vitest-environment happy-dom
import type { Thread } from '../src/contracts.ts'
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Menu, MenuEvents } from '@effect/ui-kit'
import { Subscription } from '@effect/ui'
import { Effect, Option } from 'effect'
import { viewer } from '@maocode/web-plugin/viewer'
import { IslandEvents } from '@maocode/web-plugin'
import { pageMenuItems } from '@maocode/web-plugin/menu-items'
import { shellChannel } from '@maocode/web-plugin/shell-channel'
import {
  ArchiveSelected,
  ExpireToast,
  LoadThreadsPage,
  CopyLink,
  MarkThread,
  ReadClock,
  RemoveProject,
  RenameThread,
  SearchThreads,
  SelectRenameTitle,
  ThreadListMessage,
  ThreadListNoDeps,
  UnarchiveThread,
  UndoSelected,
} from '../src/ui/thread-list.ts'

/**
 * The sidebar's thread list as an Effect UI component: its page, its paging cursor, its search, its presets and the
 * row actions. These replace the Foldkit body's cases now that the rows are an island (`plans/30-effect-ui.md`, phase 3).
 */

const thread = (id: string, updatedAt: number, archivedAt: number | null = null): Thread => ({
  id,
  title: id,
  project: null,
  createdBy: { id: 'web-dev', kind: 'human', installation: null },
  createdAt: 1,
  updatedAt,
  archivedAt,
  forkedFrom: null,
  importedFrom: null,
})

/** A row's facts (`threads.facts`): only `unread` and `empty` differ between rows here. */
const fact = (id: string, unread: boolean, empty = false) => ({
  thread: id,
  unread,
  state: 'idle' as const,
  activity: '',
  notified: 0,
  jobs: 0,
  subagents: 0,
  pinned: false,
  done: false,
  snoozedUntil: null,
  parent: null,
  empty,
  host: '',
  waitingOn: '',
})

/** A story whose first page is already loaded: the init's read resolved, so later commands assert exactly. */
const loaded = (threads: ReadonlyArray<Thread> = [], next: string | null = null) =>
  Effect.gen(function* () {
    const s = yield* Story.make(ThreadListNoDeps, {})
    s.resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads, next, append: false, empty: [] }))
    // Two clock reads wait here: the init's own, and the one the received page asks for to keep the row ages honest.
    s.resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
    s.resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
    return s
  })

/**
 * The same first page in a scene, so the row controls can be clicked as a person clicks them. `facts: 'pending'` leaves
 * `threads.facts` unanswered; by default it answered with nothing to say about the rows.
 */
const loadedScene = (threads: ReadonlyArray<Thread>, options: { readonly facts: 'read' | 'pending' } = { facts: 'read' }) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(ThreadListNoDeps, {})
    s.resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads, next: null, append: false, empty: [] }))
    s.resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
    s.resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
    if (options.facts === 'read')
      s.subscription(Subscription.keyOf('facts', [threads.map(each => each.id).join(','), 0]), ThreadListMessage.LoadedFacts({ facts: [] }))
    return s
  })

type LoadedScene = Effect.Success<ReturnType<typeof loadedScene>>

/**
 * Picks a row-menu entry as a person does: the row's `⋯` opens the menu for that row, and the menu (ui-kit's, a child a
 * scene does not run) reports the pick. What the menu draws and its keys are the browser tests' (`thread-list-archived`).
 */
const pick = (s: LoadedScene, threadId: string, value: string) => {
  s.click(Locator.attr('data-row-actions', threadId))
  s.childEmit(Menu, 'row-menu', MenuEvents.Picked({ value }))
}

/** Picks an entry of the filters popover (a preset, an order, a grouping, Select threads) as the menu reports it. */
const listOption = (s: LoadedScene, value: string) => {
  s.childEmit(Menu, 'list-filters', MenuEvents.Picked({ value }))
}

// Multiplayer M8: an invitation's guest acts only on its thread; its list offers no New thread, no project `+`, no Add project.
describe('a guest’s thread list', () => {
  it.effect('offers no way to start a thread or add a project to an invitation’s guest', () =>
    Effect.gen(function* () {
      const owner = yield* loadedScene([thread('a', 2)])
      owner.expect(Locator.attr('id', 'new-thread')).toHaveCount(1)
      viewer.participant = Option.some('guest:inv_a:1')
      const guest = yield* loadedScene([thread('a', 2)])
      guest.expect(Locator.attr('id', 'new-thread')).toBeAbsent()
      guest.expect(Locator.attr('data-project-new')).toBeAbsent()
      guest.expect(Locator.attr('data-add-project')).toBeAbsent()
    }).pipe(Effect.ensuring(Effect.sync(() => void (viewer.participant = Option.none())))),
  )
})

describe('the thread list pages and searches', () => {
  it.effect('replaces the first page, appends the next one without duplicates, and reads the clock after each', () =>
    Effect.gen(function* () {
      const s = yield* loaded([thread('a', 2), thread('b', 1)], 'cursor-1')
      assert.deepStrictEqual(
        s.model.threads.map(entry => entry.id),
        ['a', 'b'],
      )
      assert.strictEqual(s.model.next, 'cursor-1')
      s.send(ThreadListMessage.ReachedEnd())
        .expectExact(LoadThreadsPage.make({ cursor: 'cursor-1', append: true }))
        .check(current => assert.strictEqual(current.model.loadingMore, true))
        .resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads: [thread('b', 1), thread('c', 0)], next: null, append: true, empty: [] }))
        .expectExact(ReadClock.make())
        .resolve(ReadClock, ThreadListMessage.Ticked({ now: 11_000 }))
        .check(current => {
          assert.deepStrictEqual(
            current.model.threads.map(entry => entry.id),
            ['a', 'b', 'c'],
          )
          assert.strictEqual(current.model.next, null)
          assert.strictEqual(current.model.loadingMore, false)
        })
    }),
  )

  it.effect('asks for the next page only while one exists, and not while another is loading', () =>
    Effect.gen(function* () {
      const s = yield* loaded([thread('a', 2)], null)
      s.send(ThreadListMessage.ReachedEnd()).expectNone()
      s.check(current => assert.strictEqual(current.model.loadingMore, false))
    }),
  )

  it.effect('types a query, searches once it rests, shows the hits and clears on Escape', () =>
    Effect.gen(function* () {
      const s = yield* loaded([thread('a', 2)])
      s.send(ThreadListMessage.TypedQuery({ value: 'Say hi' }))
        .expectExact(SearchThreads.make({ query: 'Say hi' }))
        .check(current => {
          assert.strictEqual(current.model.query, 'Say hi')
          assert.strictEqual(current.model.searching, true)
        })
        .resolve(SearchThreads, ThreadListMessage.FoundHits({ hits: [{ thread: thread('a', 2), snippet: 'Say hi', matches: 1 }] }))
        .check(current => {
          assert.strictEqual(current.model.hits.length, 1)
          assert.strictEqual(current.model.searching, false)
        })
        .send(ThreadListMessage.ClearedQuery())
        .check(current => {
          assert.strictEqual(current.model.query, '')
          assert.deepStrictEqual(current.model.hits, [])
          assert.deepStrictEqual(
            current.model.threads.map(entry => entry.id),
            ['a'],
          )
        })
    }),
  )
})

describe('the thread list tells the shell what was picked', () => {
  it.effect('a picked row selects its thread, in its panel or beside it', () =>
    Effect.gen(function* () {
      const s = yield* loaded([thread('a', 2)])
      s.send(ThreadListMessage.Selected({ threadId: 'a', title: 'Alpha', newTab: false })).emitted(
        IslandEvents.RunCommand({ command: 'thread.open', input: { threadId: 'a', title: 'Alpha' } }),
      )
      s.send(ThreadListMessage.Selected({ threadId: 'a', title: 'Alpha', newTab: true })).emitted(
        IslandEvents.RunCommand({ command: 'thread.open', input: { threadId: 'a', title: 'Alpha', newTab: true } }),
      )
      s.send(ThreadListMessage.StartedNew()).emitted(IslandEvents.RunCommand({ command: 'thread.new', input: {} }))
    }),
  )

  it.effect('a section another plugin draws under the list opens its rows through the list (a DSH session)', () =>
    Effect.gen(function* () {
      const s = yield* loaded([thread('a', 2)])
      const open = IslandEvents.RunCommand({ command: 'thread.open', input: { threadId: 'dsh:session-1', title: 'From DSH' } })
      s.send(ThreadListMessage.SectionAsked({ event: open })).emitted(open)
    }),
  )

  it.effect("a project's + starts a thread in that folder; Add project groups by project; Remove forgets the folder only", () =>
    Effect.gen(function* () {
      const s = yield* loaded([thread('a', 2)])
      s.send(ThreadListMessage.StartedIn({ project: '/srv/app' })).emitted(IslandEvents.RunCommand({ command: 'thread.new', input: { project: '/srv/app' } }))
      s.send(ThreadListMessage.ReceivedKnownProjects({ paths: ['/srv/app', '/srv/docs'] }))
      assert.deepStrictEqual(s.model.known, ['/srv/app', '/srv/docs'])
      s.send(ThreadListMessage.AddedProject({ path: '/srv/new' }))
      assert.strictEqual(s.model.group, 'project', 'a folder just added shows under its own header')
      assert.strictEqual(s.model.knownVersion, 1, 'projects.list is read again')
      s.send(ThreadListMessage.RemovedProject({ project: '/srv/docs' })).expectExact(RemoveProject.make({ project: '/srv/docs' }))
      s.resolve(RemoveProject, ThreadListMessage.ProjectRemoved({ project: '/srv/docs', error: '' }))
      assert.deepStrictEqual(s.model.known, ['/srv/app'])
      assert.deepStrictEqual(
        s.model.threads.map(each => each.id),
        ['a'],
        'its threads stay',
      )
    }),
  )

  it.effect('an archived row leaves the list, and raises the undo toast (the shell closes its tab from threads.watch)', () =>
    Effect.gen(function* () {
      const s = yield* loaded([thread('a', 2), thread('b', 1)])
      s.send(ThreadListMessage.Archived({ threadId: 'a' }))
        .expectExact(ExpireToast.make({ id: 1 }))
        .check(current => {
          assert.deepStrictEqual(
            current.model.threads.map(entry => entry.id),
            ['b'],
          )
          assert.deepStrictEqual(current.model.toast, { id: 1, message: 'Archived “a”', unarchive: 'a' })
        })
        .resolve(ExpireToast, ThreadListMessage.ToastExpired({ id: 1 }))
    }),
  )
})

describe('the thread list Unread preset', () => {
  it.effect('scene: draws the threads the caller has not read, as threads.facts says, with no inbox of its own', () =>
    Effect.gen(function* () {
      const s = yield* loadedScene([thread('a', 2), thread('b', 1)])
      s.subscription(Subscription.keyOf('facts', ['a,b', 0]), ThreadListMessage.LoadedFacts({ facts: [fact('a', true), fact('b', false)] }))
      listOption(s, 'filter:unread')
      s.expect(Locator.attr('data-thread', 'a')).toExist()
      s.expect(Locator.attr('data-thread', 'b')).toBeAbsent()
    }),
  )
})

describe('the thread list project avatar', () => {
  const inProject = (id: string, project: string): Thread => ({ ...thread(id, 1), project })

  it.effect('scene: a list of one project draws no avatar, since every row would repeat it', () =>
    Effect.gen(function* () {
      const s = yield* loadedScene([inProject('a', '/home/me/project'), inProject('b', '/home/me/project')])
      s.expect(Locator.inside(Locator.attr('data-thread', 'a'), Locator.attr('data-part', 'row-activity'))).toExist()
      s.expect(Locator.attr('data-part', 'row-avatar')).toBeAbsent()
    }),
  )

  it.effect('scene: a list that spans projects draws each row its project avatar', () =>
    Effect.gen(function* () {
      const s = yield* loadedScene([inProject('a', '/home/me/project'), inProject('b', '/home/me/other')])
      s.expect(Locator.inside(Locator.attr('data-thread', 'a'), Locator.attr('data-part', 'row-avatar'))).toHaveText('PR')
      s.expect(Locator.inside(Locator.attr('data-thread', 'b'), Locator.attr('data-part', 'row-avatar'))).toHaveText('OT')
    }),
  )
})

describe('the thread list empty drafts', () => {
  it.effect('scene: a page that names its empty threads draws a draft in Empty drafts on the first draw, under Idle never', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadListNoDeps, {})
      // The page is read before any fact: a thread nothing was sent in is already known to be a draft.
      s.resolve(
        LoadThreadsPage,
        ThreadListMessage.ReceivedPage({ threads: [thread('draft', 2), thread('sent', 1)], next: null, append: false, empty: ['draft'] }),
      )
      s.resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
      s.resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
      // The first frame: the draft is counted in the folded group, not under Idle; the sent thread waits for its facts.
      s.expect(Locator.inside(Locator.attr('data-section', 'idle'), Locator.attr('data-thread', 'draft'))).toBeAbsent()
      s.expect(Locator.attr('data-thread', 'sent')).toBeAbsent()
      s.expect(Locator.inside(Locator.attr('data-extra-group', 'drafts'), Locator.attr('aria-expanded', 'false'))).toExist()
      s.expect(Locator.inside(Locator.attr('data-extra-group', 'drafts'), Locator.text('1'))).toExist()
      // Folded until opened: the group's own press shows the row there.
      s.expect(Locator.attr('data-thread', 'draft')).toBeAbsent()
      s.click(Locator.inside(Locator.attr('data-extra-group', 'drafts'), Locator.attr('aria-expanded')))
      s.expect(Locator.inside(Locator.attr('data-extra-group', 'drafts'), Locator.attr('data-thread', 'draft'))).toExist()
      // The facts arriving change nothing: they never placed the row, so nothing moves when they land.
      s.subscription(
        Subscription.keyOf('facts', ['draft,sent', 0]),
        ThreadListMessage.LoadedFacts({ facts: [fact('draft', false, true), fact('sent', false)] }),
      )
      s.expect(Locator.inside(Locator.attr('data-section', 'idle'), Locator.attr('data-thread', 'draft'))).toBeAbsent()
      s.expect(Locator.inside(Locator.attr('data-extra-group', 'drafts'), Locator.attr('data-thread', 'draft'))).toExist()
      s.expect(Locator.inside(Locator.attr('data-section', 'idle'), Locator.attr('data-thread', 'sent'))).toExist()
    }),
  )

  it.effect('scene: a thread whose run waits on the person sits under Needs you, first, never under Idle or Active', () =>
    Effect.gen(function* () {
      const s = yield* loadedScene([thread('asks', 2), thread('works', 1)])
      s.subscription(
        Subscription.keyOf('facts', ['asks,works', 0]),
        ThreadListMessage.LoadedFacts({
          facts: [
            { ...fact('asks', false), state: 'waiting', activity: 'Waiting for you', waitingOn: 'question' },
            { ...fact('works', false), state: 'working', activity: 'Thinking' },
          ],
        }),
      )
      s.expect(Locator.inside(Locator.attr('data-section', 'needs-you'), Locator.attr('data-thread', 'asks'))).toExist()
      s.expect(Locator.inside(Locator.attr('data-section', 'needs-you'), Locator.text('Needs you'))).toExist()
      s.expect(Locator.inside(Locator.attr('data-section', 'idle'), Locator.attr('data-thread', 'asks'))).toBeAbsent()
      s.expect(Locator.inside(Locator.attr('data-section', 'active'), Locator.attr('data-thread', 'asks'))).toBeAbsent()
      s.expect(Locator.inside(Locator.attr('data-section', 'active'), Locator.attr('data-thread', 'works'))).toExist()
      // Answered: the turn runs again, so the row goes back to Active with the same facts until they are read again.
      s.subscription('turns', ThreadListMessage.TurnProgress({ step: { threadId: 'asks', state: 'running', refresh: false } }))
      s.expect(Locator.inside(Locator.attr('data-section', 'active'), Locator.attr('data-thread', 'asks'))).toExist()
      s.expect(Locator.attr('data-section', 'needs-you')).toBeAbsent()
    }),
  )

  // Council round 5 (codex-ask13): the first paint said "Loading…" beside a live ask.
  it.effect('scene: before the facts are read the list holds a quiet skeleton, never Loading…, and no next-page sentinel', () =>
    Effect.gen(function* () {
      const s = yield* loadedScene([thread('asks', 2)], { facts: 'pending' })
      s.expect(Locator.attr('data-threads-loading')).toHaveAttribute('aria-busy', 'true')
      s.expect(Locator.text('Loading…')).toBeAbsent()
      s.subscription(Subscription.keyOf('facts', ['asks', 0]), ThreadListMessage.LoadedFacts({ facts: [] }))
      s.expect(Locator.attr('data-threads-loading')).toBeAbsent()
    }),
  )

  it.effect('scene: a row is never drawn under Idle before its facts are read, so a waiting run lands under Needs you (codex-ask10 #2)', () =>
    Effect.gen(function* () {
      const s = yield* loadedScene([thread('asks', 2)], { facts: 'pending' })
      s.expect(Locator.attr('data-thread', 'asks')).toBeAbsent()
      s.expect(Locator.attr('data-section', 'idle')).toBeAbsent()
      s.subscription(
        Subscription.keyOf('facts', ['asks', 0]),
        ThreadListMessage.LoadedFacts({ facts: [{ ...fact('asks', false), state: 'waiting', activity: 'Waiting for you', waitingOn: 'question' }] }),
      )
      s.expect(Locator.inside(Locator.attr('data-section', 'needs-you'), Locator.attr('data-thread', 'asks'))).toExist()
      s.expect(Locator.attr('data-section', 'idle')).toBeAbsent()
    }),
  )

  it.effect('scene: a facts read that failed still draws the rows, under Idle', () =>
    Effect.gen(function* () {
      const s = yield* loadedScene([thread('quiet', 2)])
      s.subscription(Subscription.keyOf('facts', ['quiet', 0]), ThreadListMessage.LoadedFacts({ facts: [] }))
      s.expect(Locator.inside(Locator.attr('data-section', 'idle'), Locator.attr('data-thread', 'quiet'))).toExist()
    }),
  )

  it.effect('scene: a pinned thread waiting on the person is counted under Needs you only, and every section counts its rows', () =>
    Effect.gen(function* () {
      const s = yield* loadedScene([thread('asks', 2), thread('works', 1)])
      s.subscription(
        Subscription.keyOf('facts', ['asks,works', 0]),
        ThreadListMessage.LoadedFacts({
          facts: [
            { ...fact('asks', false), state: 'waiting', activity: 'Waiting for you', waitingOn: 'question', pinned: true },
            { ...fact('works', false), state: 'working', activity: 'Thinking' },
          ],
        }),
      )
      // The server counts both turns as working (a wait on the person included) and the pinned one as pinned.
      s.subscription(
        Subscription.keyOf('counts', ['', '0:2:2']),
        ThreadListMessage.LoadedCounts({ counts: { all: 2, archived: 0, pinned: 1, done: 0, unread: 0, working: 2 } }),
      )
      s.expect(Locator.inside(Locator.attr('id', 'section-needs-you'), Locator.text('1'))).toExist()
      s.expect(Locator.inside(Locator.attr('id', 'section-active'), Locator.text('1'))).toExist()
      s.expect(Locator.attr('data-section', 'pinned')).toBeAbsent()
      s.expect(Locator.attr('data-section', 'idle')).toBeAbsent()
    }),
  )
})

describe('the thread list rows', () => {
  it.effect('scene: a rename field with an empty name stays open and says why Enter saves nothing', () =>
    Effect.gen(function* () {
      const s = yield* loadedScene([thread('a', 2)])
      pick(s, 'a', 'rename')
      s.expect(Locator.attr('id', 'rename-a')).toExist()
      s.mounted(SelectRenameTitle)
      s.expect(Locator.attr('id', 'rename-a')).toHaveValue('a')
      s.type(Locator.attr('id', 'rename-a'), '   ')
      s.keydown(Locator.attr('id', 'rename-a'), 'Enter')
      s.expect(Locator.attr('id', 'rename-a')).toExist()
      s.expect(Locator.attr('id', 'rename-empty-a')).toExist()
      s.expect(HtmlLocator.role('alert')).toHaveText('A thread needs a title.')
    }),
  )

  it.effect('scene: F2 renames in place, Finder and VS Code style: the glyph stays beside the field and Enter saves', () =>
    Effect.gen(function* () {
      const s = yield* loadedScene([thread('a', 2)])
      s.keydown(Locator.attr('id', 'select-a'), 'F2')
      s.mounted(SelectRenameTitle)
      s.expect(Locator.attr('id', 'rename-a')).toHaveValue('a')
      s.expect(Locator.inside(Locator.attr('data-thread', 'a'), Locator.attr('data-part', 'row-glyph'))).toExist()
      s.type(Locator.attr('id', 'rename-a'), 'Plan the launch')
      s.keydown(Locator.attr('id', 'rename-a'), 'Enter')
      s.resolve(RenameThread, ThreadListMessage.Renamed({ threadId: 'a', title: 'Plan the launch' }))
      s.expect(Locator.attr('id', 'rename-a')).toBeAbsent()
      s.expect(Locator.inside(Locator.attr('data-thread', 'a'), Locator.attr('data-part', 'row-title'))).toHaveText('Plan the launch')
    }),
  )

  it.effect('scene: the row menu pins, marks done, snoozes and marks unread through threads.mark; hover Done is one press', () =>
    Effect.gen(function* () {
      const s = yield* loadedScene([thread('a', 2)])
      for (const mark of ['pin', 'done', 'snooze-hour', 'snooze-tomorrow', 'unread'] as const) {
        pick(s, 'a', mark)
        s.expectExact(MarkThread.make({ threadId: 'a', mark })).resolve(MarkThread, ThreadListMessage.Marked({ threadId: 'a' }))
      }
      // The keys a focused row answers (DSH's P, E, H, U) send the same marks.
      for (const [key, mark] of [
        ['p', 'pin'],
        ['e', 'done'],
        ['h', 'snooze-hour'],
        ['u', 'unread'],
      ] as const) {
        s.keydown(Locator.attr('id', 'select-a'), key)
        s.expectExact(MarkThread.make({ threadId: 'a', mark })).resolve(MarkThread, ThreadListMessage.Marked({ threadId: 'a' }))
      }
      // Hover Done is the same mark in one press.
      s.click(Locator.attr('data-row-done', 'a'))
      s.expectExact(MarkThread.make({ threadId: 'a', mark: 'done' })).resolve(MarkThread, ThreadListMessage.Marked({ threadId: 'a' }))
      pick(s, 'a', 'copy-link')
      s.expectExact(CopyLink.make({ threadId: 'a' })).resolve(CopyLink, ThreadListMessage.CopiedLink({ copied: true }))
      s.resolve(ExpireToast, ThreadListMessage.ToastExpired({ id: 1 }))
    }),
  )

  it.effect('scene: a search with no hit offers Clear search, which empties the field', () =>
    Effect.gen(function* () {
      const s = yield* loadedScene([thread('a', 2)])
      s.type(Locator.attr('id', 'thread-search'), 'nothing-matches')
      s.resolve(SearchThreads, ThreadListMessage.FoundHits({ hits: [] }))
      s.expect(Locator.text('No threads found.')).toExist()
      s.expect(HtmlLocator.role('button', { name: 'Clear search' })).toExist()
      s.click(HtmlLocator.role('button', { name: 'Clear search' }))
      s.expect(Locator.attr('id', 'thread-search')).toHaveValue('')
    }),
  )

  it.effect('scene: marks a thread from another installation, and leaves a local row as it was', () =>
    Effect.gen(function* () {
      const remote = 'mao://peer/thread-9'
      const s = yield* loadedScene([thread('a', 2), thread(remote, 1)])
      const localRow = Locator.attr('data-thread', 'a')
      const remoteRow = Locator.attr('data-thread', remote)
      const marker = HtmlLocator.label('On another installation')
      s.expect(localRow).toExist()
      s.expect(remoteRow).toExist()
      // The marker sits beside the title, never instead of it: the row is still the thread's own name and actions.
      s.expect(Locator.inside(remoteRow, Locator.text(remote))).toExist()
      s.expect(Locator.inside(remoteRow, marker)).toExist()
      s.expect(Locator.inside(remoteRow, marker)).toHaveText('Remote')
      // A thread this installation hosts wears nothing, so the marker means exactly one thing.
      s.expect(Locator.inside(localRow, marker)).toBeAbsent()
      // The actions are the same on both rows: a remote row opens, renames and archives like a local one.
      s.expect(HtmlLocator.role('button', { name: `Thread actions for ${remote}` })).toExist()
      s.expect(HtmlLocator.role('button', { name: 'Thread actions for a' })).toExist()
    }),
  )

  it.effect('scene: the row of the thread the shell shows reads as current', () =>
    Effect.gen(function* () {
      shellChannel.publish({ activeThreadId: 'a', openThreadIds: [] })
      const s = yield* loadedScene([thread('a', 2), thread('b', 1)])
      s.expect(Locator.attr('data-thread', 'a')).toExist()
      s.expect(Locator.attr('aria-current', 'page')).toExist()
    }),
  )
})

/**
 * Inspiration 13: Paseo's batch affordance without a new domain operation. A component-local selection mode, one
 * existing `threads.archive` call per picked row, and an Undo that restores exactly the rows that succeeded.
 */
describe('the thread list archives a selection', () => {
  const count = Locator.attr('id', 'selection-count')
  const pick = (title: string) => HtmlLocator.role('checkbox', { name: `Select ${title}` })
  const row = (id: string) => Locator.attr('data-thread', id)
  const notice = Locator.attr('id', 'batch-message')

  it.effect('scene: offers a selection mode with one accessible checkbox per drawn row, and only the rows agree', () =>
    Effect.gen(function* () {
      const s = yield* loadedScene([thread('a', 3), thread('b', 2), thread('c', 1)])
      listOption(s, 'select')
      s.expect(Locator.attr('id', 'thread-select')).toHaveAttribute('aria-pressed', 'true')
      for (const title of ['a', 'b', 'c']) s.expect(pick(title)).toExist()
      s.click(pick('a')).expect(pick('a')).toBeChecked().expect(pick('b')).toBeChecked(false).expect(count).toHaveText('1 selected')
      // Picking the same row again drops it: the checkbox is the whole state, not a one-way switch.
      s.click(pick('a')).expect(count).toHaveText('Select threads to archive')
      // Leaving the mode forgets the picks and the checkboxes.
      s.click(pick('b')).click(Locator.attr('id', 'thread-select'))
      s.expect(Locator.attr('id', 'thread-select')).toBeAbsent()
      s.expect(count).toBeAbsent()
    }),
  )

  it.effect('scene: archives selected threads, keeps the refused row and undoes only the one that succeeded', () =>
    Effect.gen(function* () {
      const s = yield* loadedScene([thread('a', 3), thread('b', 2), thread('c', 1)])
      listOption(s, 'select')
      s.click(pick('a'))
        .click(pick('c'))
        .expect(count)
        .toHaveText('2 selected')
        // The explicit action carries the two picked ids, in the order the list drew them, and nothing else.
        .click(Locator.attr('id', 'archive-selected'))
        .expectExact(ArchiveSelected.make({ threadIds: ['a', 'c'] }))
        // `threads.archive` refuses the second row (`ThreadNotFound`): the batch reports it instead of pretending.
        .resolve(ArchiveSelected, ThreadListMessage.ArchivedSelected({ archived: ['a'], refusedThreadId: 'c', refusedReason: 'ThreadNotFound: no thread c' }))
        .expectExact(LoadThreadsPage.make({ append: false }))
        .resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads: [thread('b', 2), thread('c', 1)], next: null, append: false, empty: [] }))
        .expectExact(ReadClock.make())
        .resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
        // No timer: the batch notice stays until the person dismisses it or undoes it.
        .expectNone()
        .expect(row('a'))
        .toBeAbsent()
        .expect(row('b'))
        .toExist()
        .expect(row('c'))
        .toExist()
        .expect(notice)
        .toHaveText('Archived 1 thread of 2. “c” could not be archived: ThreadNotFound: no thread c')
        // Undo asks for the one id that was archived, never the one that was refused.
        .click(Locator.attr('id', 'batch-undo'))
        .expectExact(UndoSelected.make({ threadIds: ['a'] }))
        .resolve(UndoSelected, ThreadListMessage.UndoneSelected({ restored: ['a'], refusedThreadId: null, refusedReason: '' }))
        .expectExact(LoadThreadsPage.make({ append: false }))
        .resolve(
          LoadThreadsPage,
          ThreadListMessage.ReceivedPage({ threads: [thread('a', 3), thread('b', 2), thread('c', 1)], next: null, append: false, empty: [] }),
        )
        .expectExact(ReadClock.make())
        .resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
        .expect(Locator.attr('id', 'batch-notice'))
        .toBeAbsent()
        .expect(row('a'))
        .toExist()
    }),
  )

  it.effect('scene: a failed undo keeps the ids it could not restore, and Dismiss closes the notice', () =>
    Effect.gen(function* () {
      const s = yield* loadedScene([thread('a', 3), thread('b', 2), thread('c', 1)])
      listOption(s, 'select')
      s.click(pick('a'))
        .click(Locator.attr('id', 'archive-selected'))
        .expectExact(ArchiveSelected.make({ threadIds: ['a'] }))
        .resolve(ArchiveSelected, ThreadListMessage.ArchivedSelected({ archived: ['a'], refusedThreadId: null, refusedReason: '' }))
        .expectExact(LoadThreadsPage.make({ append: false }))
        .resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads: [thread('b', 2), thread('c', 1)], next: null, append: false, empty: [] }))
        .expectExact(ReadClock.make())
        .resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
        .expect(notice)
        .toHaveText('Archived 1 thread.')
        // The restore fails too: the id stays in the notice, so the button can be pressed again.
        .click(Locator.attr('id', 'batch-undo'))
        .expectExact(UndoSelected.make({ threadIds: ['a'] }))
        .resolve(UndoSelected, ThreadListMessage.UndoneSelected({ restored: [], refusedThreadId: 'a', refusedReason: 'ThreadNotFound: no thread a' }))
        .expectExact(LoadThreadsPage.make({ append: false }))
        .resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads: [thread('b', 2), thread('c', 1)], next: null, append: false, empty: [] }))
        .expectExact(ReadClock.make())
        .resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
        .expect(notice)
        .toHaveText('Could not restore “a”: ThreadNotFound: no thread a')
        .expect(Locator.attr('id', 'batch-undo'))
        .toExist()
        .click(Locator.attr('id', 'batch-undo'))
        .expectExact(UndoSelected.make({ threadIds: ['a'] }))
        .resolve(UndoSelected, ThreadListMessage.UndoneSelected({ restored: ['a'], refusedThreadId: null, refusedReason: '' }))
        .expectExact(LoadThreadsPage.make({ append: false }))
        .resolve(
          LoadThreadsPage,
          ThreadListMessage.ReceivedPage({ threads: [thread('a', 3), thread('b', 2), thread('c', 1)], next: null, append: false, empty: [] }),
        )
        .expectExact(ReadClock.make())
        .resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
        .expect(Locator.attr('id', 'batch-notice'))
        .toBeAbsent()
      // Dismissing a notice leaves the rows alone.
      listOption(s, 'select')
      s.click(pick('b'))
        .click(Locator.attr('id', 'archive-selected'))
        .expectExact(ArchiveSelected.make({ threadIds: ['b'] }))
        .resolve(ArchiveSelected, ThreadListMessage.ArchivedSelected({ archived: ['b'], refusedThreadId: null, refusedReason: '' }))
        .expectExact(LoadThreadsPage.make({ append: false }))
        .resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads: [thread('a', 3), thread('c', 1)], next: null, append: false, empty: [] }))
        .expectExact(ReadClock.make())
        .resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
        .expect(notice)
        .toHaveText('Archived 1 thread.')
        .click(Locator.attr('id', 'batch-dismiss'))
        .expect(Locator.attr('id', 'batch-notice'))
        .toBeAbsent()
        .expect(row('a'))
        .toExist()
    }),
  )
})

/**
 * A row a run is working on sorts first and says which state it is in: the two facts a person scanning the sidebar
 * needs, drawn from the events the list already reads (`agent.events`) instead of a second poll.
 */
describe('the thread list puts the rows a run is working on first', () => {
  const chip = (id: string) => Locator.inside(Locator.attr('data-thread', id), Locator.attr('data-part', 'run-state'))
  const drawn = (s: HtmlScene.Steps<typeof ThreadListNoDeps>) => s.all(Locator.attr('data-thread')).map(node => node.attrs?.['data-thread'])

  it.effect('scene: a running row sorts above a newer idle one and wears its state in words', () =>
    Effect.gen(function* () {
      // `busy` is the older thread, so the sort alone would draw it second.
      const s = yield* loadedScene([thread('busy', 1), thread('idle', 2)])
      assert.deepStrictEqual(drawn(s), ['idle', 'busy'])
      // A step of its turn reaches the list on the stream it already reads, and the row moves above the idle one.
      s.subscription('turns', ThreadListMessage.TurnProgress({ step: { threadId: 'busy', state: 'running', refresh: false } }))
      assert.deepStrictEqual(drawn(s), ['busy', 'idle'])
      // The word carries the state: a colour alone would not reach a screen reader or a monochrome screen.
      s.expect(chip('busy')).toHaveText('running')
      s.expect(chip('busy')).toHaveAttribute('aria-label', 'A turn is running')
      s.expect(chip('idle')).toBeAbsent()
      // A turn parked on an approval waits for the person, and keeps its place above the idle row.
      s.subscription('turns', ThreadListMessage.TurnProgress({ step: { threadId: 'busy', state: 'waiting', refresh: false } }))
      s.expect(chip('busy')).toHaveText('waiting')
      s.expect(chip('busy')).toHaveAttribute('aria-label', 'Waiting for you')
      assert.deepStrictEqual(drawn(s), ['busy', 'idle'])
      // The turn ended: the row goes back where its age puts it, the chip goes with it, and the page is read again.
      s.subscription('turns', ThreadListMessage.TurnProgress({ step: { threadId: 'busy', state: null, refresh: true } }))
        .expectExact(LoadThreadsPage.make({ append: false }))
        .resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads: [thread('busy', 1), thread('idle', 2)], next: null, append: false, empty: [] }))
        .expectExact(ReadClock.make())
        .resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
      assert.deepStrictEqual(drawn(s), ['idle', 'busy'])
      s.expect(chip('busy')).toBeAbsent()
    }),
  )
})

/**
 * VISION 418's archived half: the filter the list already offered drew nothing, because `threads.list` hides archived
 * threads unless it is asked for them. The Archived view asks, and its rows offer Restore — the one action an archived
 * thread can take — instead of Archive.
 */
describe('the thread list archived view', () => {
  it.effect('scene: the Archived filter reads the archived page and a row there offers Restore, which restores it once', () =>
    Effect.gen(function* () {
      const s = yield* loadedScene([thread('open', 2)])
      listOption(s, 'filter:archived')
      s.expectExact(LoadThreadsPage.make({ append: false, includeArchived: true }))
        .resolve(
          LoadThreadsPage,
          ThreadListMessage.ReceivedPage({ threads: [thread('gone', 1, 900), thread('open', 2)], next: null, append: false, empty: [] }),
        )
        .expectExact(ReadClock.make())
        .resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
      // The scope is the filter's, not the page's: only the archived thread is drawn.
      s.expect(Locator.attr('data-thread', 'gone')).toExist()
      s.expect(Locator.attr('data-thread', 'open')).toBeAbsent()
      // An archived row cannot be archived again, and cannot be picked for a batch: it offers its one way back.
      s.expect(Locator.attr('id', 'thread-select')).toBeAbsent()
      pick(s, 'gone', 'restore')
      s.expectExact(UnarchiveThread.make({ threadId: 'gone' }))
        .resolve(UnarchiveThread, ThreadListMessage.Unarchived({ threadId: 'gone' }))
        .expectExact(LoadThreadsPage.make({ append: false, includeArchived: true }))
        .resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads: [thread('open', 2)], next: null, append: false, empty: [] }))
        .expectExact(ReadClock.make())
        .resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
      // Restored, the row leaves the Archived view: the page it comes back on no longer holds it.
      s.expect(Locator.attr('data-thread', 'gone')).toBeAbsent()
      // Leaving the view asks for the plain page again, so an unarchived thread is not drawn from a stale archive.
      listOption(s, 'filter:all')
      s.expectExact(LoadThreadsPage.make({ append: false }))
        .resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads: [thread('open', 2), thread('gone', 1)], next: null, append: false, empty: [] }))
        .expectExact(ReadClock.make())
        .resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
      s.expect(Locator.attr('data-thread', 'gone')).toExist()
    }),
  )

  it.effect('a restore leaves a toast that is about another thread up, and takes its own with it', () =>
    Effect.gen(function* () {
      // The archive toast for "b" is still counting down when the person restores "gone". That toast is not what this
      // restore settled, so it keeps its place and its five seconds: `UndoArchive` dismisses it, and only for "b".
      const s = yield* loaded([thread('gone', 1, 900), thread('b', 0)])
      s.send(ThreadListMessage.Archived({ threadId: 'b' }))
        .expectExact(ExpireToast.make({ id: 1 }))
        .keepPending(ExpireToast)
        .check(current => assert.deepStrictEqual(current.model.toast, { id: 1, message: 'Archived “b”', unarchive: 'b' }))
      // Restore, from the row menu, a thread the toast says nothing about.
      s.send(ThreadListMessage.RestoreThread({ threadId: 'gone' }))
        // The toast's own timer is still counting down beside the command the restore runs.
        .expectExact(ExpireToast.make({ id: 1 }), UnarchiveThread.make({ threadId: 'gone' }))
        .resolve(UnarchiveThread, ThreadListMessage.Unarchived({ threadId: 'gone' }))
        .expectHas(LoadThreadsPage.make({ append: false }))
        .resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads: [thread('b', 0)], next: null, append: false, empty: [] }))
        .expectHas(ReadClock.make())
        .resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
        .check(current => assert.deepStrictEqual(current.model.toast, { id: 1, message: 'Archived “b”', unarchive: 'b' }))
      // Restoring the thread the toast is about does take that toast with it: its Undo has nothing left to undo.
      s.send(ThreadListMessage.RestoreThread({ threadId: 'b' }))
        // The archive toast's timer is still counting down beside it.
        .expectExact(ExpireToast.make({ id: 1 }), UnarchiveThread.make({ threadId: 'b' }))
        .resolve(UnarchiveThread, ThreadListMessage.Unarchived({ threadId: 'b' }))
        .expectHas(LoadThreadsPage.make({ append: false }))
        .resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads: [], next: null, append: false, empty: [] }))
        .expectHas(ReadClock.make())
        .resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
        .check(current => assert.strictEqual(current.model.toast, null))
      // The kept timer settles last, and finds nothing left to dismiss.
      s.resolve(ExpireToast, ThreadListMessage.ToastExpired({ id: 1 }))
    }),
  )
})

/** A plugin's `thread.row` MenuItem is an entry of a row's menu, after the list's own, run with that row's thread. */
describe("a row's menu lists the plugins' entries", () => {
  it.effect('a contributed entry is drawn and runs its page command with the row', () =>
    Effect.gen(function* () {
      pageMenuItems.provide(() => [
        {
          _tag: 'MenuItem',
          plugin: 'share',
          id: 'row',
          menu: 'thread.row',
          title: 'Share thread',
          command: 'page.share.thread',
          input: { threadId: '{threadId}' },
        },
      ])
      yield* Effect.addFinalizer(() => Effect.sync(() => pageMenuItems.provide(() => [])))
      const s = yield* loadedScene([thread('a', 2)])
      s.click(Locator.attr('data-row-actions', 'a'))
      s.expect(Locator.attr('data-row-menu-item', 'plugin:share/row')).toHaveText('Share thread')
      s.childEmit(Menu, 'row-menu', MenuEvents.Picked({ value: 'plugin:share/row' })).emitted(
        IslandEvents.RunCommand({ command: 'share.thread', input: { threadId: 'a' } }),
      )
    }).pipe(Effect.scoped),
  )
})
