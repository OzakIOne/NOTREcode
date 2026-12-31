import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expectTypeOf, it } from '@effect/vitest'
import { OperationDenied } from '@notrecode/kernel/errors'
import { promptsList, promptsSave } from '@notrecode/prompt-stash/contracts'
import { type MessagePart, messagesList, messagesSend, Thread } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { unstable_startWorker } from 'wrangler'
import { bundleWorker, ensureWorker } from '../src/build-worker.ts'
import { ProbeResult } from '../src/kernel-probe.ts'
import type { makeWorkerApp } from '../src/worker-app.ts'

const decodeThread = Schema.decodeUnknownEffect(Thread)
const decodeThreads = (json: unknown) => Effect.map(Schema.decodeUnknownEffect(Schema.Struct({ threads: Schema.Array(Thread) }))(json), page => page.threads)
const decodeProbe = Schema.decodeUnknownEffect(Schema.Array(ProbeResult))
const decodeDenial = Schema.decodeUnknownEffect(OperationDenied)

/** The token `wrangler.jsonc` binds, so the local workerd run authenticates like a deployed secret binding would. */
const token = 'local-test-token'

type DevWorker = Awaited<ReturnType<typeof unstable_startWorker>>

/** Starts the prebuilt bundle in local workerd (Miniflare) with Durable Object SQLite persisted to `persist`. */
const withWorkerd = <A, E>(options: { readonly config: string; readonly persist: string }, use: (worker: DevWorker) => Effect.Effect<A, E>) =>
  Effect.acquireUseRelease(
    Effect.promise(async () => {
      const worker = await unstable_startWorker({
        config: options.config,
        dev: { server: { port: 0 }, inspector: false, persist: options.persist, logLevel: 'warn', watch: false, enableContainers: false, generateTypes: false },
      })
      await worker.ready
      return worker
    }),
    use,
    worker => Effect.promise(() => worker.dispose()),
  )

type JsonBody = Schema.Json

const call = (worker: DevWorker, path: string, body: JsonBody, options: { readonly installation?: string; readonly authorization?: string } = {}) =>
  Effect.promise(async () => {
    const headers = new Headers({ 'content-type': 'application/json', 'x-notrecode-installation': options.installation ?? 'default' })
    if (options.authorization !== undefined) headers.set('authorization', options.authorization)
    const response = await worker.fetch(`http://notrecode.local${path}`, { method: 'POST', headers, body: JSON.stringify(body) })
    return { status: response.status, json: await response.json() }
  })

/** `GET /probe`, mounted only because `wrangler.jsonc` sets NOTRECODE_PROBE=1. */
const probe = (worker: DevWorker) =>
  Effect.promise(async () => {
    const response = await worker.fetch('http://notrecode.local/probe')
    return { status: response.status, json: await response.json() }
  })

describe('Cloudflare profile: Worker + Durable Object SQLite in workerd', () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect(
      'bundles for workerd without node: or cloudflare: imports, serves threads over authenticated HTTP, persists across restarts',
      () =>
        Effect.gen(function* () {
          // Reuses dist/worker.js when none of its input modules changed since it was built; any edit rebuilds it.
          const bundle = yield* ensureWorker({ minify: true })
          const fs = yield* FileSystem.FileSystem
          const source = yield* fs.readFileString(bundle.path)
          assert.notMatch(source, /["'](node|cloudflare):/, 'the workerd bundle imports nothing from node: or cloudflare:')
          const path = yield* Path.Path
          const config = path.join(yield* path.fromFileUrl(new URL('..', import.meta.url)), 'wrangler.jsonc')
          const persist = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-workerd-' })

          const created = yield* withWorkerd({ config, persist }, worker =>
            Effect.gen(function* () {
              const refused = yield* call(worker, '/invoke/threads.create', { title: 'Fix login' })
              assert.strictEqual(refused.status, 401, 'no bearer token')
              const guessed = yield* call(worker, '/invoke/threads.create', { title: 'Fix login' }, { authorization: 'Bearer guess' })
              assert.strictEqual(guessed.status, 401, 'unknown bearer token')

              const first = yield* call(worker, '/invoke/threads.create', { title: 'Fix login', project: 'p1' }, { authorization: `Bearer ${token}` })
              assert.strictEqual(first.status, 200)
              assert.deepInclude(first.json, { title: 'Fix login', project: 'p1', createdBy: { id: 'local-test', kind: 'service', installation: null } })
              const invalid = yield* call(worker, '/invoke/threads.create', { title: 42 }, { authorization: `Bearer ${token}` })
              assert.strictEqual(invalid.status, 400)
              assert.deepInclude(invalid.json, { _tag: 'InvalidInput', operationId: 'threads.create' })

              for (const id of ['messages.send', 'messages.list', 'prompts.save', 'prompts.list']) {
                const hidden = yield* call(worker, `/invoke/${id}`, {}, { authorization: `Bearer ${token}` })
                assert.strictEqual(hidden.status, 403, `production does not expose ${id}`)
              }

              const other = yield* call(
                worker,
                '/invoke/threads.create',
                { title: 'Elsewhere', project: 'p1' },
                { authorization: `Bearer ${token}`, installation: 'other-installation' },
              )
              assert.strictEqual(other.status, 200)
              const listed = yield* call(worker, '/invoke/threads.list', { project: 'p1' }, { authorization: `Bearer ${token}` })
              assert.deepStrictEqual(yield* decodeThreads(listed.json), [yield* decodeThread(first.json)], 'installations are isolated')
              return yield* decodeThread(first.json)
            }),
          )

          const afterRestart = yield* withWorkerd({ config, persist }, worker =>
            Effect.gen(function* () {
              const listed = yield* call(worker, '/invoke/threads.list', { project: 'p1' }, { authorization: `Bearer ${token}` })
              const health = yield* Effect.promise(async () => {
                const response = await worker.fetch('http://notrecode.local/health')
                return { status: response.status, json: await response.json() }
              })
              assert.deepStrictEqual(
                health,
                { status: 200, json: { status: 'ok', build: '0123456789ab' } },
                'the same /health body as the VPS (the transport answers it), with the commit id the deploy bound',
              )
              const kernel = yield* probe(worker)
              assert.strictEqual(kernel.status, 200)
              const results = yield* decodeProbe(kernel.json)
              for (const result of results) assert.isTrue(result.ok, `${result.name}: ${result.detail}`)
              assert.lengthOf(results, 6)
              return yield* decodeThreads(listed.json)
            }),
          )
          assert.deepStrictEqual(afterRestart, [created], 'Durable Object SQLite survives a workerd restart')
        }),
      // Justified: two workerd boots (the restart is the persistence claim) plus a first request per boot that initialises
      // the Durable Object and its migrations, the kernel probe (timers and a subscription restart), and a rebuild when
      // the bundle is stale.
      10_000,
    )

    it.effect(
      'composes the hosted plugins in workerd, with explicit exposure and SQLite persistence',
      () =>
        Effect.gen(function* () {
          // HttpRouter requires a second context argument if the composition has unsatisfied services.
          expectTypeOf<[Request]>().toExtend<Parameters<ReturnType<typeof makeWorkerApp>['handler']>>()
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-hosted-workerd-' })
          const entry = yield* path.fromFileUrl(new URL('./fixtures/hosted-worker.ts', import.meta.url))
          const file = path.join(directory, 'worker.js')
          const bundle = yield* bundleWorker({ entry, file, minify: true })
          const config = path.join(directory, 'wrangler.json')
          yield* fs.writeFileString(
            config,
            JSON.stringify({
              name: 'notrecode-hosted-test',
              main: 'worker.js',
              compatibility_date: '2026-11-01',
              no_bundle: true,
              durable_objects: { bindings: [{ name: 'THREADS', class_name: 'HostedObject' }] },
              migrations: [{ tag: 'v1', new_sqlite_classes: ['HostedObject'] }],
              vars: { NOTRECODE_TOKEN: token, NOTRECODE_PARTICIPANT: 'local-test', NOTRECODE_INSTALLATIONS: 'default,other-installation,another-installation' },
            }),
          )
          const persist = path.join(directory, 'state')
          const owner = { authorization: `Bearer ${token}` }
          const parts: ReadonlyArray<MessagePart> = [{ _tag: 'Text', text: 'Stored in the Durable Object' }]

          const saved = yield* withWorkerd({ config, persist }, worker =>
            Effect.gen(function* () {
              const threadResponse = yield* call(worker, '/invoke/threads.create', { title: 'Hosted thread', project: '/portable-project' }, owner)
              assert.strictEqual(threadResponse.status, 200)
              const thread = yield* decodeThread(threadResponse.json)
              assert.strictEqual(thread.project, '/portable-project')
              const post = { thread: thread.id, parts }
              const refused = yield* call(worker, '/invoke/messages.send', post)
              assert.strictEqual(refused.status, 401)
              const messageResponse = yield* call(worker, '/invoke/messages.send', post, owner)
              assert.strictEqual(messageResponse.status, 200)
              const message = yield* Schema.decodeUnknownEffect(messagesSend.output)(messageResponse.json)
              assert.deepInclude(message, { author: { id: 'local-test', kind: 'service', installation: null }, parts, seq: 1 })

              const save = { title: 'Hosted prompt', text: 'Summarize the thread', expectedRevision: null }
              assert.strictEqual((yield* call(worker, '/invoke/prompts.save', save)).status, 401)
              const promptResponse = yield* call(worker, '/invoke/prompts.save', save, owner)
              assert.strictEqual(promptResponse.status, 200)
              const library = yield* Schema.decodeUnknownEffect(promptsSave.output)(promptResponse.json)
              assert.strictEqual(library.kind, 'applied')
              assert.lengthOf(library.prompts, 1)
              assert.deepInclude(library.prompts[0], { title: save.title, text: save.text })

              for (const id of ['processes.start', 'processes.list', 'processes.logs']) {
                const host = yield* call(worker, `/invoke/${id}`, {}, owner)
                assert.strictEqual(host.status, 403)
                const denial = yield* decodeDenial(host.json)
                assert.strictEqual(denial.operationId, id)
                assert.include(denial.hint, 'call it in-process')
              }
              const isolated = { authorization: owner.authorization, installation: 'another-installation' }
              const otherThread = yield* call(worker, '/invoke/threads.get', { thread: thread.id }, isolated)
              assert.notStrictEqual(otherThread.status, 200)
              const otherPrompts = yield* call(worker, '/invoke/prompts.list', {}, isolated)
              assert.strictEqual(otherPrompts.status, 200)
              assert.isEmpty((yield* Schema.decodeUnknownEffect(promptsList.output)(otherPrompts.json)).prompts)
              const updated = yield* call(worker, '/invoke/threads.get', { thread: thread.id }, owner)

              assert.strictEqual(updated.status, 200)
              return { thread: yield* decodeThread(updated.json), message, library }
            }),
          )

          yield* withWorkerd({ config, persist }, worker =>
            Effect.gen(function* () {
              const thread = yield* call(worker, '/invoke/threads.get', { thread: saved.thread.id }, owner)
              assert.strictEqual(thread.status, 200)
              assert.deepStrictEqual(yield* decodeThread(thread.json), saved.thread)
              const messages = yield* call(worker, '/invoke/messages.list', { thread: saved.thread.id }, owner)
              assert.strictEqual(messages.status, 200)
              assert.deepStrictEqual(yield* Schema.decodeUnknownEffect(messagesList.output)(messages.json), { messages: [saved.message], next: null })
              const prompts = yield* call(worker, '/invoke/prompts.list', {}, owner)
              assert.strictEqual(prompts.status, 200)
              const library = yield* Schema.decodeUnknownEffect(promptsList.output)(prompts.json)
              assert.deepStrictEqual(library.prompts, saved.library.prompts)
              assert.isAtLeast(library.revision, saved.library.revision)
            }),
          )

          const hostModules = bundle.moduleIds.filter(id =>
            /[/\\](?:@effect[/\\](?:platform-node[^/\\]*|sql-sqlite-(?:bun|node))|plugin-host|language-host|processes)[/\\]|[/\\]effect[/\\]dist[/\\]process[/\\]|[/\\](?:node-server\.ts|threads[/\\]src[/\\]plugin\.ts|runtime[/\\]src[/\\](?:profiles|builtins)\.ts)$/.test(
              id,
            ),
          )
          assert.isTrue(
            bundle.moduleIds.some(id => /[/\\]@effect[/\\]sql-sqlite-do[/\\]/.test(id)),
            'the bundle uses the DO SQLite driver',
          )
          assert.deepStrictEqual(hostModules, [], 'the emitted Worker import graph contains no host adapters')
          assert.deepStrictEqual(bundle.imports, [], 'the bundle has no external imports, including Node built-ins')
        }),
      // Two local workerd boots plus a fresh bundle, with a new SQLite database for each installation.
      15_000,
    )
  })
})
