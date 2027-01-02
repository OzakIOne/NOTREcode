import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { chromium } from '@playwright/test'
import { Effect, FileSystem, Option, Path, Ref, Schedule, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { bundleWorker } from '../../../deploy/src/build-worker.ts'
import { intlApis, languages, report, Report, type IntlApi } from './fixtures/messages/report.ts'

/**
 * plans/work/i18n.md T0: one catalogue fixture renders the same output on Node, Bun, workerd and a browser, and the four
 * `Intl` constructors `TextKit` will read exist on all four. The formatter is worth nothing if the page, the plugin loaded
 * after start and the server disagree about a plural or a number, so the fixture renders here, in a Bun child, in workerd
 * and in a page, and every runtime's answer is compared with Node's.
 *
 * The harnesses are the ones this repository already runs: Bun as a child printing one JSON line and workerd through
 * `wrangler dev` after `bundleWorker` (`packages/transport/test/runtimes.system.test.ts`), and a page whose modules the
 * test answers itself (`packages/web-plugin/test/failed-import-retry.system.test.ts`). The little output-reading below is
 * that harness copied, not a second runner: process spawning, bundling and browsing each stay one implementation.
 */

/** The four runtimes, named as a failure message names them. */
type Runtime = 'node' | 'bun' | 'workerd' | 'browser'

/** What a runtime answers: the fixture, and its own version, so a difference names the engine it happened in. */
const Answer = Schema.Struct({ version: Schema.String, report: Report })
const AnswerJson = Schema.fromJsonString(Answer)

/** One runtime's decoded answer, with the runtime's name added here (no runtime can report its own label). */
interface Found {
  readonly runtime: Runtime
  readonly version: string
  readonly report: Report
}

/**
 * The `Intl` constructors a runtime is known to lack, with the reason it does. Empty means all four have all four.
 *
 * A gap listed here is stated in this file's test names, so a reader of a green run still learns of it, and `presence`
 * fails if a listed gap turns out present (the gap closed: delete the row) and if one is missing that no row names (an
 * unknown gap is a finding, never a silent pass). Nothing is skipped or weakened to keep the run green.
 */
const knownGaps: ReadonlyArray<{ readonly runtime: Runtime; readonly api: IntlApi; readonly why: string }> = []

const gapsSaid = knownGaps.length === 0 ? '' : ` (known gap: ${knownGaps.map(gap => `${gap.runtime} has no Intl.${gap.api}, ${gap.why}`).join('; ')})`

/** The four constructors exist, or a known gap says why not: what a `TextKit` date, duration or list may rely on. */
const presence = (found: Found) => {
  const missing = intlApis.filter(api => !found.report.intl[api])
  const unexpected = missing.filter(api => !knownGaps.some(gap => gap.runtime === found.runtime && gap.api === api))
  assert.deepStrictEqual(
    unexpected,
    [],
    `${found.runtime} ${found.version} has no ${unexpected.map(api => `Intl.${api}`).join(', ')}: name it as a known gap with its reason, or do not rely on it`,
  )
  const closed = knownGaps.filter(gap => gap.runtime === found.runtime && found.report.intl[gap.api])
  assert.deepStrictEqual(
    closed.map(gap => gap.api),
    [],
    `${found.runtime} ${found.version} has ${closed.map(gap => `Intl.${gap.api}`).join(', ')} now: the gap closed, delete its row`,
  )
}

/** The same output: every language of the fixture, compared with Node's own render, a language at a time so a difference names it. */
const sameOutput = (found: Found) => {
  const node = report()
  for (const language of languages)
    assert.deepStrictEqual(
      found.report.languages[language],
      node.languages[language],
      `${found.runtime} ${found.version} renders ${language} differently from Node ${process.version}`,
    )
}

/** What the whole proof rests on: Node is the reference, so the fixture must be what this file says it is. */
const reference = () => {
  const found: Found = { runtime: 'node', version: process.version, report: report() }
  presence(found)
  assert.isAtLeast(found.report.languages['en']?.length ?? 0, 16, 'every message is rendered with every parameter set')

  return found
}

/** One finished command: what it wrote and how it exited, both pipes read so a long answer cannot block it. */
const run = (command: string, args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const child = yield* spawner.spawn(ChildProcess.make(command, [...args], { stdin: 'ignore', extendEnv: true }))
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
        { concurrency: 'unbounded' },
      )

      return { stdout, stderr, exitCode: Number(exitCode) }
    }),
  )

/** The one JSON line a runtime printed, out of whatever else it wrote: its answer, or the output that says why not. */
const answered = (wrote: { readonly stdout: string; readonly stderr: string; readonly exitCode: number }, name: string) => {
  const line = wrote.stdout
    .split('\n')
    .filter(candidate => candidate.startsWith('{'))
    .at(-1)
  assert.isDefined(line, `${name} printed no report (exit ${wrote.exitCode}): ${wrote.stderr}`)

  return Schema.decodeUnknownEffect(AnswerJson)(line ?? '')
}

/** A child whose output is kept, so a startup failure can be quoted, and whose end closes with the test's scope. */
const start = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

  return (command: ChildProcess.Command) =>
    Effect.gen(function* () {
      const child = yield* spawner.spawn(command)
      const output = yield* Ref.make<ReadonlyArray<string>>([])
      const drain = (stream: Stream.Stream<Uint8Array, unknown>) =>
        Stream.decodeText(stream).pipe(
          Stream.runForEach(chunk => Ref.update(output, kept => [...kept, chunk].slice(-80))),
          Effect.ignore,
        )
      // Both pipes are read, not ignored: a runtime whose log blocks mid-startup never becomes ready.
      yield* Effect.forkScoped(drain(child.stdout))
      yield* Effect.forkScoped(drain(child.stderr))

      return { child, text: () => Effect.map(Ref.get(output), kept => kept.join('')) }
    })
})

/** The address the runtime reported: the signal that it is up. Its own output is polled, so the spacing decides how often the text is read, never when the assertions run. */
const reported = (runtime: { readonly text: () => Effect.Effect<string> }, pattern: RegExp, name: string) =>
  Effect.gen(function* () {
    const read = runtime.text().pipe(Effect.map(text => pattern.exec(text)?.[1]))
    const found = yield* read.pipe(
      Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: (url): url is string => url !== undefined }),
      Effect.timeoutOption('60 seconds'),
    )
    const url = Option.getOrUndefined(found)
    if (url === undefined) return yield* Effect.flatMap(runtime.text(), text => Effect.fail(new Error(`${name} never reported an address:\n${text}`)))

    return url
  })

/** The fixture bundled once for workerd and for a page, and the file a runtime runs: the same entry, one build. */
const bundleEdge = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-messages-' })
  const entry = path.join(yield* path.fromFileUrl(new URL('./fixtures/messages/edge.ts', import.meta.url)))
  const file = path.join(directory, 'edge.js')
  const bundle = yield* bundleWorker({ entry, file, minify: true })
  // An external import would be a second request a page cannot serve itself, and workerd would refuse it too.
  assert.deepStrictEqual(bundle.imports, [], 'the edge bundle imports nothing outside itself')

  return { directory, file, source: yield* fs.readFileString(file) }
})

/** workerd serves the bundle through `wrangler dev`, the harness `deploy/test` runs in local mode. */
const bootWorkerd = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawn = yield* start
  const bundle = yield* bundleEdge
  const config = path.join(bundle.directory, 'wrangler.json')
  yield* fs.writeFileString(config, JSON.stringify({ name: 'notrecode-messages', main: 'edge.js', compatibility_date: '2026-11-01', no_bundle: true }))
  // The CLI shim `deploy`'s own tests run the harness through; wrangler is that workspace's dependency, not this one's.
  const wrangler = path.join(yield* path.fromFileUrl(new URL('../../../deploy/node_modules/.bin/wrangler', import.meta.url)))
  const worker = yield* spawn(
    // The shim is a program with its own interpreter line, so it is the command, not an argument to one.
    ChildProcess.make(wrangler, ['dev', '--config', config, '--port', '0', '--ip', '127.0.0.1', '--show-interactive-dev-session=false'], {
      cwd: bundle.directory,
      stdin: 'ignore',
      // wrangler stops its own workerd process on SIGTERM; a harder kill would orphan the runtime.
      killSignal: 'SIGTERM',
      extendEnv: true,
    }),
  )

  return yield* reported(worker, /Ready on (http:\/\/[0-9.:]+)/u, 'workerd')
})

/** The platform services every runtime here needs: a real child process, a real file system and its temporary folders. */
const platform = NodeServices.layer

describe(`the message formatter on Node, Bun, workerd and a browser${gapsSaid}`, () => {
  it.live('Node renders the fixture and has the four Intl constructors', () => Effect.sync(reference))

  it.live(
    'Bun runs the fixture as its own process and prints the same report',
    context =>
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const bun = yield* spawner.string(ChildProcess.make('bun', ['--version'])).pipe(
          Effect.map(text => text.trim()),
          Effect.option,
        )
        if (Option.isNone(bun)) return context.skip('environment: bun is not on PATH (install the Bun that CI pins)')
        const path = yield* Path.Path
        const entry = path.join(yield* path.fromFileUrl(new URL('./fixtures/messages/bun.ts', import.meta.url)))
        const ran = yield* run('bun', ['run', entry])
        assert.strictEqual(ran.exitCode, 0, `bun ${bun.value} could not run ${entry}: ${ran.stderr}`)
        const found: Found = { runtime: 'bun', ...(yield* answered(ran, `bun ${bun.value}`)) }
        presence(found)
        sameOutput(found)
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // Justified: starts Bun as a child process, which is most of a second on a loaded host, and loads no server.
    60_000,
  )

  it.live(
    'workerd serves the bundled fixture through the deploy harness and answers the same report',
    () =>
      Effect.gen(function* () {
        const origin = yield* bootWorkerd
        const served = yield* Effect.promise(async () => {
          const response = await fetch(`${origin}/`)
          return { status: response.status, body: await response.text() }
        })
        assert.strictEqual(served.status, 200, `workerd answered ${served.status}: ${served.body}`)
        const found: Found = { runtime: 'workerd', ...(yield* Schema.decodeUnknownEffect(AnswerJson)(served.body)) }
        presence(found)
        sameOutput(found)
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // Justified: one rolldown bundle plus a wrangler boot, about 12 s on a loaded Linux host for the same harness in
    // `packages/transport/test/runtimes.system.test.ts`.
    180_000,
  )

  it.live(
    'a page loads the same bundle and reports the same output',
    () =>
      Effect.gen(function* () {
        const bundle = yield* bundleEdge
        const origin = 'http://messages.test'
        const browser = yield* Effect.acquireRelease(
          Effect.promise(() => chromium.launch()),
          instance => Effect.promise(() => instance.close()),
        )
        const page = yield* Effect.acquireRelease(
          Effect.promise(() => browser.newPage()),
          opened => Effect.promise(() => opened.close()),
        )
        // The page and its one module are answered here: no server, no port and no build of the web app takes part.
        yield* Effect.promise(() =>
          page.route(`${origin}/**`, route => {
            const path = new URL(route.request().url()).pathname
            if (path === '/edge.js') return route.fulfill({ status: 200, contentType: 'text/javascript', body: bundle.source })

            return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>messages</title>' })
          }),
        )
        yield* Effect.promise(() => page.goto(`${origin}/`))
        // As text: the test runner rewrites an `import()` written here into its own. The page goes through the bundle's
        // own `fetch`, the handler workerd serves, so both edge runtimes run one code path.
        const printed = yield* Effect.promise(() =>
          page.evaluate(`import('/edge.js').then(async loaded => JSON.parse(await (await loaded.default.fetch()).text()))`),
        )
        const found: Found = { runtime: 'browser', ...(yield* Schema.decodeUnknownEffect(Answer)(printed)) }
        presence(found)
        sameOutput(found)
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // Justified: one rolldown bundle and a Chromium launch, a few seconds on a loaded host.
    60_000,
  )
})
