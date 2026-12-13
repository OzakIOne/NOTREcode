import { assert, describe, it } from '@effect/vitest'
import { agentEvents } from '@notrecode/agent-loop/contracts'
import { connect } from '@notrecode/transport/client'
import { chromium, type Locator, type Page } from '@playwright/test'
import { Context, Deferred, Effect, FileSystem, Layer, Option, Path, Ref, Schedule, Schema, Stream } from 'effect'
import { ChildProcess } from 'effect/process'
import { Socket } from 'effect/socket'
import { platform } from './dev-session.ts'
import { setupLeft, startOwnedServe } from './served-app.ts'

/**
 * True HMR, server side (plans/work/true-hmr.md S1, S2): a plugin's source edited under a running `notre serve` is live
 * within seconds in the same process. The page that is open keeps its connection and never reloads, a turn streaming
 * through the edit finishes, and the server's pid never changes. An edit whose setup fails keeps the version that serves
 * and is reported in `notre health list`; the next save that loads replaces it.
 *
 * The server runs from source (`apps/cli/src/main.ts`) with a real `vite build` of the web UI (`NOTRECODE_WEB_DIST`), a
 * scripted model and a scratch home. The turn calls a shell tool that waits on a gate file, so it is in flight while the
 * source is rewritten; the gate opens only after the new behaviour is served.
 *
 * Two kinds of plugin source: a plugin file in the home's `plugins/` (S1), and a built-in package's own source in this
 * checkout under `notre serve --hot` (S2), the launcher, whose panel description `ui.contributions` answers. The checkout
 * file is put back however the test ends; the failing edit throws only in the server that carries this test's nonce, so a
 * server another test boots meanwhile loads the launcher as usual.
 *
 * The web half (S3): under `--hot` the server rebuilds the web UI on save, and the open page swaps the edited view in
 * place, keeping its draft, its window and its socket; a view the server never imports reloads no server code.
 *
 * A core edit (S5): a kernel file saved under `--hot` runs the takeover `notre serve --restart` runs, so a server on the new
 * code takes the address over; the page reconnects without a reload and the turn finishes in the draining one.
 *
 * A swapped view keeps each panel's state (P1): the new build's instance starts from the Model the old one held, decoded
 * with its own model Schema; a Model that changed shape starts over and the panel says so.
 */

const repoRoot = `${import.meta.dirname}/../../..`
const cliEntry = `${repoRoot}/apps/cli/src/main.ts`
const webBuild = `${repoRoot}/apps/web/src/build.ts`
const launcherMetadata = `${repoRoot}/plugins/launcher/src/ui-metadata.ts`
const launcherPlugin = `${repoRoot}/plugins/launcher/src/plugin.ts`
const launcherDescription = 'Choose a view to open here.'
const threadListView = `${repoRoot}/plugins/threads/src/ui/thread-list.ts`
const kernelEntry = `${repoRoot}/packages/kernel/src/index.ts`
/** The `--hot` watcher: core code a server imports only once its kernel booted, after every built-in. */
const hotPluginsModule = `${repoRoot}/packages/runtime/src/hot-plugins.ts`
const workflowsPlugin = `${repoRoot}/plugins/workflows/src/plugin.ts`
const diagramsMetadata = `${repoRoot}/plugins/diagrams/src/ui-metadata.ts`
const agentsView = `${repoRoot}/plugins/agents/src/ui/agents.ts`
/** A design token: CSS-only in intent, core code in the watcher's eyes, because every view imports its module. */
const designTokens = `${repoRoot}/packages/design/src/tokens.ts`

const Created = Schema.Struct({ id: Schema.String })
const Started = Schema.Struct({ runId: Schema.String })
const Said = Schema.fromJsonString(Schema.Struct({ text: Schema.String }))
const Served = Schema.fromJsonString(Schema.Struct({ pid: Schema.Int }))
const HealthEntries = Schema.fromJsonString(
  Schema.Struct({ entries: Schema.Array(Schema.Struct({ source: Schema.String, problem: Schema.String, hint: Schema.String })) }),
)

/** One plugin file as a person keeps one in the installation's plugin directory, answering `answer`. */
const greetPlugin = (answer: string) =>
  [
    "import { contribute, defineOperation, definePlugin } from '@notrecode/kernel'",
    "import { exposeTools } from '@notrecode/mcp'",
    "import { Effect, Schema } from 'effect'",
    '',
    "const say = defineOperation({ id: 'greet.say', kind: 'query', description: 'Says hello.', input: Schema.Struct({}), output: Schema.Struct({ text: Schema.String }) })",
    '',
    'export default definePlugin({',
    "  id: 'greet',",
    "  version: '1.0.0',",
    '  operations: [say],',
    '  setup: Effect.succeed([',
    `    contribute(say).impl({ name: 'greet', run: () => Effect.succeed({ text: ${JSON.stringify(answer)} }) }),`,
    "    exposeTools({ name: 'greet', entries: [{ _tag: 'Tool', operation: 'greet.say', render: { _tag: 'Text', lines: ['{text}'] } }] }),",
    '  ]),',
    '})',
    '',
  ].join('\n')

const seen = (locator: Locator, what: string) =>
  Effect.tryPromise(() => locator.waitFor({ state: 'visible', timeout: 90_000 })).pipe(
    Effect.catch(() =>
      Effect.flatMap(
        Effect.promise(() => locator.page().locator('body').innerText()),
        text => Effect.die(new Error(`the page never showed ${what}; it showed:\n${text.slice(0, 1_500)}`)),
      ),
    ),
  )

const composer = (page: Page) => page.getByRole('combobox', { name: 'Message' })

const modKey = globalThis.process.platform === 'darwin' ? 'Meta' : 'Control'

/** Runs one palette row: what a person types, then the row (`row`: a selector under the list). */
const palette = (page: Page, options: { readonly query: string; readonly row: string }) =>
  Effect.promise(async () => {
    await page.keyboard.press(`${modKey}+k`)
    await page.locator('#palette-input').fill(options.query)
    await page.locator(`#palette-list ${options.row}`).first().click({ timeout: 30_000 })
  })

/** The ids of the shown panels drawing the Agents view (a group draws its active tab only). */
const agentsPanels = (page: Page) =>
  Effect.promise(() => page.locator('[data-wb-body]:has(#agents-panel)').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-wb-body') ?? '')))

/** A real `vite build` of this tree, made once for the file: what every server here serves. */
class WebBuild extends Context.Service<WebBuild, { readonly directory: string }>()('test/served-hot-reload/WebBuild') {}

const webBuildLayer = Layer.effect(
  WebBuild,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-hot-web-' })
    const child = yield* ChildProcess.make(globalThis.process.execPath, [webBuild, '--out-dir', directory], {
      extendEnv: true,
      stdout: 'ignore',
      stderr: 'pipe',
    })
    const stderr = yield* child.stderr.pipe(Stream.decodeText, Stream.mkString)
    const code = yield* child.exitCode
    if (Number(code) !== 0) return yield* Effect.die(new Error(`the web build exited ${String(code)}: ${stderr.slice(-2_000)}`))

    return { directory }
  }),
).pipe(Layer.provideMerge(platform))

/** Waits on a fact another process makes true, reading it every 50 ms, for at most `within`. */
const eventually = <E, R>(fact: Effect.Effect<boolean, E, R>, within: `${number} seconds`, what: Effect.Effect<string>) =>
  fact.pipe(
    Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: done => done }),
    Effect.timeoutOption(within),
    Effect.flatMap(
      Option.match({ onNone: () => Effect.flatMap(what, text => Effect.die(new Error(`timed out waiting for ${text}`))), onSome: () => Effect.void }),
    ),
  )

/** Whether `pid` still runs: signal 0 checks without sending anything. */
const isAlive = (pid: number) => {
  try {
    globalThis.process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** The pid of the successor a core edit started, from the line the handing-over server prints. */
const successorOf = (served: { readonly serve: { readonly stderr: Effect.Effect<string> }; readonly failure: (what: string) => Effect.Effect<string> }) =>
  Effect.gen(function* () {
    let successor = 0
    yield* eventually(
      Effect.map(served.serve.stderr, text => {
        successor = Number(/handed over to pid (\d+)/u.exec(text)?.[1] ?? 0)
        return successor !== 0
      }),
      '60 seconds',
      served.failure('a core edit to start a successor'),
    )

    return successor
  })

/** A checkout file this test rewrites, put back as it was however the test ends. */
const checkoutFile = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const original = yield* Effect.acquireRelease(fs.readFileString(file), text => fs.writeFileString(file, text).pipe(Effect.orDie))

    return { original, write: (text: string) => fs.writeFileString(file, text) }
  })

/** A scratch home served from source, the owner's HTTP calls on it, and the gated turn's files. */
const servedHome = (options: {
  readonly args: ReadonlyArray<string>
  readonly plugins?: Readonly<Record<string, string>>
  /** Serve a copy of the file's web build that the server may rebuild into (`--hot`), instead of the shared one. */
  readonly ownWebBuild?: boolean
  /** Settings this server reads from its environment (a bound, a nonce): merged over the defaults. */
  readonly environment?: Readonly<Record<string, string>>
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const web = yield* WebBuild
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-hot-serve-' })
    const home = path.join(root, 'home')
    const project = path.join(root, 'project')
    const started = path.join(root, 'started')
    const gate = path.join(root, 'gate')
    const script = path.join(root, 'turns.json')
    for (const directory of [home, project, path.join(home, 'plugins')]) yield* fs.makeDirectory(directory, { recursive: true })
    yield* fs.writeFileString(
      path.join(home, 'config.json'),
      // A shell tool runs without asking; a plugin file's empty grant runs where the host cannot take the network away.
      `${JSON.stringify(setupLeft({ approvals: { mode: 'full-access' }, plugins: { isolationNetwork: { allowUnenforced: true } } }), null, 2)}\n`,
    )
    yield* fs.writeFileString(
      script,
      JSON.stringify([
        {
          match: 'through the edit',
          text: ['Waiting for the gate.'],
          toolCalls: [{ name: 'shell_run', params: { command: `touch ${started}; while [ ! -e ${gate} ]; do sleep 0.05; done; echo gate-open` } }],
        },
        { match: 'through the edit', text: ['Finished after the edit.'] },
      ]),
    )
    for (const [name, text] of Object.entries(options.plugins ?? {})) yield* fs.writeFileString(path.join(home, 'plugins', name), text)
    const nonce = crypto.randomUUID()
    const webDist = options.ownWebBuild === true ? path.join(root, 'web') : web.directory
    if (options.ownWebBuild === true) yield* fs.copy(web.directory, webDist)
    const serve = yield* startOwnedServe({
      bundle: cliEntry,
      home,
      cwd: project,
      args: options.args,
      env: {
        NOTRECODE_SHARED_SERVER: 'off',
        NOTRECODE_WEB_DIST: webDist,
        NOTRECODE_SCRIPTED_MODEL: script,
        NOTRECODE_TEST_HOT_NONCE: nonce,
        // A successor (a core edit's takeover) is trusted soon, so the old server leaves while the page is open.
        NOTRECODE_SERVE_PROBATION_MS: '2000',
        ...options.environment,
      },
    })
    yield* Effect.addFinalizer(() => serve.closeOwnerPipe)
    const token = (yield* fs.readFileString(path.join(home, 'secrets', 'SERVER_OWNER'))).trim()

    const call = (id: string, input: Schema.Json) =>
      Effect.tryPromise(async () => {
        const response = await fetch(`${serve.url}/invoke/${id}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify(input),
        })
        const body = await response.text()
        if (response.status !== 200) throw new Error(`${id} answered ${response.status}: ${body}`)
        return body
      })
    const recordedPid = Effect.map(fs.readFileString(path.join(home, 'servers', 'served.json')), text => Schema.decodeUnknownSync(Served)(text).pid)
    const failure = (what: string) => serve.stderr.pipe(Effect.map(text => `${what}\nserver stderr:\n${text.slice(-3_000)}`))
    return { serve, home, token, call, recordedPid, failure, nonce, files: { started, gate } }
  })

declare global {
  interface Window {
    __hotMarker?: number
  }
}

/**
 * The whole claim around one `edit`: a page open and a turn in flight before it, `answered` true within seconds after
 * it, then the turn finishes, nothing was delivered twice, the pid is the same and the page kept its socket and window.
 */
const liveThroughAnEdit = (options: {
  readonly served: Effect.Success<ReturnType<typeof servedHome>>
  readonly edit: Effect.Effect<void, unknown>
  readonly answered: Effect.Effect<boolean, unknown>
  /** A core edit: a successor takes the address over, so the pid changes and the page reconnects (without a reload). */
  readonly takeover?: boolean
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const { serve, token, call, recordedPid, failure, files } = options.served
    assert.strictEqual(yield* recordedPid, serve.pid, 'the home records the server the test started')

    // The page, open before anything moves: every socket it opens is recorded with whether it closed since.
    const browser = yield* Effect.acquireRelease(
      Effect.promise(() => chromium.launch()),
      instance => Effect.promise(() => instance.close()),
    )
    const page = yield* Effect.promise(() => browser.newPage({ viewport: { width: 1280, height: 800 } }))
    const sockets: Array<{ readonly url: string; closed: boolean }> = []
    page.on('websocket', socket => {
      const entry = { url: socket.url(), closed: false }
      sockets.push(entry)
      socket.on('close', () => (entry.closed = true))
    })
    yield* Effect.promise(() => page.goto(serve.url))
    yield* seen(composer(page), 'the composer')
    yield* Effect.promise(() => page.evaluate(() => void (globalThis.window.__hotMarker = 1)))
    let loads = 0
    page.on('load', () => (loads += 1))
    const openBeforeEdit = sockets.filter(socket => !socket.closed)
    assert.isAbove(openBeforeEdit.length, 0, 'the page holds its connection before the edit')

    // A turn in flight across the edit, followed the way a page does.
    const thread = yield* Effect.flatMap(call('threads.create', { title: 'a turn through a plugin edit' }), body =>
      Schema.decodeUnknownEffect(Schema.fromJsonString(Created))(body),
    )
    const client = yield* connect(serve.url.replace(/^http/u, 'ws'), { token }).pipe(Effect.provide(Socket.layerWebSocketConstructorGlobal))
    const cursors = yield* Ref.make<ReadonlyArray<number>>([])
    const finished = yield* Deferred.make<void>()
    yield* client.stream(agentEvents, { threadId: thread.id }).pipe(
      Stream.runForEach(output =>
        output._tag === 'Lagged'
          ? Ref.update(cursors, all => [...all, -1])
          : Ref.update(cursors, all => [...all, output.cursor]).pipe(
              Effect.andThen(output.event._tag === 'TurnFinished' ? Deferred.succeed(finished, undefined) : Effect.void),
            ),
      ),
      Effect.forkScoped,
    )
    yield* call('messages.send', { thread: thread.id, parts: [{ _tag: 'Text', text: 'Keep working through the edit.' }] })
    const run = yield* Effect.flatMap(call('agent.run', { threadId: thread.id }), body => Schema.decodeUnknownEffect(Schema.fromJsonString(Started))(body))
    yield* eventually(fs.exists(files.started), '60 seconds', failure('the turn to reach its gate'))

    // The edit: the plugin's source changes on disk, nothing else is asked of the server.
    yield* options.edit
    // A successor boots a whole server from source first; an in-process reload takes seconds.
    yield* eventually(
      options.answered.pipe(Effect.orElseSucceed(() => false)),
      options.takeover === true ? '120 seconds' : '20 seconds',
      failure('the edited behaviour to be served'),
    )

    yield* fs.writeFileString(files.gate, '')
    const done = yield* Deferred.await(finished).pipe(Effect.timeoutOption('60 seconds'))
    if (Option.isNone(done)) return yield* Effect.die(new Error(yield* failure('the turn did not finish after the edit')))
    assert.include(yield* call('runs.get', { runId: run.runId }), '"completed"', 'the run ended completed, not interrupted')
    const received = yield* Ref.get(cursors)
    assert.notInclude(received, -1, 'the follower never fell behind')
    assert.deepStrictEqual(
      received,
      [...new Set(received)].sort((a, b) => a - b),
      'nothing was delivered twice',
    )

    assert.strictEqual(loads, 0, 'the page did not reload')
    assert.strictEqual(yield* Effect.promise(() => page.evaluate(() => globalThis.window.__hotMarker)), 1, 'the window kept its state')
    if (options.takeover === true) {
      const next = yield* recordedPid
      assert.notStrictEqual(next, serve.pid, 'a successor on the new code serves the home')
      assert.isTrue(globalThis.process.kill(next, 0), 'the successor is alive')
      return
    }
    // The same process served all of it, and the page never noticed.
    assert.strictEqual(yield* recordedPid, serve.pid, 'the home still records the same server')
    assert.isTrue(globalThis.process.kill(serve.pid, 0), 'the server process is alive')
    assert.isTrue(
      openBeforeEdit.some(socket => !socket.closed),
      `the page kept a connection it held before the edit: ${JSON.stringify(sockets)}`,
    )
  })

/** Whether `ui.contributions` answers `text` now (a panel description, a block title); the page reads the same operation. */
const contributionsSay = (call: (id: string, input: Schema.Json) => Effect.Effect<string, unknown>, text: string) =>
  Effect.map(call('ui.contributions', {}), body => body.includes(JSON.stringify(text).slice(1, -1)))

/** Appended to a launcher source: each import keeps `payload` for good, in the server carrying `nonce` only. */
const keptPerImport = (nonce: string, payload: string) =>
  [
    '',
    `if (globalThis.process.env['NOTRECODE_TEST_HOT_NONCE'] === ${JSON.stringify(nonce)}) {`,
    '  globalThis.hotProbeKept ??= []',
    `  globalThis.hotProbeKept.push(${payload})`,
    '}',
    '',
  ].join('\n')

const occurrences = (text: string, needle: string) => text.split(needle).length - 1

/** One save of the launcher's description (`text`), waited on until the server says it reloaded. */
const saveLauncher = (options: {
  readonly served: Effect.Success<ReturnType<typeof servedHome>>
  readonly metadata: Effect.Success<ReturnType<typeof checkoutFile>>
  readonly text: string
}) =>
  Effect.gen(function* () {
    const reloads = occurrences(yield* options.served.serve.stderr, 'hot: reloaded')
    yield* options.metadata.write(options.metadata.original.replace(launcherDescription, options.text))
    yield* eventually(
      Effect.map(options.served.serve.stderr, text => occurrences(text, 'hot: reloaded') > reloads),
      '60 seconds',
      options.served.failure(`the save "${options.text}" to reload`),
    )
  })

/** Saves the launcher (`label` and a count) until the server said `until` `times` times, at most `saves` saves. */
const saveUntil = (options: {
  readonly served: Effect.Success<ReturnType<typeof servedHome>>
  readonly metadata: Effect.Success<ReturnType<typeof checkoutFile>>
  readonly label: string
  readonly until: string
  readonly times: number
  readonly saves: number
}) =>
  Effect.gen(function* () {
    const said = Effect.map(options.served.serve.stderr, text => occurrences(text, options.until) >= options.times)
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- each save waits on the reload before the next
    for (let save = 1; save <= options.saves && !(yield* said); save += 1)
      yield* saveLauncher({ served: options.served, metadata: options.metadata, text: `Choose a view, ${options.label} ${save}.` })
    yield* eventually(said, '15 seconds', options.served.failure(`"${options.until}" ${options.times} time(s) within ${options.saves} saves`))
  })

describe('notre serve: a plugin edit is live in the running server', () => {
  it.layer(webBuildLayer, { excludeTestServices: true, timeout: '10 minutes' })(it => {
    it.effect(
      'a plugin file: the edited plugin answers anew within seconds, same pid, the page keeps its socket, the streaming turn finishes',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const served = yield* servedHome({ args: [], plugins: { 'greet.plugin.ts': greetPlugin('hello') } })
          const said = Effect.map(served.call('greet.say', {}), body => Schema.decodeUnknownSync(Said)(body).text)
          assert.strictEqual(yield* said, 'hello', 'the plugin file as booted')
          const fs = yield* FileSystem.FileSystem
          yield* liveThroughAnEdit({
            served,
            edit: fs.writeFileString(path.join(served.home, 'plugins', 'greet.plugin.ts'), greetPlugin('hello, edited')),
            answered: Effect.map(said, text => text === 'hello, edited'),
          })
        }).pipe(Effect.scoped),
      // One server from source, one browser and one scripted turn.
      300_000,
    )

    it.effect(
      'a built-in under --hot: its edited source is served within seconds, same pid, the page keeps its socket, the streaming turn finishes',
      () =>
        Effect.gen(function* () {
          const metadata = yield* checkoutFile(launcherMetadata)
          const served = yield* servedHome({ args: ['--hot'] })
          assert.isTrue(yield* contributionsSay(served.call, launcherDescription), 'the launcher as booted')
          const edited = 'Choose a view, edited live.'
          yield* liveThroughAnEdit({
            served,
            edit: metadata.write(metadata.original.replace(launcherDescription, edited)),
            answered: contributionsSay(served.call, edited),
          })
        }).pipe(Effect.scoped),
      300_000,
    )

    it.effect(
      'a built-in edit whose setup throws keeps the version serving and says so in health.list; the next good save loads',
      () =>
        Effect.gen(function* () {
          const plugin = yield* checkoutFile(launcherPlugin)
          const metadata = yield* checkoutFile(launcherMetadata)
          const served = yield* servedHome({ args: ['--hot'] })
          const reported = Effect.map(
            served.call('health.list', { source: 'hot:@notrecode/launcher' }),
            body => Schema.decodeUnknownSync(HealthEntries)(body).entries,
          )
          assert.isTrue(yield* contributionsSay(served.call, launcherDescription), 'the launcher as booted')

          // Its setup dies in this server only: another test's server booting meanwhile has no nonce.
          const throwing = plugin.original.replace(
            'setup: Effect.succeed([',
            `setup: globalThis.process.env['NOTRECODE_TEST_HOT_NONCE'] === ${JSON.stringify(served.nonce)} ? Effect.die(new Error('hot probe failure')) : Effect.succeed([`,
          )
          assert.notStrictEqual(throwing, plugin.original, 'the edit reached the setup')
          yield* plugin.write(throwing)
          yield* eventually(
            Effect.map(reported, entries => entries.length > 0),
            '20 seconds',
            served.failure('health.list to report the edit that was kept out'),
          )
          const [entry] = yield* reported
          assert.include(entry?.problem ?? '', 'keeps serving', 'the entry says the previous version serves')
          assert.include(entry?.hint ?? '', 'plugins/launcher/src/plugin.ts', 'the hint names the file to fix')
          assert.isTrue(yield* contributionsSay(served.call, launcherDescription), 'the previous launcher still answers')
          assert.isTrue(globalThis.process.kill(served.serve.pid, 0), 'the server never went down')

          // Fixed: the next save that loads is served, and the entry is answered.
          yield* plugin.write(plugin.original)
          const edited = 'Choose a view, fixed and edited.'
          yield* metadata.write(metadata.original.replace(launcherDescription, edited))
          yield* eventually(
            contributionsSay(served.call, edited).pipe(Effect.orElseSucceed(() => false)),
            '20 seconds',
            served.failure('the fixed edit to be served'),
          )
          yield* eventually(
            Effect.map(reported, entries => entries.length === 0),
            '20 seconds',
            served.failure('the health entry to be answered'),
          )
        }).pipe(Effect.scoped),
      300_000,
    )

    // Breaker finding B1 (plans/work/true-hmr.md): one save of a good and a broken built-in kept both out, under one
    // health entry naming both, which no later save ever answered.
    it.effect(
      'a save mixing a good and a broken built-in serves the good one at once; only the broken one is reported, and its fix answers it',
      () =>
        Effect.gen(function* () {
          const metadata = yield* checkoutFile(launcherMetadata)
          const workflows = yield* checkoutFile(workflowsPlugin)
          const served = yield* servedHome({ args: ['--hot'] })
          const reported = Effect.map(served.call('health.list', {}), body =>
            Schema.decodeUnknownSync(HealthEntries)(body).entries.filter(entry => entry.source.startsWith('hot:')),
          )
          const throwing = workflows.original.replace(
            'setup: Effect.succeed([',
            `setup: globalThis.process.env['NOTRECODE_TEST_HOT_NONCE'] === ${JSON.stringify(served.nonce)} ? Effect.die(new Error('hot probe failure')) : Effect.succeed([`,
          )
          assert.notStrictEqual(throwing, workflows.original, 'the edit reached the workflows setup')
          const edited = 'Choose a view, saved with a broken neighbour.'
          // One save of both: written back to back, inside the watcher's batch window.
          yield* Effect.all([metadata.write(metadata.original.replace(launcherDescription, edited)), workflows.write(throwing)], { concurrency: 'unbounded' })
          yield* eventually(
            contributionsSay(served.call, edited).pipe(Effect.orElseSucceed(() => false)),
            '30 seconds',
            served.failure('the good half to be served'),
          )
          yield* eventually(
            Effect.map(reported, entries => entries.length > 0),
            '30 seconds',
            served.failure('the broken half to be reported'),
          )
          assert.deepStrictEqual(
            (yield* reported).map(entry => entry.source),
            ['hot:@notrecode/workflows'],
            'one entry, for the broken package only',
          )
          yield* workflows.write(workflows.original)
          yield* eventually(
            Effect.map(reported, entries => entries.length === 0),
            '30 seconds',
            served.failure('the fixed package to answer its entry'),
          )
        }).pipe(Effect.scoped),
      300_000,
    )

    // Finding B4 (plans/work/true-hmr.md): a package that carries its own built-in entry (`./builtin`, loaded outside
    // `loadPlugin`) was neither watched nor reloaded by --hot.
    it.effect(
      'a built-in that carries its own entry (diagrams) reloads under --hot like the others',
      () =>
        Effect.gen(function* () {
          const metadata = yield* checkoutFile(diagramsMetadata)
          const served = yield* servedHome({ args: ['--hot'] })
          assert.isTrue(yield* contributionsSay(served.call, 'Mermaid diagram'), 'the diagrams block as booted')
          const edited = 'Mermaid diagram, edited live'
          yield* metadata.write(metadata.original.replace("title: 'Mermaid diagram'", `title: '${edited}'`))
          yield* eventually(
            contributionsSay(served.call, edited).pipe(Effect.orElseSucceed(() => false)),
            '30 seconds',
            served.failure('the edited diagrams entry to be served'),
          )
        }).pipe(Effect.scoped),
      300_000,
    )

    it.effect(
      'a web view edited under --hot swaps into the open page: no reload, the draft, the window and the socket kept, no server reload',
      () =>
        Effect.gen(function* () {
          const view = yield* checkoutFile(threadListView)
          const served = yield* servedHome({ args: ['--hot'], ownWebBuild: true })
          // The server's own build first: the page boots on what the watcher serves, so only the edit can differ.
          yield* eventually(
            Effect.map(served.serve.stderr, text => text.includes('web build ready')),
            '240 seconds',
            served.failure('the first web build of --hot'),
          )
          const browser = yield* Effect.acquireRelease(
            Effect.promise(() => chromium.launch()),
            instance => Effect.promise(() => instance.close()),
          )
          const page = yield* Effect.promise(() => browser.newPage({ viewport: { width: 1280, height: 800 } }))
          const sockets: Array<{ readonly url: string; closed: boolean }> = []
          page.on('websocket', socket => {
            const entry = { url: socket.url(), closed: false }
            sockets.push(entry)
            socket.on('close', () => (entry.closed = true))
          })
          yield* Effect.promise(() => page.goto(served.serve.url))
          yield* seen(composer(page), 'the composer')
          yield* seen(page.getByText('All threads').first(), 'the thread list')
          const draft = 'a draft typed before the view edit'
          yield* Effect.promise(() => composer(page).fill(draft))
          yield* Effect.promise(() => page.evaluate(() => void (globalThis.window.__hotMarker = 1)))
          let loads = 0
          page.on('load', () => (loads += 1))
          const openBeforeEdit = sockets.filter(socket => !socket.closed)
          const builds = (yield* served.serve.stderr).split('web build ready').length

          yield* view.write(view.original.replaceAll("'All threads'", "'Every thread'"))
          yield* seen(page.getByText('Every thread').first(), 'the thread list from the rebuilt view')

          assert.strictEqual(loads, 0, 'the page did not reload')
          assert.strictEqual(yield* Effect.promise(() => page.evaluate(() => globalThis.window.__hotMarker)), 1, 'the window kept its state')
          assert.include(yield* Effect.promise(() => composer(page).innerText()), draft, 'the draft is kept')
          assert.strictEqual(yield* Effect.promise(() => page.locator('#connection-notice[data-status="update"]').count()), 0, 'no Reload to update prompt')
          assert.isTrue(
            openBeforeEdit.some(socket => !socket.closed),
            `the page kept a connection it held before the edit: ${JSON.stringify(sockets)}`,
          )
          const stderr = yield* served.serve.stderr
          assert.isAbove(stderr.split('web build ready').length, builds, 'the watcher rebuilt the web UI')
          assert.notInclude(stderr, 'hot: reloaded @notrecode/threads', 'a view the server never imports reloads no server code')
        }).pipe(Effect.scoped),
      // The --hot server's first full web build, one rebuild and one browser.
      420_000,
    )

    // Breaker finding P3 (plans/work/true-hmr.md): every web view swap left one more `<link rel=modulepreload>` in the
    // head (30 swaps: 204 → 235 links, +1 per swap): Vite's preload helper links each new chunk and nothing ever removes
    // an older build's hint. The old view's listeners are not leaked (the registry unmounts it); the chunk heap a swap keeps
    // is what a browser never unloads for an ES module: measured 0.55 MB per swap on this view (its own 61 KB chunk and
    // the 43 KB table chunk, imported afresh per build), so the stated bound is 0.6 MB per swap. A reload reclaims it.
    it.effect(
      'thirty web view swaps keep the preload links and listeners flat, and the chunk heap within its stated bound',
      () =>
        Effect.gen(function* () {
          const view = yield* checkoutFile(threadListView)
          const served = yield* servedHome({ args: ['--hot'], ownWebBuild: true })
          yield* eventually(
            Effect.map(served.serve.stderr, text => text.includes('web build ready')),
            '240 seconds',
            served.failure('the first web build of --hot'),
          )
          const browser = yield* Effect.acquireRelease(
            Effect.promise(() => chromium.launch()),
            instance => Effect.promise(() => instance.close()),
          )
          const page = yield* Effect.promise(() => browser.newPage({ viewport: { width: 1280, height: 800 } }))
          let loads = 0
          yield* Effect.promise(() => page.goto(served.serve.url))
          yield* seen(composer(page), 'the composer')
          yield* seen(page.getByText('All threads').first(), 'the thread list')
          page.on('load', () => (loads += 1))
          const session = yield* Effect.promise(() => page.context().newCDPSession(page))
          // `Runtime.getHeapUsage` is the JS heap, after a collection so one swap's garbage is not read as growth.
          const measure = Effect.promise(async () => {
            const objectId = async (expression: string) => {
              const evaluated = await session.send('Runtime.evaluate', { expression, returnByValue: false })
              if (evaluated.result.objectId === undefined) throw new Error(`no object for ${expression}`)
              return evaluated.result.objectId
            }
            const listeners = async (expression: string) =>
              (await session.send('DOMDebugger.getEventListeners', { objectId: await objectId(expression) })).listeners.length
            await session.send('HeapProfiler.collectGarbage')
            const heap = await session.send('Runtime.getHeapUsage')
            return {
              links: await page.evaluate(() => document.querySelectorAll('link[rel=modulepreload]').length),
              elements: await page.evaluate(() => document.querySelectorAll('*').length),
              listeners: (await listeners('window')) + (await listeners('document')),
              heapMb: heap.usedSize / 1_048_576,
            }
          })
          const swaps = 30
          let first = { links: 0, elements: 0, listeners: 0, heapMb: 0 }
          // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- each swap waits for the rebuild before the next save
          for (let index = 1; index <= swaps; index++) {
            yield* view.write(view.original.replaceAll("'All threads'", `'All threads ${index}'`))
            yield* seen(page.getByText(`All threads ${index}`).first(), `the thread list of swap ${index}`)
            if (index === 1) first = yield* measure
          }
          const last = yield* measure
          assert.strictEqual(last.links, first.links, "the preload links stay flat: the old build's hints are released on the swap")
          assert.strictEqual(last.listeners, first.listeners, 'the listeners stay flat: the old view is unmounted with its handlers')
          assert.isAtMost(last.elements - first.elements, 5, 'the drawn elements stay flat apart from a lazy view')
          assert.isAtMost(
            last.heapMb - first.heapMb,
            (swaps - 1) * 0.6 + 2,
            `the chunk heap stays within 0.6 MB per swap + 2 MB (measured ${first.heapMb.toFixed(1)} → ${last.heapMb.toFixed(1)} MB)`,
          )
          assert.strictEqual(loads, 0, 'the page never reloaded')
          assert.strictEqual(yield* Effect.promise(() => page.locator('#connection-notice[data-status="update"]').count()), 0, 'no Reload to update prompt')
        }).pipe(Effect.scoped),
      // The --hot server's first full web build and thirty rebuilds, each waited on before the next save.
      900_000,
    )

    // Breaker findings P2 (round 1) and R3 (round 2), plans/work/true-hmr.md: a design token is core code (every view's
    // chunk imports its module), so an edit hands the server over through S5. The successor serves the new stylesheet, but
    // the shell hash moved too (the tokens chunk is shared), so the swap refused and the open page kept its old `<link>`:
    // the body stayed the old colour while the bar only said "Update ready / Reload to update". The stylesheet is not module
    // state: it now swaps in place even when the JS cannot, so the tokens and rules the person sees update without a
    // reload, and a bar after a reconnect says the server restarted rather than offering a plain update.
    it.effect(
      'a design token edit under --hot hands the server over and repaints the open page in place, saying that it restarted',
      () =>
        Effect.gen(function* () {
          const tokens = yield* checkoutFile(designTokens)
          const served = yield* servedHome({ args: ['--hot'], ownWebBuild: true })
          yield* eventually(
            Effect.map(served.serve.stderr, text => text.includes('web build ready')),
            '240 seconds',
            served.failure('the first web build of --hot'),
          )
          const browser = yield* Effect.acquireRelease(
            Effect.promise(() => chromium.launch()),
            instance => Effect.promise(() => instance.close()),
          )
          const page = yield* Effect.promise(() => browser.newPage({ viewport: { width: 1280, height: 800 } }))
          let loads = 0
          yield* Effect.promise(() => page.goto(served.serve.url))
          yield* seen(composer(page), 'the composer')
          yield* seen(page.getByText('All threads').first(), 'the thread list')
          page.on('load', () => (loads += 1))
          const background = () => Effect.promise(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
          const stylesheet = () => Effect.promise(() => page.evaluate(() => document.querySelector('link[rel="stylesheet"]')?.getAttribute('href') ?? null))
          assert.strictEqual(yield* background(), 'rgb(254, 252, 250)', 'the page starts on the palette this checkout ships')
          const before = yield* stylesheet()

          // The edit alone: design tokens are core code, so --hot hands the address to a server on the new code (S5).
          yield* tokens.write(tokens.original.replace("'$tone-0': '#fefcfa'", "'$tone-0': '#fff200'"))
          yield* eventually(
            Effect.map(served.recordedPid, pid => pid !== served.serve.pid),
            '120 seconds',
            served.failure('the token edit to hand the server over'),
          )
          // The successor rebuilds the web UI; its stylesheet reaches the page that is still open, on its own link.
          yield* eventually(
            Effect.map(background(), colour => colour === 'rgb(255, 242, 0)'),
            '240 seconds',
            served.failure('the new stylesheet to reach the open page'),
          )
          assert.strictEqual(loads, 0, 'the page did not reload to get the new colour')
          assert.notStrictEqual(yield* stylesheet(), before, "the page links the new build's stylesheet")

          // The new shell still needs a reload, and the bar says why: the server restarted on it.
          const notice = page.locator('#connection-notice[data-status="update"]')
          yield* eventually(
            Effect.promise(() => notice.count().then(count => count > 0)),
            '60 seconds',
            served.failure('the bar to offer the reload the new shell needs'),
          )
          assert.match(yield* Effect.promise(() => notice.innerText()), /restart/iu, 'the prompt says the server restarted')
          // The reload the bar offers brings the same colour from the build the successor serves.
          // The old page's composer stays visible until the reload commits: wait for the new page's load before reading it.
          yield* Effect.promise(() => Promise.all([page.waitForEvent('load'), page.locator('#connection-notice [data-connection-retry]').click()]))
          yield* seen(composer(page), 'the composer after the reload')
          assert.strictEqual(yield* background(), 'rgb(255, 242, 0)', 'the reloaded page runs the new build')
          assert.strictEqual(loads, 1, "the bar's reload was the only reload")
        }).pipe(Effect.scoped),
      // Two servers from source (the successor boots on the edit), its web build and one browser.
      600_000,
    )

    // Owner, 2026-12-08: "we really have to let go of old modules and free memory when we're done with them". Node never
    // unloads an ES module, so what a reload leaves stays. A `--hot` server whose JS heap holds past its bound for three
    // reloads in a row hands the address to a fresh one on the same code through the S5 takeover: the successor boots
    // clean and the open pages reconnect. The launcher keeps ~8 MB of heap per import in this test's server only.
    it.effect(
      'a --hot server whose heap grows past its memory bound hands the address to a fresh one on the same code',
      () =>
        Effect.gen(function* () {
          const launcher = yield* checkoutFile(launcherMetadata)
          const served = yield* servedHome({ args: ['--hot'], environment: { NOTRECODE_HOT_MEMORY_BOUND_MB: '16' } })
          const metadata = {
            ...launcher,
            original: `${launcher.original}${keptPerImport(served.nonce, 'Array.from({ length: 1_000_000 }, (_, index) => index + 0.5)')}`,
          }
          yield* eventually(
            Effect.map(served.serve.stderr, text => text.includes('hot: watching the sources')),
            '120 seconds',
            served.failure('the watchers to start'),
          )
          yield* saveUntil({ served, metadata, label: 'past the bound', until: 'handing it over to a fresh one on the same code', times: 1, saves: 12 })
          yield* eventually(
            Effect.map(served.recordedPid, pid => pid !== served.serve.pid),
            '120 seconds',
            served.failure('the successor to take the address'),
          )
          assert.isTrue(globalThis.process.kill(yield* served.recordedPid, 0), 'the successor is alive')
          assert.include(yield* served.serve.stderr, 'heap grew', 'the server said how far past its baseline its heap grew before handing over')
        }).pipe(Effect.scoped),
      // Two servers from source: the successor boots a whole kernel, no web build and no browser.
      240_000,
    )

    // Breaker caveat (plans/work/true-hmr.md, round 3 #3) and the real-server A/B (research/hmr-memory-2026-12-08.md
    // §4): RSS swings by hundreds of MB with no trend while the heap stays flat, so an RSS bound chained fresh boots for
    // nothing. The bound counts the heap; RSS is only a ceiling. Here the launcher keeps 48 MB of Buffer (outside the JS
    // heap) per import: RSS climbs past a 40 MB bound, the heap does not.
    it.effect(
      'a --hot server whose RSS grows while its heap does not keeps serving under a 40 MB bound',
      () =>
        Effect.gen(function* () {
          const launcher = yield* checkoutFile(launcherMetadata)
          const served = yield* servedHome({ args: ['--hot'], environment: { NOTRECODE_HOT_MEMORY_BOUND_MB: '40' } })
          const metadata = { ...launcher, original: `${launcher.original}${keptPerImport(served.nonce, 'globalThis.Buffer.alloc(48 * 1_048_576, 1)')}` }
          yield* eventually(
            Effect.map(served.serve.stderr, text => text.includes('hot: watching the sources')),
            '120 seconds',
            served.failure('the watchers to start'),
          )
          // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- each save waits on its reload
          for (const save of [1, 2, 3, 4]) yield* saveLauncher({ served, metadata, text: `Choose a view, outside the heap ${save}.` })
          const stderr = yield* served.serve.stderr
          assert.notInclude(stderr, 'handing it over to a fresh one', `four saves kept the heap under the bound:\n${stderr.slice(-3_000)}`)
          assert.strictEqual(yield* served.recordedPid, served.serve.pid, 'the server the test started still serves')
        }).pipe(Effect.scoped),
      // One server from source, four reloads.
      180_000,
    )

    // Breaker finding B6 (plans/work/true-hmr.md): a memory handover whose successor died left the bound spent: the server
    // served on and grew without it, since only a core save's mark was cleared when it served again.
    it.effect(
      'a --hot server whose memory-bound successor died hands over again once it grows past the bound',
      () =>
        Effect.gen(function* () {
          const metadata = yield* checkoutFile(launcherMetadata)
          // A 1 MB RSS ceiling: every reload is past it.
          const served = yield* servedHome({ args: ['--hot'], environment: { NOTRECODE_HOT_RSS_CEILING_MB: '1' } })
          yield* eventually(
            Effect.map(served.serve.stderr, text => text.includes('hot: watching the sources')),
            '120 seconds',
            served.failure('the watchers to start'),
          )
          const handing = 'handing it over to a fresh one on the same code'
          yield* saveUntil({ served, metadata, label: 'first bound', until: handing, times: 1, saves: 10 })
          const dead = yield* successorOf(served)
          yield* Effect.sync(() => isAlive(dead) && globalThis.process.kill(dead, 'SIGKILL'))
          yield* eventually(
            Effect.map(served.serve.stderr, text => text.includes('the next server did not take over')),
            '60 seconds',
            served.failure('the server to serve on after its successor died'),
          )
          assert.strictEqual(yield* served.recordedPid, served.serve.pid, 'the server the test started still serves')
          yield* saveUntil({ served, metadata, label: 'second bound', until: handing, times: 2, saves: 10 })
          yield* eventually(
            Effect.map(served.recordedPid, pid => pid !== served.serve.pid && pid !== dead).pipe(Effect.orElseSucceed(() => false)),
            '120 seconds',
            served.failure('a fresh server after the second handover'),
          )
        }).pipe(Effect.scoped),
      // Three servers from source; one is killed as it boots.
      300_000,
    )

    // Breaker finding B5 (plans/work/true-hmr.md): a built-in saved while a core edit's successor boots, after it imported
    // that built-in and before its watchers were live, was never served: the successor replayed core saves only.
    it.effect(
      'a built-in saved while the successor still boots is served by that successor',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const metadata = yield* checkoutFile(launcherMetadata)
          const watcherModule = yield* checkoutFile(hotPluginsModule)
          const served = yield* servedHome({ args: ['--hot'], ownWebBuild: true })
          yield* eventually(
            Effect.map(served.serve.stderr, text => text.includes('hot: watching the sources')),
            '120 seconds',
            served.failure('the watchers to start'),
          )
          // A core save: the successor imports the watcher module last, after every built-in, and this one waits there on a
          // gate, so the save below lands after it imported the launcher and before it watches anything.
          const reached = path.join(path.dirname(served.files.gate), 'successor-reached')
          const gate = path.join(path.dirname(served.files.gate), 'successor-gate')
          yield* watcherModule.write(
            [
              watcherModule.original,
              `if (globalThis.process.env['NOTRECODE_TEST_HOT_NONCE'] === ${JSON.stringify(served.nonce)} && globalThis.process.env['NOTRECODE_HOT_SINCE'] !== undefined) {`,
              "  const probeFs = globalThis.process.getBuiltinModule('node:fs')",
              `  probeFs.writeFileSync(${JSON.stringify(reached)}, '')`,
              `  while (!probeFs.existsSync(${JSON.stringify(gate)})) await new Promise(resolve => setTimeout(resolve, 50))`,
              '}',
              '',
            ].join('\n'),
          )
          yield* eventually(
            fs.exists(reached).pipe(Effect.orElseSucceed(() => false)),
            '120 seconds',
            served.failure('the successor to reach the watcher module'),
          )
          const edited = `Choose a view, saved while the successor boots ${served.nonce}.`
          yield* metadata.write(metadata.original.replace(launcherDescription, edited))
          yield* fs.writeFileString(gate, '')
          yield* eventually(
            Effect.map(served.recordedPid, pid => pid !== served.serve.pid).pipe(Effect.orElseSucceed(() => false)),
            '120 seconds',
            served.failure('the successor to take the address'),
          )
          yield* eventually(
            contributionsSay(served.call, edited).pipe(Effect.orElseSucceed(() => false)),
            '60 seconds',
            Effect.map(
              fs.readFileString(path.join(served.home, 'logs', 'serve.log')).pipe(Effect.orElseSucceed(() => '')),
              text => `the successor to serve the save made while it booted; serve.log:\n${text.slice(-3_000)}`,
            ),
          )
        }).pipe(Effect.scoped),
      // Two servers from source, one after the other.
      300_000,
    )

    // Page-side finding P4 (plans/work/true-hmr.md): a web syntax error logged only "web build failed", with no file or
    // line, and nothing reached the person outside the server's terminal.
    it.effect(
      'a web view saved with a syntax error is reported with its file and line in health.list; the fix answers it',
      () =>
        Effect.gen(function* () {
          const view = yield* checkoutFile(threadListView)
          const served = yield* servedHome({ args: ['--hot'], ownWebBuild: true })
          yield* eventually(
            Effect.map(served.serve.stderr, text => text.includes('web build ready')),
            '240 seconds',
            served.failure('the first web build of --hot'),
          )
          const reported = Effect.map(served.call('health.list', { source: 'hot:web build' }), body => Schema.decodeUnknownSync(HealthEntries)(body).entries)
          yield* view.write(`${view.original}\nconst = ;\n`)
          yield* eventually(
            Effect.map(reported, entries => entries.length > 0),
            '120 seconds',
            served.failure('the failed web build to be reported'),
          )
          const [entry] = yield* reported
          assert.match(entry?.problem ?? '', /thread-list\.ts:\d+:\d+/u, 'the entry names the file and line')
          yield* view.write(view.original)
          yield* eventually(
            Effect.map(reported, entries => entries.length === 0),
            '120 seconds',
            served.failure('the next good build to answer the entry'),
          )
        }).pipe(Effect.scoped),
      // The --hot server's first full web build and two rebuilds.
      420_000,
    )

    // Page-side finding P1 (plans/work/true-hmr.md): a swapped view started from init, so an open menu closed and two
    // Agents panels both went back to the list.
    it.effect(
      'a view swapped under --hot keeps each panel’s state: an open menu stays open, two Agents panels keep their own, a changed Model starts over and says so',
      () =>
        Effect.gen(function* () {
          const view = yield* checkoutFile(agentsView)
          const served = yield* servedHome({ args: ['--hot'], ownWebBuild: true })
          yield* eventually(
            Effect.map(served.serve.stderr, text => text.includes('web build ready')),
            '240 seconds',
            served.failure('the first web build of --hot'),
          )
          const browser = yield* Effect.acquireRelease(
            Effect.promise(() => chromium.launch()),
            instance => Effect.promise(() => instance.close()),
          )
          const page = yield* Effect.promise(() => browser.newPage({ viewport: { width: 1280, height: 800 } }))
          yield* Effect.promise(() => page.goto(served.serve.url))
          yield* seen(composer(page), 'the composer')

          // Two Agents panels: the first shows an agent, the copy its list with a row's menu open.
          yield* palette(page, { query: 'Open Agents', row: '[role="option"][data-value="action:panel.open:agents"]' })
          yield* seen(page.locator('#agents-panel [data-agent-row]').first(), 'the Agents panel')
          const [first = ''] = yield* agentsPanels(page)
          yield* Effect.promise(() => page.locator(`[data-wb-body="${first}"] [data-agent-row] button`).first().click({ timeout: 60_000 }))
          yield* seen(page.locator(`[data-wb-body="${first}"] #agents-panel[data-agents-view="detail"]`), 'the first panel showing an agent')
          yield* palette(page, { query: 'Open another in a tab', row: '[role="option"]:has-text("Open another in a tab")' })
          yield* eventually(
            Effect.map(agentsPanels(page), panels => panels.some(panel => panel !== first)),
            '30 seconds',
            Effect.succeed('a second Agents panel'),
          )
          const second = (yield* agentsPanels(page)).find(panel => panel !== first) ?? ''
          yield* Effect.promise(() => page.locator(`[data-wb-body="${second}"] [data-agent-menu]`).first().click({ timeout: 60_000 }))
          // Every row holds its menu; only the open one shows its entries.
          const menuItem = page.locator('[data-agent-menu-action="duplicate"]:visible')
          yield* seen(menuItem, 'the row menu open in the second panel')
          let loads = 0
          page.on('load', () => (loads += 1))

          // A cosmetic edit: the same Model, so every panel keeps its own.
          yield* view.write(view.original.replace("children('Agents'),", "children('Agents, swapped'),"))
          yield* seen(page.locator(`[data-wb-body="${second}"] #agents-panel`).getByText('Agents, swapped'), 'the second panel from the rebuilt view')
          assert.isTrue(yield* Effect.promise(() => menuItem.isVisible()), 'the open menu stayed open across the swap')
          assert.strictEqual(
            yield* Effect.promise(() => page.locator(`[data-wb-body="${second}"] #agents-panel`).getAttribute('data-agents-view')),
            'list',
            'the second panel still shows its list',
          )
          yield* Effect.promise(() => page.keyboard.press('Escape'))
          yield* Effect.promise(() => page.locator(`#wb-tab-${first}`).click())
          yield* seen(page.locator(`[data-wb-body="${first}"] #agents-panel`).getByText('Agents, swapped'), 'the first panel from the rebuilt view')
          yield* seen(page.locator(`[data-wb-body="${first}"] #agents-panel[data-agents-view="detail"]`), 'the first panel still showing its agent')
          assert.strictEqual(yield* Effect.promise(() => page.locator('[data-wb-restarted]').count()), 0, 'nothing started over')

          // A field added to the Model: the state the page holds no longer decodes, so the view starts over and says so.
          yield* view.write(
            view.original
              .replace("children('Agents'),", "children('Agents, reshaped'),")
              .replace('  error: Schema.String,\n})\ntype AgentsModel', '  error: Schema.String,\n  shapeProbe: Schema.String,\n})\ntype AgentsModel')
              .replace("      error: '',\n    }).run(LoadDirectory", "      error: '',\n      shapeProbe: '',\n    }).run(LoadDirectory"),
          )
          yield* seen(page.locator(`[data-wb-body="${first}"] #agents-panel`).getByText('Agents, reshaped'), 'the first panel from the reshaped view')
          yield* seen(page.locator(`[data-wb-body="${first}"] #agents-panel[data-agents-view="list"]`), 'the first panel back on its list')
          const notice = page.locator(`[data-wb-body="${first}"] [data-wb-restarted]`)
          yield* seen(notice, 'the notice that the view started over')
          assert.include(yield* Effect.promise(() => notice.innerText()), 'Agents was updated and started over')
          assert.strictEqual(loads, 0, 'the page did not reload')
        }).pipe(Effect.scoped),
      // The --hot server's first full web build, two rebuilds and one browser.
      420_000,
    )

    it.effect(
      'a kernel edit under --hot hands the address to a server on the new code: the page reconnects without a reload, the streaming turn finishes',
      () =>
        Effect.gen(function* () {
          const kernel = yield* checkoutFile(kernelEntry)
          const served = yield* servedHome({ args: ['--hot'], ownWebBuild: true })
          yield* liveThroughAnEdit({
            served,
            takeover: true,
            edit: kernel.write(`${kernel.original}// a core edit under --hot\n`),
            answered: Effect.map(served.recordedPid, pid => pid !== served.serve.pid),
          })
          assert.include(yield* served.serve.stderr, 'is core code; handing this server over', 'the server said why it handed over')
        }).pipe(Effect.scoped),
      // Two servers from source (the successor boots on the edit), one browser and one scripted turn.
      300_000,
    )

    it.effect(
      'a kernel save made while the successor still boots is not lost: that successor hands over once more, to a server on the latest code (R4)',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const kernel = yield* checkoutFile(kernelEntry)
          const served = yield* servedHome({ args: ['--hot'], ownWebBuild: true })
          const log = path.join(served.home, 'logs', 'serve.log')
          yield* kernel.write(`${kernel.original}// the first core edit under --hot\n`)
          const successor = yield* successorOf(served)
          // The old server handed over already and the successor is still booting: neither watches this save.
          yield* kernel.write(`${kernel.original}// the second core edit, while the successor boots\n`)
          const logText = fs.readFileString(log).pipe(Effect.orElseSucceed(() => ''))
          yield* eventually(
            Effect.map(served.recordedPid, pid => pid !== served.serve.pid && pid !== successor).pipe(Effect.orElseSucceed(() => false)),
            '180 seconds',
            Effect.map(logText, text => `a third server after the save the successor booted through; serve.log:\n${text.slice(-3_000)}`),
          )
          assert.include(yield* logText, 'is core code; handing this server over', 'the successor said why it handed over')
        }).pipe(Effect.scoped),
      // Three servers from source, one after the other.
      300_000,
    )

    it.effect(
      'a core file deleted while the successor still boots counts as a change: that successor hands over once more',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const served = yield* servedHome({ args: ['--hot'], ownWebBuild: true })
          const probe = path.join(path.dirname(kernelEntry), `hot-probe-${served.nonce}.ts`)
          yield* Effect.addFinalizer(() => fs.remove(probe, { force: true }).pipe(Effect.ignore))
          // A new core file is a core save: the first takeover.
          yield* fs.writeFileString(probe, 'export {}\n')
          const successor = yield* successorOf(served)
          // Removed while the successor boots: no file is newer, one is gone.
          yield* fs.remove(probe)
          yield* eventually(
            Effect.map(served.recordedPid, pid => pid !== served.serve.pid && pid !== successor).pipe(Effect.orElseSucceed(() => false)),
            '180 seconds',
            Effect.map(
              fs.readFileString(path.join(served.home, 'logs', 'serve.log')).pipe(Effect.orElseSucceed(() => '')),
              text => `a third server after the deletion; serve.log:\n${text.slice(-3_000)}`,
            ),
          )
        }).pipe(Effect.scoped),
      // Three servers from source, one after the other.
      300_000,
    )

    it.effect(
      'a server whose successor died keeps watching core saves: the save that fixes the crash hands it over',
      () =>
        Effect.gen(function* () {
          const kernel = yield* checkoutFile(kernelEntry)
          const served = yield* servedHome({ args: ['--hot'], ownWebBuild: true })
          // Breaks only the servers that carry this test's nonce: the successor dies as it boots.
          yield* kernel.write(
            `${kernel.original}if (globalThis.process?.env.NOTRECODE_TEST_HOT_NONCE === '${served.nonce}') throw new Error('a broken core edit (test)')\n`,
          )
          const dead = yield* successorOf(served)
          yield* eventually(
            Effect.sync(() => !isAlive(dead)),
            '120 seconds',
            served.failure('the broken successor to die'),
          )
          assert.strictEqual(yield* served.recordedPid, served.serve.pid, 'the server the test started still serves')
          yield* kernel.write(`${kernel.original}// the fix\n`)
          yield* eventually(
            Effect.map(served.recordedPid, pid => pid !== served.serve.pid && pid !== dead).pipe(Effect.orElseSucceed(() => false)),
            '180 seconds',
            served.failure('a server on the fixed code'),
          )
        }).pipe(Effect.scoped),
      // Three servers from source; one dies at boot.
      300_000,
    )
  })
})
