/* oxlint-disable antislop/no-export-bag -- this module is the gates' one cache seam: `gates.ts` keys, looks up, records and opens the store, and its test drives those same steps against a fixture store; folding them into a class would only add a level of nesting between a gate and its key. */
import { Host } from '@notrecode/host'
import { Console, Effect, Layer, Option, Path } from 'effect'
import { Digest, SecureRandom, Signature } from 'effect/crypto'
import { FetchHttpClient } from 'effect/http'
import { type CacheContext, taskKey } from '../cache/cache.ts'
import type { Tree } from '../cache/inputs.ts'
import { readSignerFile, readTrustedKeys, signerFileOf, signerOf } from '../cache/keys.ts'
import { type Entry, Stores, TrustedKeys } from '../cache/store.ts'
import { CacheUrls } from '../cache/urls.ts'
import type { Task } from '../cache/tasks.ts'
import type { Gate } from './gates.ts'

/**
 * The gates' side of the shared result cache: a gate is turned into a cache task, its key is that task's key, and only a
 * pass a key in this machine's trust list signed counts. The store is whatever this machine speaks — its own
 * directory, the R2 Worker in `deploy/` or the coordinator `notre serve` hosts — because the wire API is the same
 * Turborepo one (`tooling/cache/store.ts`). A gate never trusts an entry a machine wrote for itself.
 */

/** The environment a gate reads; `tooling/cache/tasks.ts` declares the same three for the tasks a developer runs. */
const gateEnv = ['NODE_OPTIONS', 'NODE_ENV', 'TZ'] as const

/**
 * A gate as a task a key can be computed for. A gate that declares no input paths reads the whole tree, and one marked
 * `cache: 'never'` is not a function of one tree (`budget-ratchet` compares two commits), so neither has a key and both
 * always run.
 */
export const gateTask = (gate: Gate): Task | undefined =>
  gate.cache === 'never' || gate.paths === undefined || gate.paths.length === 0
    ? undefined
    : { name: `gate ${gate.name}`, command: gate.command, roots: gate.paths, env: gateEnv }

/** What a key needs besides the tree: the two crypto services and an HTTP client a remote store reads through. */
const dependencies = Layer.merge(
  FetchHttpClient.layer,
  Layer.merge(Digest.layerWebCrypto, Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto))),
)

export interface KeyedGate {
  readonly task: Task
  readonly key: string
}

/** The gate's key for this tree, or `None` when the gate has none. The platform and the architecture are in it. */
export const gateKey = (input: { readonly gate: Gate; readonly tree: Tree; readonly context: CacheContext }) =>
  Effect.gen(function* () {
    const task = gateTask(input.gate)
    if (task === undefined) return Option.none<KeyedGate>()
    const keyed = yield* taskKey({ task, tree: input.tree, context: input.context })

    return Option.some({ task, key: keyed.key } satisfies KeyedGate)
  }).pipe(Effect.provide(dependencies))

export interface CachedPass extends KeyedGate {
  /** The machine whose enrolled key signed it: what a land prints after `from`. */
  readonly machine: string
  /** The run that earned it, so a hit can say when. */
  readonly at: string
}

/** A trusted pass for exactly this tree, if one exists. `None` covers both "no key" and "no pass". */
export const passFor = (input: { readonly gate: Gate; readonly tree: Tree; readonly context: CacheContext }) =>
  Effect.gen(function* () {
    const keyed = yield* gateKey(input)
    if (Option.isNone(keyed)) return Option.none<CachedPass>()
    const found = yield* Stores.lookup({
      stores: input.context.stores,
      key: keyed.value.key,
      trust: 'signed',
      trusted: input.context.trusted,
    })

    return Option.map(found, hit => ({ ...keyed.value, machine: hit.entry.signer ?? hit.from, at: hit.entry.at }) satisfies CachedPass)
  }).pipe(Effect.provide(dependencies))

/**
 * Write a fresh pass back, signed with this machine's key. Without a key nothing is written: a gate counts only a
 * signature, so an unsigned entry would be a write no reader can use.
 */
export const recordPass = (input: {
  readonly gate: Gate
  readonly tree: Tree
  readonly context: CacheContext
  readonly millis: number
  readonly log: string
}) =>
  Effect.gen(function* () {
    const keyed = yield* gateKey(input)
    const signer = input.context.signer
    if (Option.isNone(keyed) || signer === undefined) return Option.none<string>()
    const entry: Entry = {
      version: 1,
      key: keyed.value.key,
      task: keyed.value.task.name,
      ok: true,
      millis: input.millis,
      at: new Date().toISOString(),
      log: input.log,
    }
    const signed = yield* Stores.sign({ entry, signer })
    yield* Effect.forEach(input.context.stores, store => store.put(signed), { concurrency: 'unbounded', discard: true })

    return Option.some(keyed.value.key)
  }).pipe(Effect.provide(dependencies))

/** The enrolled keys, or `None` with the one line that says why a gate cannot trust anything here. */
export const readTrusted = (input: { readonly root: string; readonly env: Readonly<Record<string, string | undefined>> }) => {
  const off = (error: { readonly message: string; readonly hint: string }) =>
    Console.error(`gates: result cache off: ${error.message}, so no pass could be trusted; every gate runs. ${error.hint}`).pipe(
      Effect.as(Option.none<TrustedKeys>()),
    )

  return readTrustedKeys(input).pipe(Effect.map(Option.some), Effect.catchTags({ TrustedKeysMissing: off, TrustedKeysInvalid: off }))
}

/**
 * The cache this machine reads and writes, in `signed` trust because a gate is what reads it. It is built from the same
 * `NOTRECODE_CACHE_*` variables `node tooling/cache/main.ts` reads, so one machine configures both once: the endpoints are
 * the ordered list `NOTRECODE_CACHE_URLS` (or one `NOTRECODE_CACHE_URL`, or `NOTRECODE_CACHE_CONFIG`), read from any that
 * answers and written to all of them. `None` when the enrolled keys are unreadable: a land that cannot use the cache still
 * earns every pass, it just never skips one.
 */
export const openCache = Effect.fn('cache open')(function* (input: { readonly cwd: string }) {
  const host = yield* Host
  const path = yield* Path.Path
  const environment = yield* host.env
  const home = environment['HOME'] ?? '.'
  const dir = environment['NOTRECODE_CACHE_DIR'] ?? ''
  const token = environment['NOTRECODE_CACHE_TOKEN'] ?? ''
  const signerFile = environment['NOTRECODE_CACHE_SIGNER_FILE'] ?? signerFileOf({ home, dir, path })
  const stored = yield* readSignerFile(signerFile).pipe(Effect.orElseSucceed(() => Option.none()))
  const seed = environment['NOTRECODE_CACHE_SIGNING_KEY'] ?? ''
  const name = environment['NOTRECODE_CACHE_SIGNER'] ?? ''
  const signer = (seed !== '' && name !== '' ? Stores.signerFromSeed({ name, seed }) : undefined) ?? Option.getOrUndefined(Option.map(stored, signerOf))
  const trusted = yield* readTrusted({ root: input.cwd, env: environment })
  if (Option.isNone(trusted)) return Option.none<CacheContext>()
  const local = dir === '' ? path.join(home, '.cache/notrecode/task-cache') : dir
  const remote = CacheUrls.remoteStores({
    urls: yield* CacheUrls.cacheUrls({ environment }),
    token,
    team: environment['NOTRECODE_CACHE_TEAM'] ?? 'notrecode',
    canWrite: signer !== undefined,
    readTimeoutMs: CacheUrls.readTimeoutOf(environment),
  })

  return Option.some<CacheContext>({
    cwd: input.cwd,
    stores: [Stores.localStore(local), ...remote],
    trust: 'signed',
    trusted: trusted.value,
    signer,
    environment,
    read: true,
  })
})
