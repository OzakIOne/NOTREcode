import { HtmlCommand } from '@effect/ui/html'
import { HtmlScene } from '@effect/ui/html/testing'
import { Subscription } from '@effect/ui'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { KernelClient } from '@notrecode/web-plugin/client'
import { hoverIntent } from '@notrecode/web-plugin/hover-intent'
import { TextKit } from '@notrecode/runtime-contracts/text'
import { Effect, Stream } from 'effect'
import {
  CopyFixCommand,
  hostChoices,
  LoadHosts,
  LoadPlaces,
  LoadOptions,
  loadHostChoices,
  Remember,
  StartBarEvents,
  StartBarMessage,
  StartBarNoDeps,
} from '@notrecode/threads/web/start-bar-component'
import { startBarKey } from '@notrecode/threads/web/start-bar-key'

/**
 * The new-thread start bar as data (`views/start-bar-component.ts`): it reads what the folder can start from on the
 * chosen machine, hands the page the remembered pick, and a pick is emitted and remembered for the folder. The real
 * server is in `new-thread-start.system.test.ts`.
 */

const now = 1_700_000_000_000
// The reader's clock form of 00:05 on the day of `now`: one place writes it, so the test asks the same words.
const offlineClock = TextKit.time({
  at: new Date(new Date(now).getFullYear(), new Date(now).getMonth(), new Date(now).getDate(), 0, 5).getTime(),
})
const hour = 3_600_000
const ref = (name: string) => ({ base: name, name, remote: null, date: now - 3 * hour, author: 'Ada', description: `${name} tip` })
const options = { project: '/srv/app', vcs: 'git' as const, bases: [ref('main'), ref('release')], workspaces: [], base: 'main', mode: 'folder' as const }
const rich = {
  ...options,
  bases: [
    ...options.bases,
    { base: 'origin/main', name: 'main', remote: 'origin', date: now - 50 * hour, author: 'Grace', description: 'merge the login fix' },
  ],
  workspaces: [{ name: 'fix', path: '/srv/app-trees/fix', date: now - 2 * 24 * hour, author: 'Ada', description: 'fix the login cookie' }],
}
const option = (value: string) => Locator.attr('data-where-option', value)
const startHost = (
  id: string,
  over: {
    readonly label?: string
    readonly state?: string
    readonly details?: string
    readonly disabled?: boolean
    readonly starts?: string
    readonly busy?: number
    readonly slots?: number
    readonly memory?: number
    readonly noThreads?: boolean
  } = {},
) => ({
  id,
  label: over.label ?? id,
  /** The one grey word at the row's end, only while the machine cannot be picked. */
  state: over.state ?? '',
  /** The rest, which a desktop keeps in the row's hover card and a phone under the name. */
  details: over.details ?? '',
  disabled: over.disabled ?? false,
  starts: over.starts ?? '',
  busy: over.busy ?? null,
  slots: over.slots ?? null,
  memory: over.memory ?? null,
  noThreads: over.noThreads ?? false,
})
/** A machine as `fleet.machines` lists it: connected, open to threads and last seen now. */
const fleetHost = (id: string, over: Partial<Parameters<typeof hostChoices>[1][number]> = {}) => ({
  id,
  name: id,
  connected: true,
  status: 'online',
  lastSeenAt: now,
  paused: false,
  hours: null,
  note: '',
  takesThreads: true,
  ...over,
})
const startsWhenPicked = 'Starts NOTREcode when picked'

/** The bar of a new thread with no folder, and what it says once its options are read. */
const bar = { id: 'thread-start', project: '', host: '', mode: 'folder' as const, base: '', pending: null, openHost: false }
const noFolder = StartBarEvents.Loaded({ project: '', host: '', vcs: null, base: '', mode: 'folder' })

describe('the new-thread start bar', () => {
  it.effect('reads the folder’s options and the paired servers, then hands the page the remembered pick', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(StartBarNoDeps, {
        id: 'thread-start',
        project: '/srv/app',
        host: '',
        mode: 'folder',
        base: '',
        pending: null,
        openHost: false,
      })
      s.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: [startHost('worker-b')] }))
      s.resolve(LoadPlaces, StartBarMessage.LoadedPlaces({ places: [] }))
      s.resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: { ...options, mode: 'workspace' }, now })).emitted(
        StartBarEvents.Loaded({ project: '/srv/app', host: '', vcs: 'git', base: 'main', mode: 'workspace' }),
      )
      assert.deepStrictEqual(s.model.hosts, [startHost('worker-b')])
    }),
  )

  it.effect('a folder no workspace can come from runs in place, whatever was remembered', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(StartBarNoDeps, {
        id: 'thread-start',
        project: '/srv/notes',
        host: '',
        mode: 'folder',
        base: '',
        pending: null,
        openHost: false,
      })
      s.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: [] }))
      s.resolve(LoadPlaces, StartBarMessage.LoadedPlaces({ places: [] }))
      s.resolve(
        LoadOptions,
        StartBarMessage.LoadedOptions({ options: { project: '/srv/notes', vcs: null, bases: [], workspaces: [], base: '', mode: 'workspace' }, now }),
      ).emitted(StartBarEvents.Loaded({ project: '/srv/notes', host: '', vcs: null, base: '', mode: 'folder' }))
    }),
  )

  it.effect('a base picks a new workspace from it and remembers it for the folder, on the chosen machine', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(StartBarNoDeps, {
        id: 'thread-start',
        project: '/srv/app',
        host: 'worker-b',
        mode: 'folder',
        base: '',
        pending: null,
        openHost: false,
      })
      s.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: [startHost('worker-b')] }))
      s.resolve(LoadPlaces, StartBarMessage.LoadedPlaces({ places: [] }))
      s.resolve(LoadOptions, StartBarMessage.LoadedOptions({ options, now })).emitted(
        StartBarEvents.Loaded({ project: '/srv/app', host: 'worker-b', vcs: 'git', base: 'main', mode: 'folder' }),
      )
      s.send(StartBarMessage.ToggledWhere({ open: true }))
      s.send(StartBarMessage.Picked({ value: 'base:release' }))
        .emitted(StartBarEvents.ChoseWhere({ mode: 'workspace', base: 'release' }))
        .expectExact(Remember.make({ project: '/srv/app', host: 'worker-b', mode: 'workspace', base: 'release' }))
        .resolve(Remember, StartBarMessage.Remembered({ error: '' }))
      assert.isFalse(s.model.whereOpen)
      // A machine picked from its menu closes it and gives the focus back to the chip.
      s.send(StartBarMessage.ToggledHost({ open: true }))
      assert.isTrue(s.model.hostOpen)
      s.send(StartBarMessage.Picked({ value: 'host:' })).emitted(StartBarEvents.AnsweredHost(), StartBarEvents.ChoseHost({ host: '' }))
      assert.isFalse(s.model.hostOpen)
      s.resolve(HtmlCommand.Focus, { found: true })
    }),
  )

  it.effect('groups the folder, its existing worktrees and the branches to start from, each with its last revision', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(StartBarNoDeps, {
        id: 'thread-start',
        project: '/srv/app',
        host: '',
        mode: 'workspace',
        base: 'release',
        pending: null,
        openHost: false,
      })
      s.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: [] }))
      s.resolve(LoadPlaces, StartBarMessage.LoadedPlaces({ places: [] }))
      s.resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: rich, now })).emitted(
        StartBarEvents.Loaded({ project: '/srv/app', host: '', vcs: 'git', base: 'main', mode: 'folder' }),
      )
      s.expect(Locator.attr('data-where-group')).toHaveCount(3)
      s.expect(Locator.attr('data-where-group', 'folder')).toHaveText(/In the folder.*app/u)
      s.expect(Locator.attr('data-where-group', 'workspaces')).toHaveText(/Existing worktrees/u)
      s.expect(Locator.attr('data-where-group', 'bases')).toHaveText(/New worktree from/u)
      s.expect(option('workspace:/srv/app-trees/fix')).toHaveText(/fix.*2d.*Ada · fix the login cookie/u)
      s.expect(option('base:release')).toHaveText(/release.*3h.*Ada · release tip/u)
      s.expect(option('base:release')).toHaveAttribute('aria-selected', 'true')
      s.expect(option('base:origin/main')).toBeAbsent()
    }),
  )

  it.effect('the Remote filter swaps the local branches for the remote ones', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(StartBarNoDeps, {
        id: 'thread-start',
        project: '/srv/app',
        host: '',
        mode: 'folder',
        base: '',
        pending: null,
        openHost: false,
      })
      s.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: [] }))
      s.resolve(LoadPlaces, StartBarMessage.LoadedPlaces({ places: [] }))
      s.resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: rich, now })).emitted(
        StartBarEvents.Loaded({ project: '/srv/app', host: '', vcs: 'git', base: 'main', mode: 'folder' }),
      )
      s.expect(Locator.attr('data-where-refs', 'local')).toHaveAttribute('aria-pressed', 'true')
      s.click(Locator.attr('data-where-refs', 'remote'))
      s.expect(Locator.attr('data-where-refs', 'remote')).toHaveAttribute('aria-pressed', 'true')
      s.expect(option('base:origin/main')).toHaveText(/origin\/main.*2d.*Grace · merge the login fix/u)
      s.expect(option('base:release')).toBeAbsent()
    }),
  )

  it.effect('an existing worktree starts the thread in its folder', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(StartBarNoDeps, {
        id: 'thread-start',
        project: '/srv/app',
        host: '',
        mode: 'folder',
        base: '',
        pending: null,
        openHost: false,
      })
      s.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: [] }))
      s.resolve(LoadPlaces, StartBarMessage.LoadedPlaces({ places: [] }))
      s.resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: rich, now })).emitted(
        StartBarEvents.Loaded({ project: '/srv/app', host: '', vcs: 'git', base: 'main', mode: 'folder' }),
      )
      s.send(StartBarMessage.ToggledWhere({ open: true }))
      s.send(StartBarMessage.Picked({ value: 'workspace:/srv/app-trees/fix' })).emitted(StartBarEvents.ChoseFolder({ project: '/srv/app-trees/fix' }))
      assert.isFalse(s.model.whereOpen)
    }),
  )

  it.effect('Runs on ends with Add a machine…, which hands the page the guided pairing instead of a CLI hint', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(StartBarNoDeps, { id: 'thread-start', project: '', host: '', mode: 'folder', base: '', pending: null, openHost: false })
      s.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: [] }))
      s.resolve(LoadPlaces, StartBarMessage.LoadedPlaces({ places: [] }))
      s.resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: null, now })).emitted(
        StartBarEvents.Loaded({ project: '', host: '', vcs: null, base: '', mode: 'folder' }),
      )
      s.click(Locator.attr('data-start-host', 'local'))
      s.expect(Locator.attr('data-host-option', 'add-machine')).toHaveText(/Add a machine…/u)
      s.expect(Locator.text('notre servers add')).toBeAbsent()
      // The kit's menu turns a press on that row into its pick, as it does for a machine's row.
      const story = yield* Story.make(StartBarNoDeps, { id: 'thread-start', project: '', host: '', mode: 'folder', base: '', pending: null, openHost: false })
      story.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: [] }))
      story.resolve(LoadPlaces, StartBarMessage.LoadedPlaces({ places: [] }))
      story
        .resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: null, now }))
        .emitted(StartBarEvents.Loaded({ project: '', host: '', vcs: null, base: '', mode: 'folder' }))
      story.send(StartBarMessage.ToggledHost({ open: true }))
      story.send(StartBarMessage.Picked({ value: 'add-machine' })).emitted(StartBarEvents.AnsweredHost(), StartBarEvents.RequestedAddMachine({ name: '' }))
      assert.isFalse(story.model.hostOpen)
    }),
  )

  it.effect('reads web.servers and fleet.machines, then lists every machine with its state', () =>
    Effect.gen(function* () {
      const asked: Array<string> = []
      const client: KernelClient['Service'] = {
        participant: { id: 'local', kind: 'human' },
        invoke: () => Effect.die('no contract call in this test'),
        invokeById: operation => {
          asked.push(operation)
          if (operation === 'web.servers')
            return Effect.succeed({ servers: [{ name: 'studio', url: 'http://studio.test:7340', status: 'online', lastSeenAt: null }] })
          if (operation === 'fleet.machines')
            return Effect.succeed({
              hosts: [fleetHost('studio', { name: 'Studio desk' }), fleetHost('attic', { connected: false, status: 'offline', lastSeenAt: 0 })],
            })
          return Effect.die(`unexpected operation ${operation}`)
        },
        stream: () => Stream.die('no stream in this test'),
        generations: Stream.empty,
        status: Stream.empty,
        nextAttempt: Stream.empty,
        retryNow: Effect.void,
        protocol: Effect.succeed(2),
        backlog: Effect.succeed({ streams: 0, queued: 0 }),
      }
      const loaded = yield* loadHostChoices(client)
      assert.deepStrictEqual(asked.toSorted(), ['fleet.machines', 'web.servers'])
      assert.deepStrictEqual(
        loaded,
        StartBarMessage.LoadedHosts({
          hosts: [startHost('studio', { label: 'Studio desk' }), startHost('attic', { state: 'Offline', details: 'Offline', disabled: true })],
        }),
      )
    }),
  )

  it.effect('one list of machines: each row says what a pick does, or why it cannot be picked now', () =>
    Effect.gen(function* () {
      const seen = new Date(now)
      const earlier = new Date(seen.getFullYear(), seen.getMonth(), seen.getDate(), 0, 5).getTime()
      const closed = { open: false }
      const choices = hostChoices(
        [
          { name: 'studio', status: 'online' },
          { name: 'box', status: 'offline' },
          { name: 'Stopped', status: 'offline' },
          { name: 'private', status: 'online' },
          { name: 'evening', status: 'online' },
        ],
        [
          fleetHost('studio'),
          fleetHost('stopped'),
          fleetHost('private', { takesThreads: false }),
          fleetHost('evening', { hours: closed }),
          fleetHost('fresh', { name: 'Fresh box' }),
          fleetHost('light', { name: '', note: ' Light work only ' }),
          fleetHost('gone', { connected: false, status: 'offline', lastSeenAt: earlier }),
          fleetHost('night', { hours: closed }),
          fleetHost('day', { hours: { ...closed, open: true } }),
          fleetHost('slow', { status: 'paused', paused: true }),
          fleetHost('leaving', { status: 'draining' }),
          // What a person decided is said before whether it is on.
          fleetHost('never', { takesThreads: false, connected: false, lastSeenAt: earlier }),
        ],
        now,
      )
      assert.deepStrictEqual(choices, [
        startHost('studio'),
        startHost('box', { state: 'Offline', disabled: true }),
        // Paired, but nothing answers there: the fleet still reaches the machine, so a pick starts it again.
        startHost('Stopped', { label: 'stopped', details: startsWhenPicked, starts: 'stopped' }),
        // A machine nobody may start a thread on is left out of the menu; its row carries the reason in the card.
        startHost('private', { details: 'Not for threads · set on the Fleet page', noThreads: true }),
        startHost('evening', { details: 'Outside agent hours' }),
        startHost('fresh', { label: 'Fresh box', details: startsWhenPicked, starts: 'fresh' }),
        startHost('light', { details: `Light work only · ${startsWhenPicked}`, starts: 'light' }),
        startHost('gone', { state: 'Offline', details: `Offline since ${offlineClock}`, disabled: true }),
        // The hours keep agents off it, not the person who picks.
        startHost('night', { details: `Outside agent hours · ${startsWhenPicked}`, starts: 'night' }),
        startHost('day', { details: startsWhenPicked, starts: 'day' }),
        startHost('slow', { state: 'Paused', disabled: true }),
        startHost('leaving', { state: 'Draining', disabled: true }),
        startHost('never', {
          details: `Not for threads · set on the Fleet page · Offline since ${offlineClock}`,
          noThreads: true,
        }),
      ])
      assert.notInclude(JSON.stringify(choices).toLowerCase(), 'paired')
      // One word at a row's end, and only where a machine cannot be picked now.
      assert.deepStrictEqual(
        choices.filter(choice => choice.state !== '').map(choice => [choice.id, choice.state]),
        [
          ['box', 'Offline'],
          ['gone', 'Offline'],
          ['slow', 'Paused'],
          ['leaving', 'Draining'],
        ],
      )
      const s = yield* HtmlScene.make(StartBarNoDeps, { ...bar, openHost: true })
      s.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: choices }))
      s.resolve(LoadPlaces, StartBarMessage.LoadedPlaces({ places: [] }))
      s.resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: null, now })).emitted(noFolder)
      s.expect(Locator.attr('data-host-option', 'host:gone')).toHaveAttribute('data-disabled')
      s.expect(Locator.attr('data-host-option', 'host:gone')).toHaveText(new RegExp(`gone.*Offline since ${offlineClock}.*Offline`, 'u'))
      s.expect(Locator.attr('data-host-option', 'host:fresh')).toHaveAttribute('data-disabled', false)
      s.expect(Locator.attr('data-host-option', 'host:fresh')).toHaveText(/Fresh box.*Starts NOTREcode when picked/u)
      // The row's own words are its description, so a screen reader hears what the hover card shows.
      s.expect(Locator.attr('data-host-option', 'host:fresh')).toHaveAttribute('aria-describedby', 'thread-start-host-row-host-fresh-details')
      s.expect(Locator.attr('id', 'thread-start-host-row-host-fresh-details')).toHaveText(startsWhenPicked)
      // A machine that takes no thread is not in the menu at all: only the Fleet page and the row it is set to name it.
      s.expect(Locator.attr('data-host-option', 'host:private')).toBeAbsent()
      s.expect(Locator.attr('data-host-option', 'host:never')).toBeAbsent()
    }),
  )

  it.effect('a machine that takes no thread stays as the ticked row of the machine this thread is on, and nowhere else', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(StartBarNoDeps, { ...bar, host: 'studio', openHost: true })
      const hosts = [
        startHost('studio', { details: 'Not for threads · set on the Fleet page', noThreads: true }),
        startHost('attic', { details: 'Not for threads · set on the Fleet page', noThreads: true }),
        startHost('desk'),
      ]
      s.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts }))
      s.resolve(LoadPlaces, StartBarMessage.LoadedPlaces({ places: [] }))
      s.resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: null, now })).emitted(
        StartBarEvents.Loaded({ project: '', host: 'studio', vcs: null, base: '', mode: 'folder' }),
      )
      s.expect(Locator.attr('data-host-option', 'host:studio')).toExist()
      s.expect(Locator.attr('data-host-option', 'host:attic')).toBeAbsent()
      s.expect(Locator.attr('data-host-option', 'host:desk')).toExist()
    }),
  )

  it.effect('a row keeps its rest in its hover card, beside the row that was rested on', () =>
    Effect.gen(function* () {
      yield* hoverIntent.loadPreviewCard
      const s = yield* HtmlScene.make(StartBarNoDeps, { ...bar, host: '', openHost: true })
      const hosts = [
        startHost('gone', { state: 'Offline', details: `Offline since ${offlineClock} · Light work only`, disabled: true }),
        startHost('fresh', { details: 'Starts NOTREcode when picked' }),
      ]
      s.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts }))
      s.resolve(LoadPlaces, StartBarMessage.LoadedPlaces({ places: [] }))
      s.resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: null, now })).emitted(noFolder)
      s.expect(Locator.attr('data-start-host-card', 'host:fresh')).toBeAbsent()
      // A passing pointer shows nothing; a rest opens the card of the row, beside it, with the words the row left out.
      s.fire(Locator.attr('data-host-option', 'host:fresh'), 'mouseenter')
      s.subscription(Subscription.keyOf('start-host-rest', 'host:fresh'), StartBarMessage.RestedOnHost({ host: 'host:fresh' }))
      s.expect(Locator.attr('data-start-host-card', 'host:fresh')).toExist()
      s.expect(Locator.attr('data-start-host-card', 'host:fresh')).toHaveText(/fresh.*Starts NOTREcode when picked/u)
      // The word before the line is the kit's icon mask, drawn by a class and holding no text of its own.
      s.expect(Locator.attr('data-line-glyph')).toHaveText('')
      // The next row takes the open card with it at once, and the row left behind keeps nothing.
      s.fire(Locator.attr('data-host-option', 'host:gone'), 'mouseenter')
      s.expect(Locator.attr('data-start-host-card', 'host:fresh')).toBeAbsent()
      s.expect(Locator.attr('data-start-host-card', 'host:gone')).toHaveText(new RegExp(`gone.*Offline since ${offlineClock} · Light work only`, 'u'))
      // The pointer leaves: the card lingers for a moment, then closes.
      s.fire(Locator.attr('data-host-option', 'host:gone'), 'mouseleave')
      s.subscription(Subscription.keyOf('start-host-linger', 'host:gone'), StartBarMessage.ClosedHostCard())
      s.expect(Locator.attr('data-start-host-card', 'host:gone')).toBeAbsent()
    }),
  )

  it.effect('a pick on a machine without NOTREcode asks the page to start it; a machine that cannot be picked does nothing', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(StartBarNoDeps, { ...bar, openHost: true })
      const hosts = [startHost('Stopped', { label: 'stopped', starts: 'stopped' }), startHost('gone', { state: 'Offline', disabled: true }), startHost('ready')]
      s.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts }))
      s.resolve(LoadPlaces, StartBarMessage.LoadedPlaces({ places: [] }))
      s.resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: null, now })).emitted(noFolder)
      s.send(StartBarMessage.Picked({ value: 'host:gone' }))
      assert.isTrue(s.model.hostOpen)
      s.send(StartBarMessage.Picked({ value: 'host:Stopped' })).emitted(
        StartBarEvents.AnsweredHost(),
        StartBarEvents.StartedHost({ host: 'stopped', name: 'stopped' }),
      )
      s.resolve(HtmlCommand.Focus, { found: true })
      s.send(StartBarMessage.Picked({ value: 'host:ready' })).emitted(StartBarEvents.AnsweredHost(), StartBarEvents.ChoseHost({ host: 'ready' }))
      s.resolve(HtmlCommand.Focus, { found: true })
    }),
  )

  it.effect('the chip keeps just the name during a start and opens Runs on after a failure', () =>
    Effect.gen(function* () {
      const starting = yield* HtmlScene.make(StartBarNoDeps, { ...bar, pending: { name: 'Fresh box', failed: false, starts: true } })
      starting.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: [] }))
      starting.resolve(LoadPlaces, StartBarMessage.LoadedPlaces({ places: [] }))
      starting.resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: null, now })).emitted(noFolder)
      starting.expect(Locator.attr('data-start-pending', 'connecting')).toHaveText(/^Fresh box$/u)
      const failed = yield* HtmlScene.make(StartBarNoDeps, { ...bar, pending: { name: 'Fresh box', failed: true, starts: true } })
      failed.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: [] }))
      failed.resolve(LoadPlaces, StartBarMessage.LoadedPlaces({ places: [] }))
      failed.resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: null, now })).emitted(noFolder)
      failed.expect(Locator.attr('data-start-pending', 'failed')).toHaveText(/^Fresh box$/u)
      failed.click(Locator.attr('data-start-pending', 'failed'))
      failed.expect(Locator.attr('data-host-option', 'add-machine')).toExist()
    }),
  )

  it.effect('a machine row says how busy it is and the memory fleet reported', () =>
    Effect.gen(function* () {
      const choices = hostChoices(
        [{ name: 'cascade', status: 'online' }],
        [
          {
            ...fleetHost('cascade'),
            name: 'cascade-x8664-alan',
            connected: true,
            status: 'online',
            paused: false,
            slots: 8,
            outstanding: 0,
            freeMemoryBytes: 41 * 1024 ** 3,
          },
        ],
        now,
      )
      assert.deepStrictEqual(choices, [startHost('cascade', { label: 'cascade-x8664-alan', busy: 0, slots: 8, memory: 41 * 1024 ** 3 })])
      const s = yield* HtmlScene.make(StartBarNoDeps, { id: 'thread-start', project: '', host: '', mode: 'folder', base: '', pending: null, openHost: true })
      s.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: choices }))
      s.resolve(LoadPlaces, StartBarMessage.LoadedPlaces({ places: [] }))
      s.resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: null, now })).emitted(
        StartBarEvents.Loaded({ project: '', host: '', vcs: null, base: '', mode: 'folder' }),
      )
      s.expect(Locator.attr('data-host-option', 'host:cascade')).toHaveText(/cascade.*Online, 0 of 8 slots busy, 41 GB memory free/u)
    }),
  )

  it.effect('capacity fleet did not report reads as ?, never 0', () =>
    Effect.gen(function* () {
      const choices = hostChoices(
        [
          { name: 'cascade', status: 'online' },
          { name: 'box', status: 'online' },
        ],
        [
          {
            ...fleetHost('fixture'),
            id: 'cascade',
            name: 'cascade',
            connected: true,
            status: 'online',
            paused: false,
            slots: null,
            outstanding: null,
            freeMemoryBytes: null,
          },
          {
            ...fleetHost('fixture'),
            id: 'box',
            name: 'box',
            connected: true,
            status: 'online',
            paused: false,
            slots: 4,
            outstanding: 2,
            freeMemoryBytes: null,
          },
        ],
        now,
      )
      const s = yield* HtmlScene.make(StartBarNoDeps, { id: 'thread-start', project: '', host: '', mode: 'folder', base: '', pending: null, openHost: true })
      s.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: choices }))
      s.resolve(LoadPlaces, StartBarMessage.LoadedPlaces({ places: [] }))
      s.resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: null, now })).emitted(
        StartBarEvents.Loaded({ project: '', host: '', vcs: null, base: '', mode: 'folder' }),
      )
      assert.isNull(choices[0]?.slots)
      s.expect(Locator.attr('data-host-option', 'host:box')).toHaveText(/Online, 2 of 4 slots busy, memory \?/u)
    }),
  )

  it.effect('an offline chosen machine suggests a free one and keeps the text', () =>
    Effect.gen(function* () {
      const choices = hostChoices(
        [
          { name: 'cascade', status: 'online' },
          { name: 'box', status: 'offline' },
        ],
        [
          {
            ...fleetHost('fixture'),
            id: 'cascade',
            name: 'cascade',
            connected: true,
            status: 'busy',
            paused: false,
            slots: 4,
            outstanding: 1,
            freeMemoryBytes: 6 * 1024 ** 3,
          },
          {
            ...fleetHost('fixture'),
            id: 'box',
            name: 'box',
            connected: false,
            status: 'offline',
            paused: false,
            slots: 4,
            outstanding: 0,
            freeMemoryBytes: null,
          },
        ],
        now,
      )
      const s = yield* HtmlScene.make(StartBarNoDeps, {
        id: 'thread-start',
        project: '',
        host: 'box',
        mode: 'folder',
        base: '',
        pending: null,
        openHost: false,
      })
      s.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: choices }))
      s.resolve(LoadPlaces, StartBarMessage.LoadedPlaces({ places: [] }))
      s.resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: null, now })).emitted(
        StartBarEvents.Loaded({ project: '', host: 'box', vcs: null, base: '', mode: 'folder' }),
      )
      s.expect(Locator.attr('data-start-offline', 'box')).toHaveText(/box is offline\. Your text is kept\. cascade is free right now\./u)
      s.expect(Locator.attr('data-start-use-host', 'cascade')).toHaveText(/Use cascade/u)
      s.expect(Locator.attr('data-start-pick-host')).toHaveText(/Pick a machine/u)
      s.click(Locator.attr('data-start-use-host', 'cascade')).emitted(StartBarEvents.AnsweredHost(), StartBarEvents.ChoseHost({ host: 'cascade' }))
      s.resolve(HtmlCommand.Focus, { found: true })
    }),
  )

  it.effect('an offline chosen machine with no other free machine offers This machine', () =>
    Effect.gen(function* () {
      const choices = hostChoices(
        [
          { name: 'cascade', status: 'online' },
          { name: 'box', status: 'offline' },
        ],
        [
          {
            ...fleetHost('fixture'),
            id: 'cascade',
            name: 'cascade',
            connected: true,
            status: 'busy',
            paused: false,
            slots: 4,
            outstanding: 4,
            freeMemoryBytes: 2 * 1024 ** 3,
          },
          {
            ...fleetHost('fixture'),
            id: 'box',
            name: 'box',
            connected: false,
            status: 'offline',
            paused: false,
            slots: 4,
            outstanding: 0,
            freeMemoryBytes: null,
          },
        ],
        now,
      )
      const s = yield* HtmlScene.make(StartBarNoDeps, {
        id: 'thread-start',
        project: '',
        host: 'box',
        mode: 'folder',
        base: '',
        pending: null,
        openHost: false,
      })
      s.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: choices }))
      s.resolve(LoadPlaces, StartBarMessage.LoadedPlaces({ places: [] }))
      s.resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: null, now })).emitted(
        StartBarEvents.Loaded({ project: '', host: 'box', vcs: null, base: '', mode: 'folder' }),
      )
      s.expect(Locator.attr('data-start-offline', 'box')).toHaveText(/box is offline\. Your text is kept\. You can start it on this machine\./u)
      s.expect(Locator.attr('data-start-use-host', 'local')).toHaveText(/Use This machine/u)
    }),
  )

  // The add-flow council (r37 #7): Connect runs in the background and the chip carries it; Back reopens Runs on.
  it.effect('the chip says a computer is connecting, a refusal reopens the form, and Back draws Runs on open', () =>
    Effect.gen(function* () {
      const base = { id: 'thread-start', project: '', host: '', mode: 'folder' as const, base: '', openHost: false }
      const connecting = yield* HtmlScene.make(StartBarNoDeps, { ...base, pending: { name: 'box', failed: false, starts: false } })
      connecting.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: [] }))
      connecting.resolve(LoadPlaces, StartBarMessage.LoadedPlaces({ places: [] }))
      connecting
        .resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: null, now }))
        .emitted(StartBarEvents.Loaded({ project: '', host: '', vcs: null, base: '', mode: 'folder' }))
      connecting.expect(Locator.attr('data-start-pending', 'connecting')).toHaveText(/Connecting box…/u)
      const failed = yield* Story.make(StartBarNoDeps, { ...base, pending: { name: 'box', failed: true, starts: false } })
      failed.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: [] }))
      failed.resolve(LoadPlaces, StartBarMessage.LoadedPlaces({ places: [] }))
      failed
        .resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: null, now }))
        .emitted(StartBarEvents.Loaded({ project: '', host: '', vcs: null, base: '', mode: 'folder' }))
      const reopened = yield* Story.make(StartBarNoDeps, { ...base, pending: null, openHost: true })
      assert.isTrue(reopened.model.hostOpen)
      reopened.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: [] }))
      reopened.resolve(LoadPlaces, StartBarMessage.LoadedPlaces({ places: [] }))
      reopened
        .resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: null, now }))
        .emitted(StartBarEvents.Loaded({ project: '', host: '', vcs: null, base: '', mode: 'folder' }))
      reopened.send(StartBarMessage.ToggledHost({ open: false })).emitted(StartBarEvents.AnsweredHost())
      reopened.resolve(HtmlCommand.Focus, { found: true })
    }),
  )

  it.effect('Runs on asks cloud.places for the folder the page chose, and for no path when there is no folder', () =>
    Effect.gen(function* () {
      const asked: Array<{ readonly operation: string; readonly input: unknown }> = []
      const client: KernelClient['Service'] = {
        participant: { id: 'local', kind: 'human' },
        invoke: () => Effect.die('no contract call in this test'),
        invokeById: (operation, input) => {
          asked.push({ operation, input })
          return Effect.succeed({ places: [] })
        },
        stream: () => Stream.die('no stream in this test'),
        generations: Stream.empty,
        status: Stream.empty,
        nextAttempt: Stream.empty,
        retryNow: Effect.void,
        protocol: Effect.succeed(2),
        backlog: Effect.succeed({ streams: 0, queued: 0 }),
      }
      yield* LoadPlaces.run(client, '/srv/app')
      yield* LoadPlaces.run(client, '')
      assert.deepStrictEqual(asked, [
        { operation: 'cloud.places', input: { path: '/srv/app' } },
        { operation: 'cloud.places', input: {} },
      ])
    }),
  )

  // The places are read when the bar mounts. A folder change remounts it through this key, so the places are read for the new folder.
  it('a folder change remounts the start bar, so its places are read again for the new folder', () => {
    const before = startBarKey('panel-1', '', '/srv/app', 0)
    const after = startBarKey('panel-1', '', '/srv/other', 0)
    assert.notStrictEqual(after, before, 'a new folder gives the bar a new key, so it mounts again and asks cloud.places')
    assert.strictEqual(startBarKey('panel-1', '', '/srv/app', 0), before, 'the same folder keeps the bar mounted')
  })

  it.effect('after a provider sheet closes with a session, the chip names that cloud; once the page clears it, the chip names the machine again', () =>
    Effect.gen(function* () {
      const base = { ...bar, host: '', pending: null, openHost: false }
      // The page passes `cloud` from the thread's cloud run: the chip names the cloud, and no machine is picked.
      const started = yield* HtmlScene.make(StartBarNoDeps, { ...base, cloud: 'codex' })
      started.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: [] }))
      started.resolve(LoadPlaces, StartBarMessage.LoadedPlaces({ places: [] }))
      started.resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: null, now })).emitted(noFolder)
      started.expect(Locator.attr('data-start-host', 'local')).toHaveText(/^Codex cloud$/u)

      // A machine picked by the page clears the cloud run, so the chip goes back to This machine.
      const cleared = yield* HtmlScene.make(StartBarNoDeps, { ...base, cloud: '' })
      cleared.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: [] }))
      cleared.resolve(LoadPlaces, StartBarMessage.LoadedPlaces({ places: [] }))
      cleared.resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: null, now })).emitted(noFolder)
      cleared.expect(Locator.attr('data-start-host', 'local')).toHaveText(/^This machine$/u)
    }),
  )

  // A provider cloud that cannot start shows its fix as its own row under its reason: the row stays disabled, the fix row is
  // enabled, and picking the fix copies its command and keeps the menu open.
  it.effect('an unavailable provider cloud shows its fix under its reason, and picking the fix copies the command and keeps the menu open', () =>
    Effect.gen(function* () {
      const unavailable = [
        {
          provider: 'codex' as const,
          label: 'Codex cloud',
          consequence: 'Runs in Codex',
          state: 'unavailable' as const,
          reason: 'No Codex account is turned on',
          fix: { label: 'Turn on the Codex account codex-1', command: 'notre accounts enable --verify codex-1' },
        },
      ]
      const shown = yield* HtmlScene.make(StartBarNoDeps, { ...bar, host: '', pending: null, openHost: true })
      shown.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: [] }))
      shown.resolve(LoadPlaces, StartBarMessage.LoadedPlaces({ places: unavailable }))
      shown.resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: null, now })).emitted(noFolder)
      shown.expect(Locator.attr('data-cloud-option', 'cloud:codex')).toHaveAttribute('data-cloud-state', 'unavailable')
      shown.expect(Locator.attr('data-cloud-fix', 'notre accounts enable --verify codex-1')).toHaveText(/Turn on the Codex account codex-1/u)
      shown.expect(Locator.attr('data-cloud-copy', 'codex')).toHaveText(/Copy command$/u)
      // Picking the fix asks for the copy and keeps the menu open; picking the unavailable row starts nothing.
      const story = yield* Story.make(StartBarNoDeps, { ...bar, host: '', pending: null, openHost: true })
      story.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: [] }))
      story.resolve(LoadPlaces, StartBarMessage.LoadedPlaces({ places: unavailable }))
      story.resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: null, now })).emitted(noFolder)
      story
        .send(StartBarMessage.Picked({ value: "cloud:codex" }))
        .expectNone()
      story
        .send(StartBarMessage.Picked({ value: 'fix:codex' }))
        .expectExact(CopyFixCommand.make({ provider: 'codex', command: 'notre accounts enable --verify codex-1' }))
      story.resolve(CopyFixCommand, StartBarMessage.CopiedFix({ provider: 'codex', ok: true }))
      assert.isTrue(story.model.hostOpen, 'the menu stays open after the fix is picked')
      assert.strictEqual(story.model.copiedFix, 'codex', 'the answer marks the fix row as copied')
    }),
  )

  it.effect('a refused copy marks the fix row as failed, so the row shows the command to select: the copy did not happen', () =>
    Effect.gen(function* () {
      const fixed = {
        provider: 'codex' as const,
        label: 'Codex cloud',
        consequence: 'Runs in Codex',
        state: 'unavailable' as const,
        reason: 'No Codex account is turned on',
        fix: { label: 'Turn on the Codex account codex-1', command: 'notre accounts enable --verify codex-1' },
      }
      const story = yield* Story.make(StartBarNoDeps, { ...bar, host: '', pending: null, openHost: true })
      story.resolve(LoadHosts, StartBarMessage.LoadedHosts({ hosts: [] }))
      story.resolve(LoadPlaces, StartBarMessage.LoadedPlaces({ places: [fixed] }))
      story.resolve(LoadOptions, StartBarMessage.LoadedOptions({ options: null, now })).emitted(noFolder)
      story.send(StartBarMessage.Picked({ value: 'fix:codex' })).expectExact(CopyFixCommand.make({ provider: 'codex', command: 'notre accounts enable --verify codex-1' }))
      story.resolve(CopyFixCommand, StartBarMessage.CopiedFix({ provider: 'codex', ok: false }))
      assert.strictEqual(story.model.fixCopyFailed, 'codex', 'the refused copy is remembered for the row')
      assert.strictEqual(story.model.copiedFix, '', 'a refused copy does not read Copied')
      assert.isTrue(story.model.hostOpen, 'the menu stays open, so the command can be selected on the row')
    }),
  )
})
