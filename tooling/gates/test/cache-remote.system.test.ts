import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Option, Path, Schema } from 'effect'
import { Digest, SecureRandom, Signature } from 'effect/crypto'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { type CacheContext } from '../../cache/cache.ts'
import { readTree } from '../../cache/inputs.ts'
import { enrollKey, generateMachineKey, readSignerFile, signerOf, trustedKeysJson, writeSignerFile } from '../../cache/keys.ts'
import { type Signer, Stores, TrustedKeys } from '../../cache/store.ts'
import { passFor } from '../cache.ts'
import { type Gate, type GateOutcome, Gates } from '../gates.ts'

/**
 * Two machines, one store: what one land earned, the next land reuses, because the store is shared and both signing keys
 * are enrolled in one `trusted-keys.json`. Every "machine" is this host — one home per machine, its own key file written
 * 0600 there and read back the way `openCache` reads it, and both pointed at the same local-directory store, which is the
 * "remote" here (the wire API of `tooling/cache/store.ts` is the same one an R2 bucket or `notre serve` speaks, so no
 * network is needed to prove the behaviour). A marker file *outside* the tree counts the lines a gate's own process wrote,
 * so "B did not run typecheck" is a fact about a process, not a line this tool printed about itself.
 *
 * The contexts are built from `tooling/cache/keys.ts` rather than from `openCache`, because `openCache` reads the
 * committed `tooling/cache/trusted-keys.json` by a path relative to this checkout: a scratch fleet's fixture cannot
 * replace it. Everything below the key file (signing, lookup, trust, the platform in the key) is the product's own code.
 */

const layer = Layer.mergeAll(NodeServices.layer, Digest.layerWebCrypto, Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto)))

const { localStore } = Stores

/** The fixture `trusted-keys.json` as a land reads it: the same file, decoded by the same Schema. */
const decodeTrusted = Schema.decodeUnknownSync(Schema.fromJsonString(TrustedKeys))

const git = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(ChildProcess.make('git', [...args], { cwd, stdin: 'ignore' }))
      return yield* handle.exitCode
    }),
  )

const lines = (text: string) => text.split('\n').filter(line => line.trim().length > 0)

interface Machine {
  readonly name: string
  readonly publicKey: string
  readonly signer: Signer
}

/** One enrolled machine: a key generated into its own home, read back from the file a land would read. */
const machineWith = (input: { readonly name: string; readonly home: string }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const file = path.join(input.home, '.cache/notrecode/signer.json')
    yield* writeSignerFile({ file, signer: yield* generateMachineKey({ name: input.name }) })
    const stored = yield* readSignerFile(file)

    const signerFile = Option.getOrThrow(stored)
    return { name: signerFile.name, publicKey: signerFile.publicKey, signer: signerOf(signerFile) } satisfies Machine
  })

/** A committed repository, a marker no gate input contains, one shared store and a fixture trust list. */
const scenario = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped()
  yield* fs.writeFileString(path.join(root, 'package.json'), '{}\n')
  yield* fs.makeDirectory(path.join(root, 'src'), { recursive: true })
  yield* fs.writeFileString(path.join(root, 'src/a.ts'), 'export const a = 1\n')
  yield* git(root, ['init', '-q'])
  yield* git(root, ['add', '.'])
  yield* git(root, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'])
  const outside = yield* fs.makeTempDirectoryScoped()
  const marker = path.join(outside, 'runs.txt')
  const store = path.join(outside, 'store')
  const alpha = yield* machineWith({ name: 'vibe-linux-a', home: path.join(outside, 'home-a') })
  const beta = yield* machineWith({ name: 'vibe-linux-b', home: path.join(outside, 'home-b') })
  // One fixture `trusted-keys.json` enrolling both fleet machines, written the way `enroll` writes it, read back as a land reads it.
  const enrolled = [alpha, beta].reduce<TrustedKeys>(
    (trusted, machine) => {
      const step = enrollKey({ trusted, name: machine.name, publicKey: machine.publicKey })
      return 'trusted' in step ? step.trusted : trusted
    },
    { keys: [] },
  )
  const trustedFile = path.join(outside, 'trusted-keys.json')
  yield* fs.writeFileString(trustedFile, trustedKeysJson(enrolled))
  const trusted = decodeTrusted(yield* fs.readFileString(trustedFile))

  /** What `openCache` returns for this machine: the one shared store, `signed` trust, its own signer. */
  const contextOf = (signer: Signer): CacheContext => ({
    cwd: root,
    stores: [localStore(store)],
    trust: 'signed',
    trusted,
    signer,
    environment: {},
    read: true,
  })
  /** A gate whose only effect is one line in the marker, so "it ran" is countable outside the tree it reads. */
  const gate = (name: string, input?: { readonly cache?: 'never' }): Gate => ({
    name,
    command: ['sh', '-c', `echo ${name} >> '${marker}'; exit 0`],
    timeout: '20 seconds',
    hint: 'this fixture gate has nothing to fix',
    paths: ['src'],
    cache: input?.cache,
  })
  /** The three static gates a land asks the cache about, then the tests, which a land always runs. */
  const gates = [gate('typecheck'), gate('lint'), gate('fmt')]
  const tests = gate('tests', { cache: 'never' })
  const landOf = (machine: Machine) => Effect.forEach([...gates, tests], gate => Gates.runGate({ gate, cwd: root, cache: contextOf(machine.signer) }))
  const runsOf = (name: string) =>
    Effect.map(fs.readFileString(marker).pipe(Effect.orElseSucceed(() => '')), text => lines(text).filter(line => line === name).length)
  return { root, alpha, beta, trusted, gates, tests, contextOf, landOf, runsOf, store }
})

describe('a pass another machine earned', () => {
  it.effect(
    'skips typecheck, lint and fmt for the same tree and still runs the tests, and the land counts the hits',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fleet = yield* scenario
          const first = yield* fleet.landOf(fleet.alpha)
          assert.isTrue(first.every(outcome => outcome.ok))
          assert.isTrue(
            first.every(outcome => !outcome.detail.startsWith('cached')),
            'the fleet has no pass for these bytes yet',
          )
          const second = yield* fleet.landOf(fleet.beta)
          const byName = (outcomes: ReadonlyArray<GateOutcome>, name: string) => outcomes.find(outcome => outcome.name === name)
          for (const name of ['typecheck', 'lint', 'fmt']) {
            const outcome = byName(second, name)
            assert.isDefined(outcome)
            assert.match(outcome.detail, /^cached [0-9a-f]{12} from vibe-linux-a$/u, `${name} names the machine whose pass it reused`)
            assert.isTrue(outcome.ok)
          }
          const ran = byName(second, 'tests')
          assert.isDefined(ran)
          assert.isFalse(ran.detail.startsWith('cached'), 'the tests are never served from the cache')
          assert.strictEqual(yield* fleet.runsOf('tests'), 2, 'machine B ran the tests itself')
          assert.strictEqual(yield* fleet.runsOf('typecheck'), 1, 'a cached pass skips the process, not just prints a hit')
          assert.strictEqual(second.filter(outcome => outcome.detail.startsWith('cached ')).length, 3, 'three of the four gates came from the cache')
        }).pipe(Effect.provide(layer)),
      ),
    60_000,
  )
})

describe('a pass nobody enrolled', () => {
  it.effect(
    'is ignored and the gate runs, however signed and however fresh the entry',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fleet = yield* scenario
          // A third machine with a real key that the fixture trust list does not name: it can write, nothing it writes counts.
          const path = yield* Path.Path
          const fs = yield* FileSystem.FileSystem
          const stranger = yield* machineWith({ name: 'vibe-linux-x', home: path.join(yield* fs.makeTempDirectoryScoped(), 'home-x') })
          const strangerRun = yield* Effect.forEach(fleet.gates, gate =>
            Gates.runGate({ gate, cwd: fleet.root, cache: { ...fleet.contextOf(stranger.signer) } }),
          )
          assert.isTrue(strangerRun.every(outcome => !outcome.detail.startsWith('cached')))
          assert.strictEqual(yield* fleet.runsOf('typecheck'), 1, 'the stranger earned its own passes')
          // The store really holds them: a reader that names the stranger's key finds a valid pass for exactly this tree,
          // so what stops machine A is the fixture trust list, not a missing entry.
          const probe = fleet.gates[0] ?? fleet.tests
          const tree = yield* readTree(fleet.root)
          const naming = { ...fleet.contextOf(stranger.signer), trusted: { keys: [{ name: stranger.name, publicKey: stranger.publicKey }] } }
          const named = yield* passFor({ gate: probe, tree, context: naming })
          assert.isTrue(Option.isSome(named), 'the stranger wrote a signed pass for exactly this tree')
          assert.strictEqual(Option.getOrThrow(named).machine, 'vibe-linux-x')
          const unlisted = yield* passFor({ gate: probe, tree, context: fleet.contextOf(fleet.alpha.signer) })
          assert.isTrue(Option.isNone(unlisted), 'the fixture trust list does not name the stranger')
          const enrolledLand = yield* Effect.forEach(fleet.gates, gate => Gates.runGate({ gate, cwd: fleet.root, cache: fleet.contextOf(fleet.alpha.signer) }))
          assert.isTrue(
            enrolledLand.every(outcome => !outcome.detail.startsWith('cached')),
            'an entry no enrolled key signed is no pass for a land',
          )
          assert.strictEqual(yield* fleet.runsOf('typecheck'), 2, 'machine A ran the gate again')
          assert.strictEqual(enrolledLand.length, 3)
        }).pipe(Effect.provide(layer)),
      ),
    60_000,
  )
})
