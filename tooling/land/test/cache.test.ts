import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host } from '@maocode/host'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Option, Path } from 'effect'
import { Digest, SecureRandom, Signature } from 'effect/crypto'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { type CacheContext } from '../../cache/cache.ts'
import { readTree } from '../../cache/inputs.ts'
import { Stores } from '../../cache/store.ts'
import { cacheSummary, gateKey, gateTask, openCache } from '../cache.ts'
import { type Gate, Gates } from '../gates.ts'

/**
 * A land gate asks the result cache before it spawns: a signed pass for exactly these inputs, earned on this OS and
 * architecture, skips the process, and a fresh pass is written back. Every test builds a throwaway git repository and a
 * local fixture store, then counts the lines a real command appended to a marker *outside* the tree, so "the gate did not
 * run again" is a fact about a process, not a string this tool printed about itself.
 */

const { generateSigner, localStore, signerFromSeed } = Stores

/** The OS services, and the two crypto services a fixture key and a key computation read. */
const layer = Layer.mergeAll(NodeServices.layer, Digest.layerWebCrypto, Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto)))

const git = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(ChildProcess.make('git', [...args], { cwd, stdin: 'ignore' }))
      return yield* handle.exitCode
    }),
  )

const lines = (text: string) => text.split('\n').filter(line => line.trim().length > 0)

/** A committed repository, a marker no gate input contains, and a store: one scenario per test. */
const scenario = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped()
  yield* fs.writeFileString(path.join(root, 'package.json'), '{}\n')
  yield* fs.makeDirectory(path.join(root, 'src'), { recursive: true })
  yield* fs.writeFileString(path.join(root, 'src/a.ts'), 'export const a = 1\n')
  yield* fs.makeDirectory(path.join(root, 'plans'), { recursive: true })
  yield* fs.writeFileString(path.join(root, 'plans/notes.md'), 'notes\n')
  yield* git(root, ['init', '-q'])
  yield* git(root, ['add', '.'])
  yield* git(root, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'])
  const outside = yield* fs.makeTempDirectoryScoped()
  const marker = path.join(outside, 'runs.txt')
  const pair = yield* generateSigner()
  const store = yield* fs.makeTempDirectoryScoped()
  const context: CacheContext = {
    cwd: root,
    stores: [localStore(store)],
    trust: 'signed',
    trusted: { keys: [{ name: 'vibe-linux', publicKey: pair.publicKey }] },
    signer: signerFromSeed({ name: 'vibe-linux', seed: pair.seed }),
    environment: {},
    read: true,
  }
  /** A gate whose only effect is one line in the marker: the gate "ran" exactly as many times as it holds lines. */
  const gate = (name: string, exitCode = 0): Gate => ({
    name,
    command: ['sh', '-c', `echo ${name} >> '${marker}'; exit ${exitCode}`],
    timeout: '20 seconds',
    hint: 'this fixture gate has nothing to fix',
    paths: ['src'],
  })
  const runsOf = (name: string) =>
    Effect.map(fs.readFileString(marker).pipe(Effect.orElseSucceed(() => '')), text => lines(text).filter(line => line === name).length)
  return { root, context, gate, runsOf, write: (file: string, text: string) => fs.writeFileString(path.join(root, file), text) }
})

describe('a gate consults the result cache', () => {
  it.effect(
    'skips a gate that a trusted key already passed for these inputs, and runs it again once an input moves',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const repo = yield* scenario
          const probe = repo.gate('probe')
          const first = yield* Gates.runGate({ gate: probe, cwd: repo.root, cache: repo.context })
          assert.isTrue(first.ok)
          assert.isFalse(first.detail.startsWith('cached'), 'the first run has nothing to reuse')
          const second = yield* Gates.runGate({ gate: probe, cwd: repo.root, cache: repo.context })
          assert.isTrue(second.ok)
          assert.match(second.detail, /^cached [0-9a-f]{12} from vibe-linux$/u)
          assert.strictEqual(yield* repo.runsOf('probe'), 1, 'a cached pass must skip the process itself, not just report a hit')
          // The pass describes these bytes: an edit under the gate's declared paths earns a new one.
          yield* repo.write('src/a.ts', 'export const a = 2\n')
          const third = yield* Gates.runGate({ gate: probe, cwd: repo.root, cache: repo.context })
          assert.isFalse(third.detail.startsWith('cached'), 'an edited input invalidates the pass')
          assert.strictEqual(yield* repo.runsOf('probe'), 2)
          // A file under no gate path leaves the pass valid (`src` is the only root this gate declares).
          yield* repo.write('plans/notes.md', 'other notes\n')
          const fourth = yield* Gates.runGate({ gate: probe, cwd: repo.root, cache: repo.context })
          assert.match(fourth.detail, /^cached /u, 'a file outside the gate paths cannot invalidate it')
          assert.strictEqual(yield* repo.runsOf('probe'), 2)
        }),
      ).pipe(Effect.provide(layer)),
    30_000,
  )

  it.effect(
    'drops a lint pass when only the rule set moved',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const repo = yield* scenario
          const lint = Gates.gateList({ regen: true, budgetRange: { base: 'a'.repeat(40), tip: 'b'.repeat(40) } }).find(candidate => candidate.name === 'lint')
          assert.isDefined(lint)
          if (lint === undefined) return
          // The real declaration, with the fixture's marker for an effect: what an edit to the rule set does to lint.
          const gate: Gate = { ...lint, command: repo.gate('lint').command }
          yield* repo.write('.oxlintrc.json', '{}\n')
          yield* repo.write('src/a.ts', 'export const a = 3\n')
          yield* git(repo.root, ['add', '.'])
          yield* git(repo.root, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'rule'])
          assert.isTrue((yield* Gates.runGate({ gate, cwd: repo.root, cache: repo.context })).ok)
          assert.match((yield* Gates.runGate({ gate, cwd: repo.root, cache: repo.context })).detail, /^cached /u)
          // One rule enabled, no source touched: the pass lint earned does not describe this rule set.
          yield* repo.write('.oxlintrc.json', '{ "rules": { "no-console": "error" } }\n')
          const after = yield* Gates.runGate({ gate, cwd: repo.root, cache: repo.context })
          assert.isFalse(after.detail.startsWith('cached'), 'a land that only enables a lint rule must run lint again')
          assert.strictEqual(yield* repo.runsOf('lint'), 2)
        }),
      ).pipe(Effect.provide(layer)),
    30_000,
  )

  it.effect(
    'never serves a failure and never counts a pass no trusted key signed',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const repo = yield* scenario
          const failing = repo.gate('red', 3)
          assert.isFalse((yield* Gates.runGate({ gate: failing, cwd: repo.root, cache: repo.context })).ok)
          const again = yield* Gates.runGate({ gate: failing, cwd: repo.root, cache: repo.context })
          assert.isFalse(again.ok, 'a failure is never stored')
          assert.isFalse(again.detail.startsWith('cached'))
          assert.strictEqual(yield* repo.runsOf('red'), 2)
          // The same store, read without a trusted key: an entry nobody enrolled proves nothing to a gate.
          const green = repo.gate('green')
          assert.isTrue((yield* Gates.runGate({ gate: green, cwd: repo.root, cache: repo.context })).ok)
          const stranger = yield* Gates.runGate({ gate: green, cwd: repo.root, cache: { ...repo.context, trusted: { keys: [] } } })
          assert.isFalse(stranger.detail.startsWith('cached'), 'a gate counts only a pass a listed key signed')
          assert.strictEqual(yield* repo.runsOf('green'), 2)
        }),
      ).pipe(Effect.provide(layer)),
    30_000,
  )
})

describe('a pass belongs to one OS and architecture', () => {
  it.effect(
    'keys the platform and the architecture, so a linux pass is no pass on darwin',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const repo = yield* scenario
          const probe = repo.gate('probe')
          const tree = yield* readTree(repo.root)
          const host = yield* Host
          const keyOn = (platform: string, arch: string) =>
            Effect.map(gateKey({ gate: probe, tree, context: repo.context }).pipe(Effect.provideService(Host, { ...host, platform, arch })), Option.getOrThrow)
          const linux = yield* keyOn('linux', 'x64')
          assert.strictEqual((yield* keyOn('linux', 'x64')).key, linux.key, 'the same machine gives the same key')
          assert.notStrictEqual((yield* keyOn('darwin', 'arm64')).key, linux.key, 'a pass on another OS and architecture cannot count')
          assert.notStrictEqual((yield* keyOn('linux', 'arm64')).key, linux.key, 'the architecture is part of the key too')
        }),
      ).pipe(Effect.provide(layer)),
    20_000,
  )
})

describe('openCache', () => {
  it.effect(
    'reads the same NOTRECODE_CACHE_* variables a developer sets for tooling/cache, and reads them in signed trust',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const host = yield* Host
          const dir = yield* fs.makeTempDirectoryScoped()
          const cache = yield* openCache({ cwd: '.' }).pipe(
            Effect.provideService(Host, {
              ...host,
              env: Effect.succeed({
                HOME: '/home/dev',
                NOTRECODE_CACHE_DIR: dir,
                NOTRECODE_CACHE_URL: 'https://cache.example',
                NOTRECODE_CACHE_TOKEN: 'token',
              }),
            }),
          )
          assert.isTrue(Option.isSome(cache), 'the checkout lists an enrolled key, so a gate can trust it')
          if (Option.isNone(cache)) return
          assert.strictEqual(cache.value.trust, 'signed', 'a gate never trusts an entry a machine wrote for itself')
          assert.deepStrictEqual(
            cache.value.stores.map(store => store.name),
            [`local:${dir}`, 'http:https://cache.example'],
            'the local directory is read first, then the remote this machine was pointed at',
          )
          assert.isUndefined(cache.value.signer, 'no key file and no CI seed means this machine signs nothing')
        }),
      ).pipe(Effect.provide(layer)),
    20_000,
  )
})

describe('a gate declares the repository configuration it reads', () => {
  const declared = () => Gates.gateList({ regen: true, budgetRange: { base: 'a'.repeat(40), tip: 'b'.repeat(40) } })
  const gateRoots = (gates: ReadonlyArray<Gate>, name: string) => {
    const gate = gates.find(candidate => candidate.name === name)
    return gate === undefined ? [] : (gateTask(gate)?.roots ?? [])
  }

  it.effect('roots every keyed gate in the workspace manifest, the workspace layout and the Node pin', () =>
    Effect.sync(() => {
      for (const regen of [true, false]) {
        const gates = Gates.gateList({ regen, budgetRange: { base: 'a'.repeat(40), tip: 'b'.repeat(40) } })
        const keyed = gates.filter(gate => gateTask(gate) !== undefined)
        assert.isAtLeast(keyed.length, 6, 'the declaration under test is every gate a key can be computed for')
        for (const gate of keyed) {
          const roots = gateTask(gate)?.roots ?? []
          for (const file of ['package.json', 'pnpm-workspace.yaml', '.node-version']) {
            assert.include(roots, file, `${gate.name} reads ${file}`)
          }
        }
      }
      const gates = declared()
      // The rule set and the unused-code config decide what `lint` finds; no other gate reads either.
      assert.include(gateRoots(gates, 'lint'), '.oxlintrc.json')
      assert.include(gateRoots(gates, 'lint'), 'knip.jsonc')
      assert.notInclude(gateRoots(gates, 'fmt'), '.oxlintrc.json')
      assert.notInclude(gateRoots(gates, 'fmt'), 'knip.jsonc')
      assert.notInclude(gateRoots(gates, 'typecheck'), '.oxlintrc.json')
      // The formatter's own configuration decides what `fmt` reports, and only `fmt` reads it.
      assert.include(gateRoots(gates, 'fmt'), '.oxfmtrc.json')
      assert.notInclude(gateRoots(gates, 'lint'), '.oxfmtrc.json')
      assert.notInclude(gateRoots(gates, 'typecheck'), '.oxfmtrc.json')
    }),
  )

  it.effect('earns a gate again when the base moved only the configuration it reads', () =>
    Effect.sync(() => {
      const gates = declared()
      const previous = gates.map(gate => ({ name: gate.name, ok: true, millis: 1_000, detail: '' }))
      const rerun = (movedPath: string) => Gates.reusable({ previous, movedPaths: [movedPath], declared: gates }).rerun
      // A land that only enables a lint rule or drops a knip ignore must not reuse the lint result it just invalidated.
      assert.deepStrictEqual(rerun('.oxlintrc.json'), ['lint'])
      assert.deepStrictEqual(rerun('knip.jsonc'), ['lint'])
      assert.deepStrictEqual(rerun('.oxfmtrc.json'), ['fmt'])
      // The manifest, the workspace layout and the Node pin are inputs of every keyed gate, the ratchet of none.
      for (const file of ['package.json', 'pnpm-workspace.yaml', '.node-version']) {
        assert.deepStrictEqual(rerun(file), ['typecheck', 'lint', 'fmt', 'regen', 'map', 'features', 'obvious'], file)
      }
    }),
  )
})

describe('a read-disabled run', () => {
  it.effect(
    'never serves a pass and still writes back the one it earns',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const repo = yield* scenario
          const probe = repo.gate('probe')
          const off = { ...repo.context, read: false }
          assert.isTrue((yield* Gates.runGate({ gate: probe, cwd: repo.root, cache: off })).ok)
          const again = yield* Gates.runGate({ gate: probe, cwd: repo.root, cache: off })
          assert.isFalse(again.detail.startsWith('cached'), 'a read-disabled run asks the store for nothing')
          assert.strictEqual(yield* repo.runsOf('probe'), 2, 'and runs every gate as a process')
          const on = yield* Gates.runGate({ gate: probe, cwd: repo.root, cache: repo.context })
          assert.match(on.detail, /^cached [0-9a-f]{12} from vibe-linux$/u, 'the pass a read-disabled run earned is still written back')
          assert.strictEqual(yield* repo.runsOf('probe'), 2)
        }),
      ).pipe(Effect.provide(layer)),
    30_000,
  )
})

describe('cacheSummary', () => {
  it.effect('counts the gates a pass carried against every gate the land ran', () =>
    Effect.sync(() => {
      const outcome = (name: string, detail: string) => ({ name, ok: true, millis: 0, detail })
      const mixed = [
        outcome('typecheck', 'cached 0123456789ab from vibe-linux'),
        outcome('lint', 'cached 0123456789ab from emi-wsl'),
        outcome('fmt', ''),
        outcome('tests', '91/91 tests passed'),
      ]
      assert.strictEqual(cacheSummary(mixed), 'cached 2/4 gates')
      assert.strictEqual(cacheSummary([]), 'cached 0/0 gates', 'a land with no gate still says the cache carried nothing')
    }),
  )
})

describe('--no-cache', () => {
  it.effect('forces every gate to run, and is off unless the land asks for it', () =>
    Effect.sync(() => {
      assert.isTrue(Gates.cacheEnabled([]))
      assert.isTrue(Gates.cacheEnabled(['agent-q12', 'tooling/land/test/cache.test.ts']))
      assert.isFalse(Gates.cacheEnabled(['agent-q12', '--no-cache']))
    }),
  )
})
