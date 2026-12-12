import { assert, describe, it } from '@effect/vitest'
import { Thread } from '@maocode/threads/contracts'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { repoRoot, run, spawnLongRunning, succeeded } from './support/processes.ts'
import { installation, platform } from './support/installation.ts'

const decodeThread = Schema.decodeUnknownEffect(Thread)
const decodeThreadPage = Schema.decodeUnknownEffect(Schema.Struct({ threads: Schema.Array(Thread), next: Schema.NullOr(Schema.String) }))

interface Deployment {
  readonly name: string
  readonly url: string
  /** The bearer token this deployment's configuration binds. */
  readonly token: string
  /** The participant id that token authenticates as. */
  readonly participant: string
}

const request = (url: string, init: { readonly method: 'GET' | 'POST'; readonly token?: string; readonly body?: Schema.Json }) =>
  Effect.promise(async () => {
    const headers = new Headers({ 'content-type': 'application/json' })
    if (init.token !== undefined) headers.set('authorization', `Bearer ${init.token}`)
    const options: RequestInit = { method: init.method, headers }
    if (init.body !== undefined) options.body = JSON.stringify(init.body)
    const response = await fetch(url, options)
    const text = await response.text()
    return { status: response.status, body: text.length === 0 ? null : JSON.parse(text) }
  })

/** The contract a client relies on, asserted identically against each deployment. */
const contractOf = (deployment: Deployment) =>
  Effect.gen(function* () {
    const invoke = (operation: string, body: Schema.Json, token?: string) =>
      request(`${deployment.url}/invoke/${operation}`, token === undefined ? { method: 'POST', body } : { method: 'POST', body, token })
    const label = (claim: string) => `${deployment.name}: ${claim}`

    assert.deepStrictEqual(yield* request(`${deployment.url}/health`, { method: 'GET' }), { status: 200, body: { status: 'ok' } }, label('liveness'))
    assert.strictEqual((yield* invoke('threads.create', { title: 'Fix login', project: 'p1' })).status, 401, label('no token'))
    assert.strictEqual((yield* invoke('threads.create', { title: 'Fix login', project: 'p1' }, 'guess')).status, 401, label('wrong token'))

    const created = yield* invoke('threads.create', { title: 'Fix login', project: 'p1' }, deployment.token)
    assert.strictEqual(created.status, 200, label(JSON.stringify(created.body)))
    const thread = yield* decodeThread(created.body)
    assert.deepStrictEqual([thread.title, thread.project, thread.createdBy.id], ['Fix login', 'p1', deployment.participant], label('provenance from the token'))

    const invalid = yield* invoke('threads.create', { title: 42 }, deployment.token)
    assert.strictEqual(invalid.status, 400, label('invalid input'))
    assert.deepInclude(invalid.body, { _tag: 'InvalidInput', operationId: 'threads.create' })

    const internal = yield* invoke('runs.drive', { runId: 'x', epoch: 1 }, deployment.token)
    assert.strictEqual(internal.status, 403, label('an operation outside the exposure is denied'))

    const listed = yield* invoke('threads.list', { project: 'p1' }, deployment.token)
    assert.deepStrictEqual(yield* decodeThreadPage(listed.body), { threads: [thread], next: null }, label('reads back what it wrote, with the same Schema'))
    return { status: [created.status, invalid.status, internal.status], invalid: invalid.body._tag }
  })

describe('criterion 11: the same contracts on a VPS and on Cloudflare Durable Objects', () => {
  it.live(
    'the VPS entry (`node deploy/src/vps.ts`) and the Worker bundle in local workerd (`wrangler dev`) answer the same HTTP contract',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* repoRoot
        const deploy = path.join(root, 'deploy')

        // VPS: the runtime's server profile on Node, configured the way the systemd unit is (config.json + secret env).
        const vpsHome = yield* installation()
        yield* vpsHome.writeConfig({
          server: { host: '127.0.0.1', port: 0, tokens: [{ token: 'secret:VPS', participant: { id: 'alice', kind: 'human' } }] },
        })
        const vps = yield* spawnLongRunning('node', [path.join(deploy, 'src/vps.ts')], {
          cwd: deploy,
          env: { NOTRECODE_HOME: vpsHome.home, NOTRECODE_SECRET_VPS: 'vps-token' },
        })
        const vpsUrl = /listening on (http:\/\/[^\s)]+)/.exec(yield* vps.waitFor(/maocode VPS listening on http/))?.[1] ?? ''

        // Cloudflare: the same bundle a deploy ships, in local workerd with Durable Object SQLite. Built into a directory
        // this test owns (wrangler attaches every file next to a no_bundle script, and deploy's own test rebuilds dist/).
        const bundleDirectory = path.join(vpsHome.root, 'worker')
        const bundle = path.join(bundleDirectory, 'worker.js')
        yield* fs.makeDirectory(bundleDirectory, { recursive: true })
        yield* succeeded(yield* run('node', [path.join(deploy, 'src/build-worker.ts'), '--minify', '--out', bundle], { cwd: deploy }), 'build-worker')
        const workerd = yield* spawnLongRunning(
          path.join(deploy, 'node_modules/.bin/wrangler'),
          [
            'dev',
            bundle,
            '--config',
            path.join(deploy, 'wrangler.jsonc'),
            '--ip',
            '127.0.0.1',
            '--port',
            '0',
            '--inspector-port',
            '0',
            '--persist-to',
            path.join(vpsHome.root, 'persist'),
          ],
          { cwd: deploy, env: { WRANGLER_SEND_METRICS: 'false' } },
        )
        const workerUrl = /Ready on (http:\/\/\S+)/.exec(yield* workerd.waitFor(/Ready on http/))?.[1] ?? ''

        // wrangler.jsonc binds the local test token and participant, as a deploy binds its secret.
        const onVps = yield* contractOf({ name: 'vps', url: vpsUrl, token: 'vps-token', participant: 'alice' })
        const onWorker = yield* contractOf({ name: 'worker', url: workerUrl, token: 'local-test-token', participant: 'local-test' })
        assert.deepStrictEqual(onWorker, onVps)
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // A Node server boot, a rolldown bundle of the Worker (~0.2 s) and a workerd start through wrangler (~1–3 s).
    30_000,
  )
})
