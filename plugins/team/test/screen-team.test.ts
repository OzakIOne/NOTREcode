import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { teamCreate, teamVisibility } from '@notrecode/team/contracts'
import teamScreen from '@notrecode/team/tui/team'
import { threadsCreate } from '@notrecode/threads/contracts'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Effect, Fiber, FileSystem, Stream, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import {
  TuiModel,
  type Model,
  type Msg,
  ScreenRegistry,
  Slash,
  Update,
  runTui,
  makeFrames,
  makeTestTerminal,
  scratchHome,
  type Seen,
  frameMatching,
  localConnection,
} from '@notrecode/cli-plugin/testing/tui'

/**
 * The Team screen (`plans/04-federation-multiplayer.md`, chunk F): `team.list` fills the roster section, `team.feed` the feed section,
 * Tab moves between them, and Enter on a feed row opens that thread. The `/team` name appears only while the connection
 * exposes `team.feed`. Answering a join request and asking to steer are the owner's operations (T7, T10) and TV11 is
 * decided, not built, so the screen carries no key for them and the feed's `requests` field is not read at all.
 * The frames below come from the real TUI loop over a real kernel: a scratch git repository with a
 * github remote, a team created on it, one thread set to `team`, and the team built-in enabled through the home config.
 * A level is a members share reconciled through `shares.list`, which federation registers, so the home enables it too;
 * `publicUrl` stands in for the fixed address federation wants, and the local profile never binds it.
 */

const key = (id: string): Msg => ({ _tag: 'Input', event: { _tag: 'Key', key: { id, text: '' } } })
const char = (text: string): Msg => ({ _tag: 'Input', event: { _tag: 'Key', key: { id: 'char', text } } })

const teamId = 'notre://z6Mkowner/team/t1'
const threadResource = 'notre://z6Mkowner/thread/t-1'

const tool = (operation: string) => ({
  operation,
  kind: 'query' as const,
  description: 'The team feed.',
  readOnly: true,
  destructive: false,
  inputSchema: {},
  outputSchema: {},
})

const model = (options: { readonly exposed: boolean }): Model => ({
  ...TuiModel.initial({ width: 80, height: 24, channel: 'local' }),
  connection: 'ready',
  me: 'local',
  tools: options.exposed ? [tool('team.list'), tool('team.feed')] : [tool('threads.list')],
  focus: 'composer',
})

const type = (start: Model, text: string): Model => {
  let next = start
  for (const character of text) next = Update.apply(next, char(character)).model
  return next
}

/** The roster and feed as `team.list` and `team.feed` answer them, decoded by the screen's own schemas. */
const teams = [
  {
    signed: {
      roster: {
        team: teamId,
        name: 'acme',
        repoKey: 'github.com/acme/app',
        version: 2,
        members: [
          { installation: 'did:key:z6Mkowner', url: 'https://owner.example:7777', participant: 'owner', name: 'web-dev', role: 'admin', joinedAt: 0 },
          { installation: 'did:key:z6Mkada', url: 'https://ada.example:7777', participant: 'ada', name: 'Ada', role: 'member', joinedAt: 1 },
        ],
        issuedAt: 0,
      },
      signature: 'sig',
    },
    verified: true,
    own: true,
    project: '/p/app',
  },
]

const feed = {
  rows: [
    {
      team: teamId,
      thread: threadResource,
      title: 'Fix the watcher race',
      project: 'github.com/acme/app',
      owner: 'Ada',
      level: 'team',
      updatedAt: 2,
      run: { id: 'r1', status: 'running' },
    },
  ],
  problems: [
    { member: 'did:key:z6Mkgrace', url: 'https://grace.example:7777', problem: 'peers.ask answered unreachable', hint: 'Ask Grace to reopen the app.' },
  ],
  accepted: 0,
}

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(seen.text).toMatchFileSnapshot(`./__screens__/flow-${name}-${seen.model.width}x${seen.model.height}.txt`))

const inScreen = (seen: Seen) => seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'team' && seen.model.overlay.rows.length > 0

/** A real clock: the TUI's own frames are the signal a wait needs, so a timer here only ever bounds a failure. */
const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/** `git init` and a github remote: the repository key `team.create` normalises, without a JJ install in the project. */
const makeProject = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const project = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-tui-team-' })
  const git = (args: ReadonlyArray<string>) =>
    Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(ChildProcess.make('git', [...args], { cwd: project, extendEnv: true }))
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
          { concurrency: 'unbounded' },
        )
        if (exitCode !== 0) return yield* Effect.die(new Error(`git ${args.join(' ')} failed: ${stderr}`))

        return stdout
      }),
    )
  yield* git(['init'])
  yield* git(['remote', 'add', 'origin', 'git@github.com:acme/app.git'])

  return project
})

describe('the team screen', () => {
  it('the /team name appears on a local install, and on a remote only while it exposes team.feed', () => {
    const names = (options: { readonly exposed: boolean; readonly channel?: 'local' | 'remote' }) =>
      Slash.rows({ ...model(options), channel: options.channel ?? 'local', place: options.channel ?? 'local', composer: { text: '/', caret: 1 } }).map(
        row => row.name,
      )
    // A local install runs the same plugins as `notre team`, so the command is there even when the built-in is off: the
    // screen says how to turn it on instead of the command list saying `nothing matches`.
    assert.include(names({ exposed: false }), 'team')
    assert.include(names({ exposed: true }), 'team')
    assert.notInclude(names({ exposed: false, channel: 'remote' }), 'team')
    assert.include(names({ exposed: true, channel: 'remote' }), 'team')
  })

  it('loads team.list then team.feed, and its sections are the roster and the feed', () => {
    // The screen is a plugin's: Enter opens the overlay and asks for its module, and the module's spec starts the read.
    ScreenRegistry.forget('team')
    const typed = type(model({ exposed: true }), '/team')
    const opening = Update.apply(typed, key('return'))
    assert.strictEqual(opening.commands[0]?._tag, 'LoadScreenSpec')
    ScreenRegistry.remember(teamScreen)
    const opened = Update.apply(opening.model, { _tag: 'ScreenSpecLoaded', id: 'team' })
    const command = opened.commands[0]
    assert.strictEqual(command?._tag, 'LoadScreen')
    if (command?._tag !== 'LoadScreen') return
    assert.strictEqual(command.operation, 'team.list')
    assert.strictEqual(command.also?.operation, 'team.feed')
    const loaded = Update.apply(opened.model, { _tag: 'ScreenLoaded', at: 0, id: 'team', query: '', output: teams, extra: feed }).model
    assert.strictEqual(loaded.overlay._tag, 'Screen')
    if (loaded.overlay._tag !== 'Screen') return
    assert.deepStrictEqual(
      loaded.overlay.rows.map(row => row.section),
      ['roster', 'roster', 'feed', 'feed'],
    )
    assert.deepStrictEqual(
      loaded.overlay.rows.map(row => row.label),
      ['★ web-dev', '· Ada', 'Fix the watcher race', '! did:key:z6Mkgrace did not answer'],
    )
    assert.include(loaded.overlay.rows[2]?.detail ?? '', 'Ada · team · running')
  })

  it('tab moves to the feed, and Enter opens the thread the row names', () => {
    const typed = type(model({ exposed: true }), '/team')
    ScreenRegistry.remember(teamScreen)
    const opened = Update.apply(Update.apply(typed, key('return')).model, { _tag: 'ScreenSpecLoaded', id: 'team' }).model
    const loaded = Update.apply(opened, { _tag: 'ScreenLoaded', at: 0, id: 'team', query: '', output: teams, extra: feed }).model
    // Tab reaches the feed section and its first row; Enter opens that thread.
    let next = Update.apply(loaded, key('tab')).model
    if (next.overlay._tag !== 'Screen') return expect.fail('the screen overlay stays open')
    assert.strictEqual(next.overlay.section, 1)
    next = Update.apply(next, key('return')).model
    assert.strictEqual(next.selected, threadResource)
  })

  live(
    'draws the roster and the feed of a team created on a real repository, and opens a feed row',
    () =>
      Effect.gen(function* () {
        const project = yield* makeProject
        // `team.visibility` needs the federation plugin: it reconciles the level as a share, through `shares.list`.
        const home = yield* scratchHome({
          // Team space needs membership, which ships off: a team is people on the same repository.
          plugins: {
            builtin: {
              federation: { enabled: true, config: { publicUrl: 'http://127.0.0.1:7340' } },
              inbox: { enabled: false },
              members: { enabled: true },
              team: { enabled: true },
            },
          },
        })
        const connection = localConnection({ home, project, capabilities: ['models', 'agent-loop'], scripted: [{ text: ['Ready.'] }] })
        yield* Effect.addFinalizer(() => connection.close)
        const thread = yield* connection.invoke(threadsCreate, { title: 'Team scratch thread', project })
        const roster = yield* connection.invoke(teamCreate, { project })
        yield* connection.invoke(teamVisibility, { team: roster.roster.team, thread: thread.id, level: 'team' })

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )
        yield* frameMatching(frames, seen => seen.model.connection === 'ready' && seen.text.includes('Team scratch thread'), 'the sidebar thread')

        // `/` loads the exposed tools; `/team` is in the list only once `team.feed` is among them.
        yield* term.type('/')
        yield* frameMatching(frames, seen => (seen.model.tools ?? []).some(entry => entry.operation === 'team.feed'), 'the exposed team operations')
        yield* term.type('team')
        yield* term.press('return')
        // The title carries the roster's count once `team.feed` answered: the recorded frame holds both rows, so wait for it.
        const opened = yield* frameMatching(frames, seen => inScreen(seen) && seen.text.includes('Team · roster · 2'), 'the team rows')
        assert.include(opened.text, 'Team · roster · 2', 'the title names the section Tab is in and the row count')
        assert.include(opened.text, '★ local')
        assert.include(opened.text, 'admin · github.com/acme/app')
        yield* snapshot('team', opened)

        // Tab reaches the feed: the thread's owner, its level and its run state, then the teammate that did not answer.
        yield* term.press('tab')
        const feedFrame = yield* frameMatching(frames, seen => inScreen(seen) && seen.text.includes('Team · feed'), 'the feed section')
        assert.include(feedFrame.text, 'Team scratch thread')
        assert.include(feedFrame.text, 'local · team · idle')
        yield* snapshot('team-feed', feedFrame)

        // Enter on the feed row opens the thread it names (the owner-keyed id `messages.*` takes).
        yield* term.press('return')
        const openedThread = yield* frameMatching(frames, seen => seen.model.selected?.endsWith(`/thread/${thread.id}`) === true, 'the opened thread')
        assert.isNotNull(openedThread.model.selected)

        yield* term.press('escape', 'escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    // Boots a runtime with SQLite, the team built-in and its federation identity, then runs the TUI's real loop: about
    // 3 s here, more when the machine is loaded.
    45_000,
  )
})
