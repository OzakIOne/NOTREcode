import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host, layerNode } from '@notrecode/host'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Option, Path, type PlatformError, Schema, Stream } from 'effect'
import { Digest, SecureRandom, Signature } from 'effect/crypto'
import { FetchHttpClient, HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { type CacheContext } from '../cache.ts'
import { type CacheWorkerOptions, makeCacheHandler } from '../../../deploy/src/cache-worker.ts'
import { generateMachineKey, readSignerFile, signerOf, trustedKeysJson, writeSignerFile } from '../keys.ts'
import { type Signer, Stores, TrustedKeys } from '../store.ts'
import { type Gate } from '../../gates/gates.ts'
import { workerRun } from '../worker.ts'

/**
 * The trusted-worker lane: a Linux worker holding a reviewed checkout runs a check or the unit project, and the pass it
 * earns is a signed entry the next machine — a land, or another worker — reads back through the shared store, because the
 * tree, the platform and the installed toolchain are the same and the key hashes exactly those.
 *
 * Every "machine" below is a real `git worktree` of this repository at a reviewed SHA, with the same toolchain (its
 * `node_modules` symlinked to this checkout's installed tree, so both key the same lock file), its own home, its own
 * local store and its own enrolled signing key. A marker file *outside* the tree counts the lines a gate's own process
 * wrote, so "machine B did not rerun" is a fact about a process, not a line this tool printed about itself. The remote is
 * the real loopback `/v8/artifacts` route the server profile mounts, so the wire API under test is the product's own.
 *
 * Two things a fixture cannot borrow decide the shape of this file. The checkout root comes from the launcher's own
 * location, the way a provisioned worker derives it — so the refusals are driven through the command a service unit runs,
 * and the exchange goes through `workerRun`, the program behind it. And the repository's static gates (`typecheck:all`,
 * `fmt:check`) take minutes on a full checkout, so the exchange puts the fixture's own gate list in their place: the key,
 * the store, the trust, the receipt and the exit rule are the same either way.
 */

const layer = Layer.mergeAll(
  NodeServices.layer,
  layerNode,
  FetchHttpClient.layer,
  Digest.layerWebCrypto,
  Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto)),
)

/**
 * The coordinator the tests talk to: the cache Worker's own handler (`deploy/src/cache-worker.ts`) served on a loopback
 * port, so the wire API under test is the one a deployment serves. The bucket is an in-memory stand-in for the three R2
 * calls the handler makes (`head`, `get`, `put`); it keeps each body's bytes and metadata exactly as written.
 */
interface StoredObject {
  readonly bytes: Uint8Array<ArrayBuffer>
  readonly contentType: string
  readonly custom: Record<string, string>
}

const memoryBucket = () => {
  const objects = new Map<string, StoredObject>()
  const described = (object: StoredObject) => ({
    size: object.bytes.byteLength,
    httpMetadata: { contentType: object.contentType },
    customMetadata: object.custom,
  })
  return {
    /** The objects the worker stored, under its `cache/` prefix: the cache's entries, nothing else lives in this bucket. */
    count: () => objects.size,
    head: async (key: string) => {
      const object = objects.get(key)
      return object === undefined ? null : described(object)
    },
    get: async (key: string) => {
      const object = objects.get(key)
      return object === undefined ? null : { ...described(object), body: new Response(object.bytes).body }
    },
    put: async (
      key: string,
      body: ReadableStream<Uint8Array>,
      options?: { readonly httpMetadata?: { readonly contentType?: string }; readonly customMetadata?: Record<string, string> },
    ) => {
      const bytes = new Uint8Array(await new Response(body).arrayBuffer())
      objects.set(key, { bytes, contentType: options?.httpMetadata?.contentType ?? 'application/octet-stream', custom: options?.customMetadata ?? {} })
    },
  }
}

/** A coordinator on a loopback port that answers `token` for reads and writes; closing the scope stops it. */
const coordinatorOf = (token: string) =>
  Effect.gen(function* () {
    const bucket = memoryBucket()
    // SAFETY: the in-memory bucket implements the get, put and head calls the handler makes; it stands in for the R2 binding.
    // oxlint-disable-next-line antislop/no-chained-type-assertions -- a real R2Bucket is a Workers binding this test does not build
    const handle = makeCacheHandler({ bucket: bucket as unknown as CacheWorkerOptions['bucket'], readToken: token, writeToken: token })
    const context = yield* Layer.build(NodeHttpServer.layerTest)
    const url = yield* Effect.gen(function* () {
      yield* HttpServer.serveEffect(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : yield* request.arrayBuffer
          const init = { method: request.method, headers: request.headers, body: body ?? null }
          const cacheRequest = new Request(new URL(request.url, 'http://coordinator'), init)
          // SAFETY: a `Request` satisfies every field the handler's `CacheRequest` reads, as the Worker entry in deploy/src/cache-worker.ts passes it.
          const answer = yield* Effect.promise(() => handle(cacheRequest as Parameters<typeof handle>[0]))

          return HttpServerResponse.fromWeb(answer)
        }).pipe(Effect.orDie),
      )

      return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
    }).pipe(Effect.provideContext(context))

    return { url, entries: Effect.sync(() => bucket.count()) }
  })

/** `tooling/cache/test` → `tooling/cache` → `tooling` → the repository root, as `tooling/test-leaks` reads it. */
const repository = [import.meta.dirname, '..', '..', '..'].join('/')

/** A worker's command line, from the checkout it is provisioned in. */
const worker = 'tooling/cache/worker.ts'

interface Ran {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

/** One child process, its exit code and both streams, waiting on signals rather than time. */
const command = (input: {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(
        ChildProcess.make(input.command, [...input.args], { cwd: input.cwd, env: input.env, extendEnv: true, stdin: 'ignore' }),
      )
      const [code, stdout, stderr] = yield* Effect.all(
        [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
        { concurrency: 'unbounded' },
      )

      return { code: Number(code), stdout, stderr } satisfies Ran
    }),
  )

/** A Git command that must succeed: a fixture step that failed would otherwise surface as a puzzling later assertion. */
const git = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.flatMap(command({ command: 'git', args, cwd }), ran =>
    ran.code === 0 ? Effect.succeed(ran) : Effect.fail(new Error(`git ${args.join(' ')} exited ${String(ran.code)}: ${ran.stderr}`)),
  )

interface Source {
  /** A scratch Git directory holding one commit of this checkout's files. */
  readonly gitDir: string
  readonly head: string
}

/**
 * What a machine's checkout holds: everything `worker.ts` and the cache CLI import, every workspace manifest, and the root
 * files a key or `fmt:check` reads. The whole repository (16,000 files) made these four cases 242 s of a landing gate, in
 * Git and in symlinks, and none of them claims anything about the rest.
 */
const parts = [
  ':(glob)*',
  ':(glob)*/*/package.json',
  'plans/README.md',
  'verification/README.md',
  'poc/README.md',
  'deploy/README.md',
  'tooling',
  'packages',
  'apps/cli/src',
  'plugins/project-checks',
]

/**
 * This checkout's files, committed into a scratch Git directory every worktree below comes from. The checkout itself is
 * not always a Git work tree — a fleet shard runs an export, a jj workspace holds no `.git` — and a worker refuses
 * anything else, so the fixture makes the one commit it needs instead of borrowing the checkout's history.
 */
const committedSource = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const gitDir = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-worker-source-' }), 'git')
  const inSource = (args: ReadonlyArray<string>) => git(repository, [`--git-dir=${gitDir}`, `--work-tree=${repository}`, ...args])
  yield* git(repository, [`--git-dir=${gitDir}`, 'init', '-q'])
  // Thousands of loose objects start a detached `gc --auto` on the next commit, which writes packs while the scope
  // removes this directory.
  yield* git(repository, [`--git-dir=${gitDir}`, 'config', 'gc.auto', '0'])
  yield* git(repository, [`--git-dir=${gitDir}`, 'config', 'maintenance.auto', 'false'])
  // `.gitignore` names `node_modules/`, a directory pattern a symlinked installation does not match.
  yield* inSource(['add', '-A', '--', ...parts, ':(exclude,glob)**/node_modules'])
  yield* inSource(['-c', 'user.email=worker@notrecode', '-c', 'user.name=worker', 'commit', '-qm', 'the checkout under test'])

  return { gitDir, head: (yield* inSource(['rev-parse', 'HEAD'])).stdout.trim() } satisfies Source
})

/**
 * Every installed `node_modules` this checkout has, symlinked into the worktree: resolution starts at the importing
 * file's own directory, so a package directory without one cannot load its dependencies. Only a package's own
 * `node_modules` (one beside a `package.json`) is an installation: a build cache such as the docs site's
 * `docs/site/node_modules/.astro`, which a concurrent test can create between two worktrees of one reviewed SHA, would
 * otherwise appear in the later worktree only, as an untracked file the reviewed commit does not hold.
 */
const mirrorInstalled = (input: { readonly root: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const visit = (relative: string): Effect.Effect<void, PlatformError.PlatformError> =>
      Effect.gen(function* () {
        const entries = yield* fs.readDirectory(relative === '' ? repository : path.join(repository, relative)).pipe(Effect.orElseSucceed(() => []))
        // Only the packages this machine's checkout holds: another one's folder would be an untracked file.
        if (relative !== '' && !(yield* fs.exists(path.join(input.root, relative)))) return
        for (const entry of entries) {
          const child = relative === '' ? entry : `${relative}/${entry}`
          const installed = path.join(repository, child)
          if (entry === 'node_modules') {
            const target = path.join(input.root, child)
            const isInstall = yield* fs.exists(path.join(repository, relative, 'package.json'))
            if (!isInstall || (yield* fs.exists(target))) continue
            if (relative !== '') yield* fs.symlink(installed, target)
            else {
              // The root folder is the machine's own, its packages are links: Vitest records a run in `.vitest`, and two
              // machines (or this very run) sharing that folder would clear each other's record.
              yield* fs.makeDirectory(target)
              for (const name of yield* fs.readDirectory(installed))
                if (name !== '.vitest' && name !== '.cache') yield* fs.symlink(path.join(installed, name), path.join(target, name))
            }
            continue
          }
          if (entry.startsWith('.') || child.split('/').length > 4) continue
          const directory = yield* fs.stat(installed).pipe(
            Effect.map(info => info.type === 'Directory'),
            Effect.orElseSucceed(() => false),
          )
          if (directory) yield* visit(child)
        }
      })
    yield* visit('')
  })

/** The one unit file a fixture's narrowed project holds, so `vitest --project unit` is seconds, not the whole suite. */
const lane = 'tooling/cache/test/fixture/lane.test.ts'

/**
 * The fixture project: the Vitest this repository pins, with one project narrowed to the fixture file. Everything else
 * about the worktree — the lock file, the version, the platform — is the repository's, so a key computed here is the key
 * the same tree computes anywhere. It records imports and traces reads as the repository's own config does: a run that left
 * no record keeps no pass.
 */
const projectOf = (file: string) => `import { defineConfig } from 'vitest/config'

const setupFiles = process.env.NOTRECODE_TRACE_READS === '1' ? ['./tooling/vitest/trace-reads.ts'] : []

export default defineConfig({
  cacheDir: 'node_modules/.vitest',
  test: {
    experimental: { recordDependencies: true },
    projects: [{ test: { name: 'unit', isolate: false, setupFiles, include: ['${file}'] } }],
  },
})
`

const passingLane = `import { expect, test } from 'vitest'

test('the fixture lane', () => {
  expect(1 + 1).toBe(2)
})
`

const unprovenLane = `import { expect, test } from 'vitest'

void Promise.reject(new Error('an unhandled error must never be cached'))

test('the fixture lane', () => {
  expect(1 + 1).toBe(2)
})
`

export interface Reviewed {
  /** The absolute checkout root, which the worker requires its own location to resolve to. */
  readonly root: string
  /** The reviewed full Git SHA this tree is at, clean. */
  readonly sha: string
}

/** A worktree of the committed source at one revision, with this checkout's installed tree linked into it. */
const worktree = (input: { readonly source: Source; readonly revision: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const root = yield* Effect.flatMap(fs.makeTempDirectoryScoped({ prefix: 'notrecode-worker-' }), fs.realPath)
    const inSource = (args: ReadonlyArray<string>) => git(repository, [`--git-dir=${input.source.gitDir}`, ...args])
    yield* inSource(['worktree', 'add', '--detach', root, input.revision])
    yield* Effect.addFinalizer(() => inSource(['worktree', 'remove', '--force', root]).pipe(Effect.andThen(inSource(['worktree', 'prune'])), Effect.ignore))
    yield* mirrorInstalled({ root })

    return root
  })

/** A reviewed pin: the worktree, the files the review covers, and the commit a launcher names. */
const review = (input: { readonly source: Source; readonly files: Readonly<Record<string, string>>; readonly name: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* worktree({ source: input.source, revision: input.source.head })
    for (const [file, text] of Object.entries(input.files)) {
      yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true })
      yield* fs.writeFileString(path.join(root, file), text)
    }
    yield* git(root, ['add', '-A'])
    yield* git(root, ['-c', 'user.email=worker@notrecode', '-c', 'user.name=worker', 'commit', '-qm', input.name])

    return { root, sha: (yield* git(root, ['rev-parse', 'HEAD'])).stdout.trim() } satisfies Reviewed
  })

const checkoutAt = (input: { readonly source: Source; readonly sha: string }) =>
  Effect.map(worktree({ source: input.source, revision: input.sha }), root => ({ root, sha: input.sha }) satisfies Reviewed)

interface MachineKey {
  readonly name: string
  readonly publicKey: string
  readonly signer: Signer
}

/** One enrolled machine's key, written 0600 into its own home: it never passes through a command line or a log. */
const machineKey = (input: { readonly name: string; readonly home: string }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const file = path.join(input.home, 'signer.json')
    yield* writeSignerFile({ file, signer: yield* generateMachineKey({ name: input.name }) })
    const stored = Option.getOrThrow(yield* readSignerFile(file))

    return { name: stored.name, publicKey: stored.publicKey, signer: signerOf(stored) } satisfies MachineKey
  })

export interface Machine extends Reviewed {
  readonly key: MachineKey
  /** Its home: the local store, the key file and the marker all live here, outside the tree it checks. */
  readonly home: string
  readonly store: string
  readonly marker: string
}

const machineOf = (input: { readonly reviewed: Reviewed; readonly key: MachineKey; readonly home: string }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path

    return {
      ...input.reviewed,
      key: input.key,
      home: input.home,
      store: path.join(input.home, 'task-cache'),
      marker: path.join(input.home, 'runs.txt'),
    } satisfies Machine
  })

/**
 * A machine's own trust list, untracked in its checkout. Not in a `$NOTRECODE_HOME` of its own: that variable is part of a
 * unit pass's key, so two machines with different values would never share one.
 */
const trustListIn = (input: { readonly root: string; readonly keys: ReadonlyArray<{ readonly name: string; readonly publicKey: string }> }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const file = path.join(input.root, '.notrecode', 'trusted-keys.json')
    yield* fs.makeDirectory(path.dirname(file), { recursive: true })
    yield* fs.writeFileString(file, trustedKeysJson({ keys: [...input.keys] }))
  })

/** What a provisioned worker's service unit sets: its own store and key file, and the coordinator it shares passes with. */
const environmentOf = (input: {
  readonly machine: Machine
  readonly base: Readonly<Record<string, string | undefined>>
  readonly url: string
  readonly token: string
}) => ({
  ...input.base,
  NOTRECODE_CACHE_DIR: input.machine.store,
  NOTRECODE_CACHE_SIGNER_FILE: `${input.machine.home}/signer.json`,
  NOTRECODE_CACHE_URL: input.url,
  NOTRECODE_CACHE_TOKEN: input.token,
})

/** The context a land would open for this tree, built here so that the test names the keys it trusts. */
const contextOf = (input: {
  readonly machine: Machine
  readonly trusted: TrustedKeys
  readonly environment: Readonly<Record<string, string | undefined>>
  readonly url: string
  readonly token: string
}) =>
  ({
    cwd: input.machine.root,
    stores: [Stores.localStore(input.machine.store), Stores.httpStore({ url: input.url, token: input.token, team: 'notrecode', canWrite: true })],
    trust: 'signed',
    trusted: input.trusted,
    signer: input.machine.key.signer,
    environment: input.environment,
    read: true,
  }) satisfies CacheContext

/** A fixture gate whose only effect is one line in the marker, so "it ran" is countable outside the tree it reads. */
const gateOf = (input: { readonly name: string; readonly marker: string; readonly paths?: ReadonlyArray<string> }): Gate => ({
  name: input.name,
  command: ['sh', '-c', `echo ${input.name} >> '${input.marker}'; exit 0`],
  timeout: '20 seconds',
  hint: 'this fixture gate has nothing to fix',
  paths: input.paths ?? ['src'],
})

const runsOf = (marker: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const text = yield* fs.readFileString(marker).pipe(Effect.orElseSucceed(() => ''))

    return text.split('\n').filter(line => line.trim().length > 0).length
  })

const entriesIn = (store: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    if (!(yield* fs.exists(store))) return 0
    const first = yield* fs.readDirectory(store).pipe(Effect.orElseSucceed(() => []))
    let count = 0
    for (const directory of first) {
      const files = yield* fs.readDirectory(path.join(store, directory)).pipe(Effect.orElseSucceed(() => []))
      count += files.filter(file => file.endsWith('.json')).length
    }

    return count
  })

/** The one JSON line a launcher reads back: what the lane earned and what the verdict rests on. */
const Receipt = Schema.Struct({
  task: Schema.String,
  sha: Schema.String,
  ok: Schema.Boolean,
  detail: Schema.String,
  millis: Schema.Number,
})

const decodeReceipt = Schema.decodeUnknownOption(Schema.fromJsonString(Receipt))

/** The last receipt a worker printed, after whatever a gate or a child process also said. */
const receiptOf = (stdout: string) => {
  const lines = stdout
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.startsWith('{'))
  for (const line of [...lines].reverse()) {
    const decoded = decodeReceipt(line)
    if (Option.isSome(decoded)) return decoded.value
  }
  assert.fail(`no receipt on stdout:\n${stdout}`)
}

describe.concurrent('a worker holding a reviewed checkout', () => {
  it.effect(
    'refuses an unknown task, a SHA the checkout is not at, and a dirty tree before a task process',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const path = yield* Path.Path
          const fs = yield* FileSystem.FileSystem
          const source = yield* committedSource
          const checkout = yield* checkoutAt({ source, sha: source.head })
          // The menu is fixed, so anything else is a usage error: no argv reaches a task.
          const unknown = yield* command({ command: 'node', args: [worker, source.head, 'deploy'], cwd: checkout.root })
          assert.strictEqual(unknown.code, 8, `an unknown task is a usage error:\n${unknown.stdout}\n${unknown.stderr}`)
          assert.include(unknown.stderr, 'unknown task deploy')
          assert.include(unknown.stderr, 'typecheck', 'the refusal names the menu')
          // Asked of the unit lane, the one that installs first: a `pnpm` that only leaves a mark says whether it did.
          const bin = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-worker-bin-' })
          yield* fs.writeFileString(path.join(bin, 'pnpm'), `#!/bin/sh\necho install >>'${bin}/installs'\nexit 1\n`, { mode: 0o755 })
          const searched = `${bin}:${(yield* (yield* Host).env)['PATH'] ?? ''}`
          const stale = yield* command({ command: 'node', args: [worker, 'f'.repeat(40), 'unit'], cwd: checkout.root, env: { PATH: searched } })
          assert.strictEqual(stale.code, 8, 'a SHA this checkout is not at is refused before anything runs')
          assert.include(stale.stderr, 'f'.repeat(40))
          assert.isFalse(yield* fs.exists(path.join(bin, 'installs')), 'nor is anything installed for it')
          // A dirty tree is refused on a fixture, where the fixture gate's marker proves no process started.
          const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-vibe-linux-d-' })
          const key = yield* machineKey({ name: 'vibe-linux-d', home })
          const reviewed = yield* review({
            source,
            name: 'a reviewed pin',
            files: { 'vitest.config.ts': projectOf(lane), [lane]: passingLane, 'src/a.ts': 'export const a = 1\n' },
          })
          const machine = yield* machineOf({ reviewed, key, home })
          const gates = [gateOf({ name: 'typecheck', marker: machine.marker })]
          yield* fs.writeFileString(path.join(machine.root, 'src/notes.txt'), 'uncommitted\n')
          const refused = yield* workerRun({
            root: machine.root,
            sha: machine.sha,
            task: 'typecheck',
            gates,
            cache: contextOf({ machine, trusted: { keys: [] }, environment: {}, url: '', token: '' }),
          }).pipe(Effect.flip)
          assert.include(refused.message, 'uncommitted', 'the refusal names what the tree holds')
          assert.strictEqual(yield* runsOf(machine.marker), 0, 'the gate process never started')
          assert.strictEqual(yield* entriesIn(machine.store), 0, 'and nothing was written for it')
        }).pipe(Effect.provide(layer)),
      ),
    120_000,
  )

  it.effect(
    'earns the three verdicts once and every other machine names it, then earns its own for a new pin',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const base = yield* (yield* Host).env
          const writeToken = 'worker-token-91bd'
          yield* Effect.gen(function* () {
            const running = yield* coordinatorOf(writeToken)
            // Two machines, one reviewed pin, two enrolled scratch keys, two local stores, one coordinator.
            const homeA = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-vibe-linux-a-' })
            const homeB = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-vibe-linux-b-' })
            const keyA = yield* machineKey({ name: 'vibe-linux-a', home: homeA })
            const keyB = yield* machineKey({ name: 'vibe-linux-b', home: homeB })
            const enrolled = [keyA, keyB].map(machine => ({ name: machine.name, publicKey: machine.publicKey }))
            const source = yield* committedSource
            const reviewed = yield* review({
              source,
              name: 'the reviewed pin',
              files: {
                'vitest.config.ts': projectOf(lane),
                [lane]: passingLane,
                'src/a.ts': 'export const a = 1\n',
              },
            })
            const alpha = yield* machineOf({ reviewed, key: keyA, home: homeA })
            const beta = yield* machineOf({ reviewed: yield* checkoutAt({ source, sha: reviewed.sha }), key: keyB, home: homeB })
            yield* trustListIn({ root: alpha.root, keys: enrolled })
            yield* trustListIn({ root: beta.root, keys: enrolled })
            const trusted: TrustedKeys = { keys: enrolled }
            // One marker outside both trees: it counts the gate processes that ran, whoever's checkout asked for them.
            const marker = alpha.marker
            const gates = [gateOf({ name: 'typecheck', marker }), gateOf({ name: 'fmt', marker })]
            const coordinator = { url: running.url, token: writeToken }
            const serviceEnvironment = (machine: Machine) => environmentOf({ machine, base, ...coordinator })
            const landContext = (machine: Machine) => contextOf({ machine, trusted, environment: base, ...coordinator })
            // A earns all three: the two checks through the land's own gate runner, the unit project through the cache
            // CLI, which signs each pass with A's key and uploads it to the coordinator.
            const checks = yield* Effect.forEach(['typecheck', 'fmt'] as const, task =>
              workerRun({ root: alpha.root, sha: alpha.sha, task, gates, cache: landContext(alpha) }),
            )
            assert.isTrue(checks.every(verdict => verdict.ok))
            assert.deepStrictEqual(
              checks.map(verdict => verdict.detail),
              ['earned', 'earned'],
              'the fleet holds no pass for these bytes yet',
            )
            const unit = yield* workerRun({ root: alpha.root, sha: alpha.sha, task: 'unit', environment: serviceEnvironment(alpha) })
            assert.isTrue(unit.ok)
            assert.strictEqual(unit.detail, 'hits:0,ran:1', 'the unit lane runs the file and earns its pass')
            assert.strictEqual(yield* runsOf(marker), 2, 'each check ran once')
            assert.strictEqual(yield* running.entries, 4, 'two checks and the unit file, manifest plus result')
            // B is the same bytes at the same pin: it names A on both checks and runs no test file.
            const reused = yield* Effect.forEach(['typecheck', 'fmt'] as const, task =>
              workerRun({ root: beta.root, sha: beta.sha, task, gates, cache: landContext(beta) }),
            )
            assert.isTrue(reused.every(verdict => verdict.ok))
            for (const verdict of reused) assert.match(verdict.detail, /^cached [0-9a-f]{12} from vibe-linux-a$/u, 'B names the machine whose pass it read')
            const unitReused = yield* workerRun({ root: beta.root, sha: beta.sha, task: 'unit', environment: serviceEnvironment(beta) })
            assert.isTrue(unitReused.ok)
            assert.strictEqual(unitReused.detail, 'hits:1,ran:0', "B's unit run reads the pass and runs nothing")
            assert.strictEqual(yield* runsOf(marker), 2, 'a cached pass skips the process, not just prints a hit')
            assert.strictEqual(yield* running.entries, 4, 'a reuse writes nothing new')
            assert.strictEqual(yield* entriesIn(beta.store), 4, 'the remote hits were copied into B own store')
            // B earns its own pass for a new reviewed SHA, and a checkout at that SHA names B.
            yield* fs.writeFileString(path.join(beta.root, 'src/a.ts'), 'export const a = 2\n')
            yield* git(beta.root, ['add', '-A'])
            yield* git(beta.root, ['-c', 'user.email=worker@notrecode', '-c', 'user.name=worker', 'commit', '-qm', 'a move'])
            const moved = { ...beta, sha: (yield* git(beta.root, ['rev-parse', 'HEAD'])).stdout.trim() }
            const earned = yield* workerRun({ root: moved.root, sha: moved.sha, task: 'typecheck', gates, cache: landContext(moved) })
            assert.strictEqual(earned.detail, 'earned', 'a new pin has no pass for its tree')
            assert.strictEqual(yield* runsOf(marker), 3, 'the moved tree ran the check itself: nobody held its pass')
            const third = yield* checkoutAt({ source, sha: moved.sha })
            const named = yield* workerRun({
              root: third.root,
              sha: moved.sha,
              task: 'typecheck',
              gates,
              cache: landContext({ ...moved, ...third }),
            })
            assert.match(named.detail, /^cached [0-9a-f]{12} from vibe-linux-b$/u, 'the pass B earned is the one this checkout reads')
            assert.strictEqual(yield* runsOf(marker), 3, 'and it started no process of its own')
            assert.strictEqual(yield* running.entries, 5, 'the store holds the pass B earned')
          })
        }).pipe(Effect.provide(layer)),
      ),
    240_000,
  )

  it.effect(
    "runs the land's own fmt gate from the command line and hands its pass to the next machine",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const base = yield* (yield* Host).env
          const writeToken = 'worker-token-4e17'
          yield* Effect.gen(function* () {
            const running = yield* coordinatorOf(writeToken)
            const homeA = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-vibe-linux-a-' })
            const homeB = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-vibe-linux-b-' })
            const keyA = yield* machineKey({ name: 'vibe-linux-a', home: homeA })
            const keyB = yield* machineKey({ name: 'vibe-linux-b', home: homeB })
            const enrolled = [keyA, keyB].map(machine => ({ name: machine.name, publicKey: machine.publicKey }))
            const source = yield* committedSource
            const reviewed = yield* review({
              source,
              name: 'a reviewed pin',
              files: {
                'vitest.config.ts': projectOf(lane),
                [lane]: passingLane,
                'src/a.ts': 'export const a = 1\n',
              },
            })
            const alpha = yield* machineOf({ reviewed, key: keyA, home: homeA })
            const beta = yield* machineOf({ reviewed: yield* checkoutAt({ source, sha: reviewed.sha }), key: keyB, home: homeB })
            yield* trustListIn({ root: alpha.root, keys: enrolled })
            yield* trustListIn({ root: beta.root, keys: enrolled })
            const run = (machine: Machine) =>
              command({
                command: 'node',
                args: [worker, machine.sha, 'fmt'],
                cwd: machine.root,
                env: environmentOf({ machine, base, url: running.url, token: writeToken }),
              })
            const first = yield* run(alpha)
            assert.strictEqual(first.code, 0, `a green fmt gate exits 0:\n${first.stdout}\n${first.stderr}`)
            const earned = receiptOf(first.stdout)
            assert.strictEqual(earned.task, 'fmt')
            assert.strictEqual(earned.sha, alpha.sha)
            assert.isTrue(earned.ok)
            assert.strictEqual(earned.detail, 'earned', "the repository's own fmt:check ran here")
            assert.strictEqual(yield* running.entries, 1, 'the pass is a signed entry in the shared store')
            const second = yield* run(beta)
            assert.strictEqual(second.code, 0, `a reused pass exits 0:\n${second.stdout}\n${second.stderr}`)
            const reused = receiptOf(second.stdout)
            assert.match(reused.detail, /^cached [0-9a-f]{12} from vibe-linux-a$/u, 'the second machine names the first')
            assert.strictEqual(yield* running.entries, 1, 'and writes nothing new')
          })
        }).pipe(Effect.provide(layer)),
      ),
    240_000,
  )
})

describe.concurrent('a unit run nothing proved', () => {
  it.effect(
    'exits nonzero on an unhandled error and stores no pass, even though every assertion passed',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-vibe-linux-u-' })
          const key = yield* machineKey({ name: 'vibe-linux-u', home })
          const source = yield* committedSource
          const reviewed = yield* review({
            source,
            name: 'an unhandled error',
            files: { 'vitest.config.ts': projectOf(lane), [lane]: unprovenLane },
          })
          const machine = yield* machineOf({ reviewed, key, home })
          const ran = yield* command({
            command: 'node',
            args: ['tooling/cache/main.ts', 'vitest', '--project', 'unit', '--trust', 'signed', '--frozen-install'],
            cwd: machine.root,
            env: environmentOf({ machine, base: {}, url: '', token: '' }),
          })
          // The exit status alone proves little: Vitest also sets `process.exitCode` when it reports an unhandled error,
          // so the tool can look right by accident. What the verdict must carry is its own count, which is what the
          // report and the exit rule both read.
          assert.strictEqual(ran.code, 1, `a run with an unhandled error must not exit 0:\n${ran.stdout}\n${ran.stderr}`)
          assert.include(ran.stdout, '"unhandled":1', 'the run reports how many unhandled errors it hit')
          assert.include(ran.stdout, '"stored":0')
          assert.strictEqual(yield* entriesIn(machine.store), 0, 'an unhandled error stores no pass')
        }).pipe(Effect.provide(layer)),
      ),
    240_000,
  )
})
