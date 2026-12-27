import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { chromium } from '@playwright/test'
import { bundleWorker } from '@notrecode/deploy/build-worker'
import { Cause, Clock, Config, Console, Effect, Exit, FileSystem, Path, Schema } from 'effect'
import { unstable_startWorker } from 'wrangler'

type DevWorker = Awaited<ReturnType<typeof unstable_startWorker>>
const token = 'local-test-token'

const source = (relative: string) => Effect.flatMap(Path.Path, path => path.fromFileUrl(new URL(relative, import.meta.url)))
const bundled = Effect.fn('plugin bundle')(function* (directory: string, entry: string) {
  const fs = yield* FileSystem.FileSystem
  const file = `${directory}/${entry.replaceAll(/[^a-z0-9]+/g, '-')}.js`
  const { imports } = yield* bundleWorker({ entry: yield* source(entry), file, minify: true })
  assert.deepStrictEqual(imports, [], `${entry} needs no module from outside its bundle`)

  return yield* fs.readFileString(file)
})

/** Starts one Worker with one Durable Object class and the Dynamic Worker loader in local workerd. */
const workerd = Effect.fn('local workerd')(function* (options: {
  readonly directory: string
  readonly code: string
  readonly className: string
  readonly binding: string
}) {
  const fs = yield* FileSystem.FileSystem
  const home = `${options.directory}/${options.className}`
  yield* fs.makeDirectory(home, { recursive: true })
  yield* fs.writeFileString(`${home}/worker.js`, options.code)
  yield* fs.writeFileString(
    `${home}/wrangler.json`,
    JSON.stringify({
      name: options.className.toLowerCase(),
      main: 'worker.js',
      no_bundle: true,
      compatibility_date: '2026-11-01',
      vars: { HOST_TOKEN: token },
      worker_loaders: [{ binding: 'LOADER' }],
      durable_objects: { bindings: [{ name: options.binding, class_name: options.className }] },
      migrations: [{ tag: 'v1', new_sqlite_classes: [options.className] }],
    }),
  )
  const start = Effect.promise(async () => {
    const worker = await unstable_startWorker({
      config: `${home}/wrangler.json`,
      dev: { server: { port: 0 }, inspector: false, persist: `${home}/state`, logLevel: 'warn', watch: false, enableContainers: false, generateTypes: false },
    })
    await worker.ready
    return worker
  })

  return Effect.acquireRelease(start, worker => Effect.promise(() => worker.dispose()))
})

const send = (worker: DevWorker, path: string, options: { readonly body?: string; readonly method?: string; readonly authorization?: string } = {}) =>
  Effect.gen(function* () {
    const from = yield* Clock.currentTimeNanos
    const answer = yield* Effect.promise(async () => {
      const response = await worker.fetch(`http://host.local${path}`, {
        method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
        headers: { 'content-type': 'application/json', authorization: options.authorization ?? `Bearer ${token}` },
        ...(options.body === undefined ? {} : { body: options.body }),
      })
      const text = await response.text()
      return { status: response.status, version: response.headers.get('x-plugin-version'), text }
    })

    return { ...answer, millis: Number((yield* Clock.currentTimeNanos) - from) / 1e6 }
  })
const invoke = (worker: DevWorker, plugin: string, operation: string, input: Schema.JsonObject) =>
  send(worker, `/${plugin}/run/invoke/${operation}`, { body: JSON.stringify(input) })
const ok = <A extends { readonly status: number; readonly text: string }>(answer: A) => {
  assert.strictEqual(answer.status, 200, answer.text)
  return answer
}

const read = <A>(schema: Schema.Decoder<A>, text: string) => Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text)
const Published = Schema.Struct({ version: Schema.Number, checkMillis: Schema.Number, swapMillis: Schema.Number })
const Previewed = Schema.Struct({ preview: Schema.Number, startMillis: Schema.Number })
const Titles = Schema.Struct({ issues: Schema.Array(Schema.Struct({ title: Schema.String })) })
const Seen = Schema.Struct({ network: Schema.String, tables: Schema.Array(Schema.String), env: Schema.Array(Schema.String), authorization: Schema.String })

const round = (value: number) => Math.round(value * 10) / 10
const spread = (values: ReadonlyArray<number>) => {
  const sorted = values.toSorted((a, b) => a - b)
  const at = (share: number) => round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0)
  return { n: sorted.length, p50: at(0.5), p95: at(0.95), max: at(1) }
}
/** One line per measurement, read back from the run's log. No number is asserted: this proves behaviour, not speed. */
const report = (what: string, values: Schema.JsonObject) => Console.log(`measured ${what} ${JSON.stringify(values)}`)

/** Calls `ask` from `lanes` callers without a pause for as long as `during` runs. */
const whileCalling = <A, B>(lanes: number, ask: (n: number) => Effect.Effect<A>, during: Effect.Effect<B>) =>
  Effect.gen(function* () {
    let ended = false
    let next = 0
    const answers: Array<A> = []
    const lane = Effect.gen(function* () {
      while (!ended) answers.push(yield* ask(next++))
    })
    const [result] = yield* Effect.all(
      [
        Effect.ensuring(
          during,
          Effect.sync(() => (ended = true)),
        ),
        Effect.all(
          Array.from({ length: lanes }, () => lane),
          { concurrency: 'unbounded' },
        ),
      ],
      { concurrency: 'unbounded' },
    )

    return { result, answers }
  })

const broken = `export class PluginObject { fetch() { throw new Error('this version is broken') } }`
/** Healthy on the copy, broken on the live data: the module's own counter tells the two starts apart. */
const brokenLater = `let starts = 0
export class PluginObject { fetch() { if (starts++ > 0) throw new Error('broken on the live data'); return new Response('ok') } }`
const filler = (megabytes: number) => `export class PluginObject {
  constructor(state) { this.sql = state.storage.sql }
  fetch(request) {
    if (!request.url.endsWith('/fill')) return new Response('ok')
    this.sql.exec('CREATE TABLE filling (part BLOB)')
    for (let n = 0; n < ${megabytes}; n++) this.sql.exec('INSERT INTO filling VALUES (randomblob(1000000))')
    return new Response('ok')
  }
}`
/** What code in a plugin's place can reach: the network, the host's bindings and the host's tables. */
const nosy = `export class PluginObject {
  constructor(state, env) { this.sql = state.storage.sql; this.env = env }
  async fetch(request) {
    if (new URL(request.url).pathname === '/health') return new Response('ok')
    const network = await fetch('https://example.com').then(() => 'reached', error => 'refused: ' + error.message)
    const tables = this.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table'").toArray().map(row => row.name)
    return Response.json({ network, tables, env: Object.keys(this.env), authorization: request.headers.get('authorization') })
  }
}`

/** One write and one read of each plugin that is tried without knowing the outcome. */
const others = {
  'agent-mail': [['agents.mail', { id: 'none' }]],
  annotations: [
    ['annotations.add', { threadId: 'thread-1', text: 'quoted' }],
    ['annotations.list', { threadId: 'thread-1' }],
  ],
  drafts: [
    ['drafts.create', { text: 'A draft' }],
    ['drafts.list', {}],
  ],
  notreui: [
    ['notreui.check', { source: 'root = Card("A", [])' }],
    ['notreui.saved.list', {}],
  ],
  spaces: [
    ['spaces.create', { title: 'A space', scope: { kind: 'team' } }],
    ['spaces.list', {}],
  ],
  whiteboard: [
    ['whiteboard.create', { title: 'A board' }],
    ['whiteboard.list', {}],
  ],
} satisfies Record<string, ReadonlyArray<readonly [string, Schema.JsonObject]>>

describe('plugins as Dynamic Workers in facets, in local workerd', () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect(
      'one facet runs one version of its code at a time',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-facets-' })
          const code = yield* bundled(directory, './fixtures/two-versions.ts')
          const worker = yield* yield* workerd({ directory, code, className: 'TwoVersions', binding: 'TWO' })
          assert.deepStrictEqual(JSON.parse(ok(yield* send(worker, '/')).text), {
            oldRuns: { code: 'old', calls: 1 },
            newAsked: { code: 'old', calls: 2 },
            newElsewhere: { code: 'new', calls: 1 },
            newAfterStop: { code: 'new', calls: 3 },
          })
        }),
      // Starts wrangler and workerd.
      60_000,
    )

    it.effect(
      'loads, updates, takes back and previews ordinary plugins without redeploying the host',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-plugin-host-' })
          const [host, promptsV1, promptsV2, issuesV1, issuesV2] = yield* Effect.all(
            [
              bundled(directory, '../src/supervisor.ts'),
              bundled(directory, '../src/bundles/prompts-v1.ts'),
              bundled(directory, '../src/bundles/prompts-v2.ts'),
              bundled(directory, '../src/bundles/issues-v1.ts'),
              bundled(directory, '../src/bundles/issues-v2.ts'),
            ],
            { concurrency: 'unbounded' },
          )
          yield* report('bundle bytes', { host: host.length, prompts: promptsV1.length, issues: issuesV1.length })
          const startHost = yield* workerd({ directory, code: host, className: 'PluginHost', binding: 'HOST' })

          yield* Effect.scoped(
            Effect.gen(function* () {
              const worker = yield* startHost
              const publish = (plugin: string, body: string) => send(worker, `/${plugin}/versions`, { body })
              const save = (n: string) => invoke(worker, 'prompts', 'prompts.save', { title: `Prompt ${n}`, text: `Text ${n}`, expectedRevision: null })
              const list = invoke(worker, 'prompts', 'prompts.list', { limit: 1 })

              assert.strictEqual((yield* send(worker, '/prompts/versions', { body: promptsV1, authorization: 'Bearer guess' })).status, 401)
              assert.strictEqual((yield* list).status, 404)

              // 1. The built-in plugin, unchanged.
              const installed = ok(yield* publish('prompts', promptsV1))
              assert.include(ok(yield* save('first')).text, '"kind":"applied"')
              assert.include(ok(yield* list).text, 'Prompt first')
              assert.strictEqual((yield* invoke(worker, 'prompts', 'threads.list', {})).status, 403)
              const reads: Array<number> = []
              for (let n = 0; n < 200; n++) reads.push(ok(yield* list).millis)
              const door: Array<number> = []
              for (let n = 0; n < 200; n++) door.push((yield* send(worker, '/prompts/versions')).millis)
              yield* report('install', { millis: round(installed.millis), ...(yield* read(Published, installed.text)) })
              yield* report('warm calls', { read: spread(reads), hostOnly: spread(door) })

              // 5. The small app: one page, one query, one mutation, its own database.
              ok(yield* publish('issues', issuesV1))
              assert.include(ok(yield* send(worker, '/issues/run/page', { authorization: '' })).text, '<h1>Issues</h1>')
              const add = (title: string) => invoke(worker, 'issues', 'issues.add', { title })
              ok(yield* add('From the live app'))
              const writes: Array<number> = []
              for (let n = 0; n < 100; n++) writes.push(ok(yield* add(`Row ${n}`)).millis)
              yield* report('warm writes', spread(writes))

              // The picture is written only when a run asks for it, so a normal run changes no file.
              const pictures = yield* Config.withDefault(Config.String('NOTRECODE_SCREENSHOTS'), '')
              const picture = yield* source('../artifacts/small-app.png')
              yield* Effect.acquireUseRelease(
                Effect.promise(() => chromium.launch()),
                browser =>
                  Effect.promise(async () => {
                    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
                    await page.goto(new URL(`/issues/run/page#${token}`, await worker.url).href)
                    await page.getByText('From the live app', { exact: true }).waitFor()
                    await page.getByLabel('Title').fill('Added in the browser')
                    await page.getByRole('button', { name: 'Add' }).click()
                    await page.getByText('Added in the browser', { exact: true }).waitFor()
                    await page.reload()
                    await page.getByText('Added in the browser', { exact: true }).waitFor()
                    if (pictures === '1') await page.screenshot({ path: picture })
                  }),
                browser => Effect.promise(() => browser.close()),
              )

              // 2. Updates while four callers write without a pause: nobody is refused and no answered write is missing.
              for (let update = 0; update < 5; update++) {
                const { result, answers } = yield* whileCalling(4, n => add(`Update ${update} write ${n}`), publish('issues', `${issuesV1}\n// ${update}`))
                ok(result)
                for (const answer of answers) ok(answer)
                const { issues } = yield* read(Titles, ok(yield* invoke(worker, 'issues', 'issues.list', {})).text)
                assert.deepStrictEqual(
                  issues
                    .map(issue => issue.title)
                    .filter(title => title.startsWith(`Update ${update} `))
                    .toSorted(),
                  answers.map((_, n) => `Update ${update} write ${n}`).toSorted(),
                )
                yield* report('update under writes', {
                  ...(yield* read(Published, result.text)),
                  callers: spread(answers.map(answer => answer.millis)),
                  servedBy: [...new Set(answers.map(answer => answer.version))],
                })
              }
              ok(yield* publish('prompts', promptsV2))
              const draft = yield* invoke(worker, 'prompts', 'prompts.save', { title: 'D', text: 'DRAFT x', expectedRevision: null })
              assert.notStrictEqual(draft.status, 200, 'the guard the update added is in force')
              assert.include(draft.text, 'drafts are not saved')

              // A version that does not start never replaces the one that serves.
              const before = ok(yield* send(worker, '/prompts/versions')).text
              const { result: refusal, answers } = yield* whileCalling(4, () => list, publish('prompts', broken))
              assert.strictEqual(refusal.status, 422)
              assert.include(refusal.text, 'this version is broken')
              for (const answer of answers) ok(answer)
              assert.strictEqual(ok(yield* send(worker, '/prompts/versions')).text, before)

              const late = yield* publish('prompts', brokenLater)
              assert.strictEqual(late.status, 422)
              assert.include(late.text, 'broken on the live data')
              assert.include(ok(yield* list).text, 'Prompt first', 'the version before it serves again')
              assert.strictEqual(ok(yield* send(worker, '/prompts/versions')).text, before)

              // 4. A preview works on a copy.
              const preview = yield* read(Previewed, ok(yield* send(worker, '/issues/previews', { body: issuesV2 })).text)
              const inPreview = `/issues/previews/${preview.preview}/invoke`
              ok(yield* send(worker, `${inPreview}/issues.add`, { body: JSON.stringify({ title: 'Only in the preview' }) }))
              const copy = ok(yield* send(worker, `${inPreview}/issues.list`, { body: '{}' })).text
              assert.include(copy, 'From the live app')
              assert.include(copy, 'Only in the preview')
              assert.notInclude(ok(yield* invoke(worker, 'issues', 'issues.list', {})).text, 'Only in the preview')
              ok(yield* send(worker, `/issues/previews/${preview.preview}`, { method: 'DELETE' }))
              assert.strictEqual((yield* send(worker, `${inPreview}/issues.list`, { body: '{}' })).status, 404)
              yield* report('preview', preview)

              // 3. Going back changes the code, never the data; a version that cannot read the data is refused.
              ok(yield* send(worker, '/prompts/revert/1', { method: 'POST' }))
              ok(yield* invoke(worker, 'prompts', 'prompts.save', { title: 'After', text: 'DRAFT kept', expectedRevision: null }))
              assert.include(ok(yield* invoke(worker, 'prompts', 'prompts.list', {})).text, 'Prompt first')
              ok(yield* publish('issues', issuesV2))
              const back = yield* send(worker, '/issues/revert/1', { method: 'POST' })
              assert.strictEqual(back.status, 422)
              assert.include(back.text, 'issues/002-subject')
              assert.include(ok(yield* invoke(worker, 'issues', 'issues.list', {})).text, 'From the live app')

              // The check runs on a copy of the data: what the copy costs as the database grows.
              for (const megabytes of [1, 50, 200]) {
                const plugin = `filler-${megabytes}`
                ok(yield* publish(plugin, filler(megabytes)))
                ok(yield* send(worker, `/${plugin}/run/fill`))
                const call = send(worker, `/${plugin}/run/read`)
                const quiet: Array<number> = []
                for (let n = 0; n < 50; n++) quiet.push(ok(yield* call).millis)
                const { result, answers } = yield* whileCalling(4, () => call, publish(plugin, `${filler(megabytes)}\n// 2`))
                for (const answer of answers) ok(answer)
                yield* report('update by database size', {
                  megabytes,
                  ...(yield* read(Published, ok(result).text)),
                  quiet: spread(quiet),
                  callers: spread(answers.map(answer => answer.millis)),
                })
              }

              // What plugin code can reach.
              ok(yield* publish('nosy', nosy))
              const seen = yield* read(Seen, ok(yield* send(worker, '/nosy/run/look')).text)
              assert.match(seen.network, /^refused/)
              assert.deepStrictEqual(seen.env, [])
              assert.deepStrictEqual(
                seen.tables.filter(name => /bundles|versions|issues|prompt/.test(name)),
                [],
              )
              assert.notInclude(seen.authorization, token)
              yield* report('reach', { ...seen, authorization: 'the host’s constant' })
            }),
          )

          // 6. A cold start: the process is new, so is every isolate; the data and the versions are still there.
          const cold: Array<number> = []
          for (let n = 0; n < 5; n++)
            yield* Effect.scoped(
              Effect.gen(function* () {
                const worker = yield* startHost
                assert.strictEqual((yield* send(worker, '/prompts/versions')).status, 200)
                const first = ok(yield* invoke(worker, 'prompts', 'prompts.list', { limit: 1 }))
                cold.push(first.millis)
              }),
            )
          yield* report('first call in a new process', spread(cold))
        }),
      // Starts wrangler and workerd six times and publishes ten versions.
      180_000,
    )

    it.effect(
      'tries six more plugins as they are: each is loaded, writes once and reads',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-other-plugins-' })
          const worker = yield* yield* workerd({
            directory,
            code: yield* bundled(directory, '../src/supervisor.ts'),
            className: 'PluginHost',
            binding: 'HOST',
          })
          for (const [plugin, calls] of Object.entries(others)) {
            const tried = yield* Effect.exit(bundled(directory, `../src/bundles/others/${plugin}.ts`))
            if (Exit.isFailure(tried)) {
              yield* report('other plugin', { plugin, bundle: String(Cause.squash(tried.cause)).slice(0, 600) })
              continue
            }
            const loaded = yield* send(worker, `/${plugin}/versions`, { body: tried.value })
            const answers: Array<string> = []
            for (const [operation, input] of calls) {
              const answer = yield* invoke(worker, plugin, operation, input)
              answers.push(`${operation} ${answer.status} ${answer.text.slice(0, 200)}`)
            }
            yield* report('other plugin', { plugin, bytes: tried.value.length, load: `${loaded.status} ${loaded.text.slice(0, 600)}`, answers })
          }
        }),
      // Starts wrangler and workerd, and bundles seven entries.
      90_000,
    )
  })
})
