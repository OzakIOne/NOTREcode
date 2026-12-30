import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import { ShellJobs, toolsCorePlugin, Workspace } from '@notrecode/tools-core'
import { workspacePlugin } from '@notrecode/workspace'
import { Effect, Fiber, FileSystem, Layer, Path, Schema, type Scope } from 'effect'
import { HttpClient, HttpClientResponse } from 'effect/http'
import { ChildProcess, type ChildProcessSpawner } from 'effect/process'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { bootedConnection } from './booted-connection.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching, settledFrame } from './screen-frames.ts'

/**
 * The Pull requests screen (`/pr`): a thread workspace's pull requests from `thread.pullRequest.list`, Enter on one to
 * read its URL, and `o` to open a new one — armed on the first press, run on the second. Nothing is mocked: the real
 * workspace plugin reads a real jj workspace, and the only stub is the forge's HTTP transport, which answers the
 * documented GitHub payloads in-process and records every request (the same seam `plugins/workspace` tests through).
 *
 * The screen publishes, so it is also where the rules for a write a person decides are checked: one press asks and
 * invokes nothing, the second publishes exactly once, and a workspace with no token reference names the setting that
 * turns publishing on instead of leaving an empty frame.
 */

/**
 * Thread ids and the workspace folder they name are minted per run: the snapshots keep the frame's shape. The context
 * column names that folder too (`Where · <machine> · notrecode-pr-…`): `maskFrameText` masks the machine and the run's
 * folder id, this masks what is left of the frame's own numbers.
 */
const clean = (text: string) =>
  text
    .replace(/●/gu, ' ')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu, '<id>')
    .replace(/thread-[0-9a-f-]+/gu, 'thread-<id>')
    // The context share is another plugin's live number, read asynchronously: the frame's shape is what this records.
    .replace(/ctx \d+% · cache \d+%/gu, 'ctx <n>% · cache <n>%')
    .replace(/ctx \d+%/gu, 'ctx <n>%')

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(clean(seen.text)).toMatchFileSnapshot(`./__screens__/flow-${name}-${seen.model.width}x${seen.model.height}.txt`))

const settled = (seen: Seen) => seen.model.connection === 'ready'
const inScreen = (seen: Seen) =>
  seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'pull-requests' && !seen.model.overlay.loading && settled(seen)
const shows = (seen: Seen, operation: string) => seen.model.overlay._tag === 'OpResult' && seen.model.overlay.operation === operation && settled(seen)

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/** What the pull request row of the screen reads: the operation the screen loaded, over the real contracts. */
const screenOf = (seen: Seen) => (seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'pull-requests' ? seen.model.overlay : null)

/** jj has no identity on a fresh machine: the child processes of this test and of the runtime get one explicitly. */
const jjIdentity = { JJ_USER: 'Notrecode Test', JJ_EMAIL: 'test@notrecode.local' }

/** A jj project with a `main` bookmark and a GitHub `origin`: where a thread workspace branches from. */
const initRepo = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-pr-' })
  // A thread workspace defaults to the sibling `<root>-threads`, which the scoped temporary directory does not cover.
  yield* Effect.addFinalizer(() => fs.remove(`${root}-threads`, { recursive: true, force: true }).pipe(Effect.ignore))
  const jj = (cwd: string, args: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const child = yield* ChildProcess.make('jj', ['--no-pager', '--color', 'never', ...args], { cwd, env: jjIdentity, extendEnv: true })
      const code = yield* child.exitCode
      if (Number(code) !== 0) return yield* Effect.die(new Error(`jj ${args.join(' ')} exited ${Number(code)}`))
    }).pipe(Effect.scoped)
  yield* jj(root, ['git', 'init'])
  yield* fs.writeFileString(path.join(root, 'README.md'), 'base\n')
  yield* jj(root, ['describe', '-m', 'base'])
  yield* jj(root, ['bookmark', 'create', 'main', '-r', '@'])
  yield* jj(root, ['git', 'remote', 'add', 'origin', 'git@github.com:example/project.git'])
  yield* jj(root, ['new'])

  return { root, jj }
})

/** One pull request as GitHub answers it, reduced to the fields the operation decodes. */
interface StubPull {
  readonly number: number
  readonly title: string
  readonly html_url: string
  readonly state: 'open' | 'closed'
  readonly head: { readonly ref: string }
  readonly base: { readonly ref: string }
}

/** The pull request GitHub answers a POST with: what the body asked for, numbered and linked. */
const created = (sent: { readonly title: string; readonly head: string; readonly base: string }): StubPull => ({
  number: 8,
  title: sent.title,
  html_url: 'https://github.com/example/project/pull/8',
  state: 'open',
  head: { ref: sent.head },
  base: { ref: sent.base },
})

/** `workspaces.create` answered a workspace: the test reads the folder it was created in. */
const WorkspaceOutput = Schema.Struct({ path: Schema.String })

/** A request body as the plugin sent it: the fields `POST .../pulls` takes, decoded once at this boundary. */
const Created = Schema.Struct({ title: Schema.String, head: Schema.String, base: Schema.String })

/**
 * The forge's HTTP transport, in process: the repository pull requests for a GET (filtered by `head` and `state` as
 * GitHub filters them) and the created one for a POST. Every request is recorded, so the frames prove which calls the
 * keys made — and `posts` proves a single press published nothing.
 */
const stubForge = () => {
  const requests: Array<string> = []
  const bodies: Array<Schema.Schema.Type<typeof Created>> = []
  const pulls: Array<StubPull> = []
  const answer = (request: { readonly method: string; readonly url: string; readonly text: string }) => {
    requests.push(`${request.method} ${request.url}`)
    const url = new URL(request.url)
    if (request.method === 'POST') {
      const sent = Schema.decodeUnknownSync(Created)(JSON.parse(request.text))
      bodies.push(sent)
      const pull = created(sent)
      pulls.unshift(pull)
      return pull
    }
    const head = url.searchParams.get('head')
    const state = url.searchParams.get('state') ?? 'all'
    return pulls.filter(pull => (head === null || head === `example:${pull.head.ref}`) && (state === 'all' || pull.state === state))
  }
  const client = HttpClient.make(request =>
    Effect.sync(() => {
      const text = request.body._tag === 'Uint8Array' ? new TextDecoder().decode(request.body.body) : ''
      return HttpClientResponse.fromWeb(request, new Response(JSON.stringify(answer({ ...request, text })), { status: 200 }))
    }),
  )
  return { client, requests, bodies, posts: () => requests.filter(entry => entry.startsWith('POST')).length }
}

// The landing queue ships on and requires `workspace`, which requires `tools`, and the REPL ships on and requires `tools`:
// this screen mounts its own workspace plugin and tools stand-in, so the built-in entries stay off in this home.
const config = { plugins: { builtin: { inbox: { enabled: false }, 'integration-queue': { enabled: false }, 'cli-repl': { enabled: false } } } }

/**
 * A plugin whose setup gets services the runtime does not own, the way the `tools` entry wires
 * tools-core: the layer builds in the plugin's generation scope, so what it acquires closes with the generation.
 */
const withServices = <Rest, A>(plugin: Plugin<Rest | A>, services: Layer.Layer<A, never, never>): Plugin<Rest> =>
  definePlugin({
    id: plugin.id,
    version: plugin.version,
    operations: plugin.operations ?? [],
    setup: Effect.flatMap(Layer.build(services), context => Effect.provide(plugin.setup, context)),
  })

/** The platform services the entry point provides once (`NodeServices.layer`): what a plugin that spawns or reads files takes. */
type PlatformServices = FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner

/**
 * The tools a thread workspace scopes (`workspace.root`), on the project this test prepares: the contract the workspace
 * plugin contributes to, with the file and shell tools that read it.
 */
const toolsOn = (project: string) =>
  withServices<PlatformServices, Workspace | ShellJobs>(toolsCorePlugin(), Layer.mergeAll(Workspace.layer(project), ShellJobs.layer))

/** The thread the screen reads: a message creates it, as a person starts one from the composer. */
const startedThread = (term: Effect.Success<ReturnType<typeof makeTestTerminal>>, frames: Effect.Success<typeof makeFrames>) =>
  Effect.gen(function* () {
    yield* frameMatching(frames, seen => settled(seen) && seen.text.includes('no threads yet'), 'the ready runtime')
    yield* term.type('the parser drops the last line')
    yield* term.press('return')
    const created = yield* settledFrame(
      frames,
      // `run` is also null before the turn starts: the scripted answer drawn is what says the turn finished.
      seen => seen.model.selected !== null && settled(seen) && seen.model.run === null && seen.text.includes('noted'),
      'the thread and its settled turn',
    )

    return created.model.selected ?? ''
  })

/** `/pr`, typed in the composer, and the screen once it loaded its rows or its refusal. */
const opened = (term: Effect.Success<ReturnType<typeof makeTestTerminal>>, frames: Effect.Success<typeof makeFrames>, what: string) =>
  Effect.gen(function* () {
    yield* term.type('/pr')
    // The list needs the exposed operations, which arrive after the first frame: type, then press once it shows.
    yield* frameMatching(frames, seen => seen.text.includes('/pr') && seen.model.focus === 'composer', 'the slash row')
    yield* term.press('return')
    return yield* settledFrame(frames, inScreen, what)
  })

describe('the pull requests screen', () => {
  live(
    'lists a workspace pull request, reads its URL on Enter, and opens one only after a second o',
    () =>
      Effect.gen(function* () {
        const { root, jj } = yield* initRepo
        const forge = stubForge()
        const home = yield* scratchHome(config)
        const connection = yield* bootedConnection({
          home,
          project: root,
          capabilities: ['models', 'agent-loop'],
          scripted: [{ text: ['noted'] }],
          // The token is a reference the server resolves; this installation reads it from the environment.
          env: { NOTRECODE_SECRET_GITHUB: 'fixture-token-never-printed' },
          // The real workspace plugin, with the forge's transport stubbed instead of reaching GitHub, and the tools its
          // `workspace.root` contribution scopes: what an installation that configured `workspace.pullRequests.github.secret` runs.
          plugins: [toolsOn(root), workspacePlugin({ environment: jjIdentity, pullRequests: { github: { secret: 'secret:GITHUB' }, http: forge.client } })],
        })
        yield* Effect.addFinalizer(() => connection.close)

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )

        // A thread with a workspace on the jj project, one described change and its bookmark: what a pull request publishes.
        const thread = yield* startedThread(term, frames)
        // The workspace `workspaces.create` recorded: the folder the branch is described and bookmarked in.
        const directory = Schema.decodeUnknownSync(WorkspaceOutput)(yield* connection.invokeEncoded('workspaces.create', { thread, project: root })).path
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* fs.writeFileString(path.join(directory, 'work.txt'), 'thread work\n')
        yield* jj(directory, ['describe', '-m', 'Publish the thread change'])
        yield* jj(directory, ['new'])
        yield* jj(directory, ['bookmark', 'create', 'topic', '-r', '@-'])

        // Nothing published yet: one row that names the key that opens it and the setting that turns publishing on.
        const empty = yield* opened(term, frames, 'the pull requests screen')
        assert.strictEqual(screenOf(empty)?.rows.length, 1, 'a workspace with no pull request lists one row')
        assert.include(empty.text, 'no pull request', 'the row says there is nothing to show')
        assert.include(empty.text, 'o opens one', 'and names the key that opens the first one')
        yield* snapshot('pr-empty', empty)

        // One press arms the action and publishes nothing; the second press publishes exactly once.
        yield* term.type('o')
        const armed = yield* settledFrame(frames, seen => seen.text.includes('any other key cancels'), 'the open confirmation')
        assert.include(armed.text, 'press o again', 'the second press is what runs it')
        assert.strictEqual(forge.posts(), 0, 'the first press published nothing')
        yield* snapshot('pr-armed', armed)

        yield* term.type('o')
        const openedPull = yield* settledFrame(frames, seen => shows(seen, 'thread.pullRequest.open'), 'the open result')
        assert.include(openedPull.text, '#8 open · the parser drops the last')
        assert.include(openedPull.text, 'https://github.com/example/project/pull/8')
        assert.strictEqual(forge.posts(), 1, 'the second press published one pull request')
        // What it sent: the thread's title, and the branch and base the server resolved from the workspace.
        assert.deepStrictEqual(forge.bodies, [{ title: 'the parser drops the last line', head: 'topic', base: 'main' }])
        // The branch the forge was asked about is the workspace bookmark: the screen resolved this thread's workspace.
        assert.deepStrictEqual(forge.requests.at(-2), 'GET https://api.github.com/repos/example/project/pulls?state=open&per_page=50&head=example%3Atopic')
        yield* snapshot('pr-opened', openedPull)

        // Back on the screen, the reload lists what the forge now holds.
        yield* term.press('escape')
        const listed = yield* settledFrame(frames, seen => inScreen(seen) && seen.text.includes('#8 open'), 'the row the open added')
        assert.include(listed.text, '#8 open · the parser drops the last')
        assert.include(listed.text, 'topic → main · github')
        yield* snapshot('pr-row', listed)

        // Enter on the row reads the branch through `thread.pullRequest.list` again and shows the URL to open.
        yield* term.press('return')
        const url = yield* settledFrame(frames, seen => shows(seen, 'thread.pullRequest.list'), 'the URL of the row')
        assert.include(url.text, 'https://github.com/example/project/pull/8')
        yield* snapshot('pr-url', url)

        // The same rows at a wider terminal: both sizes are the recorded evidence.
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the screen after the result')
        yield* term.resize(120, 40)
        const wide = yield* settledFrame(frames, seen => inScreen(seen) && seen.model.width === 120, 'the wide frame')
        yield* snapshot('pr-wide', wide)

        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    90_000,
  )

  live(
    'names the setting that turns publishing on when the installation configures no token',
    () =>
      Effect.gen(function* () {
        const { root } = yield* initRepo
        const home = yield* scratchHome(config)
        // No `pullRequests`: publishing is off, exactly as a fresh installation has it.
        const connection = yield* bootedConnection({
          home,
          project: root,
          capabilities: ['models', 'agent-loop'],
          scripted: [{ text: ['noted'] }],
          plugins: [toolsOn(root), workspacePlugin({ environment: jjIdentity })],
        })
        yield* Effect.addFinalizer(() => connection.close)

        // Wide enough that the whole refusal, and the command in it, is drawn: the frame is the evidence.
        const term = yield* makeTestTerminal({ columns: 120, rows: 40 })
        const frames = yield* makeFrames
        yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(Effect.provideService(Terminal.Terminal, term.terminal), Effect.forkScoped)
        yield* startedThread(term, frames)

        const refused = yield* opened(term, frames, 'the pull request refusal')
        assert.include(refused.text, 'workspace.pullRequests.github.secret', 'the screen names the setting that turns publishing on')
        // The hint wraps over its footer, so the frame draws the setting whole (never cut mid-command) and the whole
        // command is what the refusal carries, which the frame wraps between words.
        assert.include(
          refused.model.overlay._tag === 'Screen' ? refused.model.overlay.error : '',
          'notre config set workspace.pullRequests.github.secret',
          'and the command that sets it',
        )
        yield* snapshot('pr-refused', refused)

        yield* term.press('escape', 'ctrl+q')
      }),
    60_000,
  )
})
