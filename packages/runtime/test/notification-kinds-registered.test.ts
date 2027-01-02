import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path, Predicate, Schema } from 'effect'
import { type BuiltinPlugin, distributionBuiltins } from '../src/builtins.ts'
import { installedNotificationKinds, KindDeclarations } from '../src/notification-installation.ts'

/**
 * The center accepts a kind only from the owner the installation registers it under (the kinds each built-in entry
 * declares), so a kind a package declares but nothing registers is refused on every publish (2026-12-18: `drop.received`
 * was; M62: `disk.lowSpace` and `accounts.device-login-waiting`, defined outside the runtime's old list). Every
 * `./notification` export in the workspace is imported, every `NotificationKinds.define` in a source file is read, and
 * each kind either finds must be registered under its own producer.
 */

const Manifest = Schema.Struct({ exports: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)) })
const decodeManifest = Schema.decodeUnknownOption(Schema.fromJsonString(Manifest))
const DeclaredKind = Schema.Struct({ id: Schema.String, producer: Schema.String, definition: Schema.Struct({ id: Schema.String }) })
const decodeKind = Schema.decodeUnknownOption(DeclaredKind)
const decodeEntry = Schema.decodeUnknownOption(Schema.Struct({ kind: Schema.Unknown }))

/** Read side by side: one at a time, the thousands of small files outlast the time limit on a busy host. */
const reads = { concurrency: 32 } as const

const declaredKinds = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = path.resolve(yield* path.fromFileUrl(new URL('../../..', import.meta.url)))
  const manifests = yield* fs.glob('{packages,plugins}/*/package.json', { root })
  assert.isAbove(manifests.length, 50, 'the scan reached the workspace packages')
  const modules = yield* Effect.forEach(
    manifests,
    manifest =>
      Effect.map(fs.readFileString(path.join(root, manifest)), source => {
        const entry = Option.getOrUndefined(Option.flatMap(decodeManifest(source), parsed => Option.fromNullishOr(parsed.exports?.['./notification'])))
        return typeof entry === 'string' ? [path.join(root, path.dirname(manifest), entry)] : []
      }),
    reads,
  )
  const kinds = yield* Effect.forEach(modules.flat(), file =>
    Effect.map(
      Effect.promise(() => import(file)),
      exported =>
        // A kind is exported on its own, inside a registration list (`{ kind, owner }[]`) or both: each is counted once.
        Object.values(exported)
          .flatMap(value =>
            Array.isArray(value)
              ? value.flatMap(entry => [
                  entry,
                  decodeEntry(entry).pipe(
                    Option.map(found => found.kind),
                    Option.getOrUndefined,
                  ),
                ])
              : [value],
          )
          .flatMap(value => Option.toArray(decodeKind(value)).map(kind => ({ id: kind.id, producer: kind.producer, file: path.relative(root, file) }))),
    ),
  )

  return [...new Map(kinds.flat().map(kind => [`${kind.file}:${kind.id}`, kind])).values()]
})

/** `producer: 'x'`, or `producer: someProducer.id` with `const someProducer… = { id: 'x'` in the same file. */
const producerOf = (source: string, field: string): string | undefined => {
  const literal = /^'([^']+)'$/u.exec(field)?.[1]
  if (literal !== undefined) return literal
  const constant = /^([A-Za-z]+)\.id$/u.exec(field)?.[1]
  return constant === undefined ? undefined : new RegExp(`const ${constant}\\b[^=]*=\\s*\\{\\s*id:\\s*'([^']+)'`, 'u').exec(source)?.[1]
}

/**
 * Every `NotificationKinds.define({ id, …, producer })` in a non-test source file, exported or not: a kind written beside
 * its publisher (the disk watcher's) is as much a declared kind as one a `./notification` module exports.
 */
const definedKinds = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = path.resolve(yield* path.fromFileUrl(new URL('../../..', import.meta.url)))
  const files = yield* fs.glob('{packages,plugins}/*/src/**/*.ts', { root })
  const found = yield* Effect.forEach(
    files,
    file =>
      Effect.map(fs.readFileString(path.join(root, file)), source =>
        source
          .split('NotificationKinds.define({')
          .slice(1)
          .flatMap(after => {
            const body = after.slice(0, after.indexOf('\n})'))
            const id = /\bid:\s*'([^']+)'/u.exec(body)?.[1]
            const field = /\bproducer:\s*([^,\n]+)/u.exec(body)?.[1]?.trim()
            const producer = field === undefined ? undefined : producerOf(source, field)
            return id === undefined ? [] : [{ id, producer: producer ?? `unreadable: ${field ?? 'none'}`, file }]
          }),
      ),
    reads,
  )

  return found.flat()
})

const isEntry = (value: unknown): value is BuiltinPlugin =>
  Predicate.hasProperty(value, 'id') &&
  Predicate.isString(value.id) &&
  Predicate.hasProperty(value, 'notificationKinds') &&
  Predicate.isFunction(value.notificationKinds)

/**
 * The entries a host composes beside the distribution (the plugin manager: the CLI, the web server and the SDK each add
 * it) register their kinds the same way, so they count here. Read from the files that declare kinds, not from a package
 * the runtime cannot depend on.
 */
const hostEntries = (distribution: ReadonlyArray<BuiltinPlugin>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = path.resolve(yield* path.fromFileUrl(new URL('../../..', import.meta.url)))
    const shipped = new Set(distribution.map(entry => entry.id))
    const files = yield* fs.glob('plugins/*/src/builtin.ts', { root })
    const declaring = yield* Effect.filter(
      files,
      file => Effect.map(fs.readFileString(path.join(root, file)), source => source.includes('notificationKinds:')),
      reads,
    )
    const modules = yield* Effect.forEach(declaring, file => Effect.promise((): Promise<object> => import(path.join(root, file))), reads)

    return modules
      .flatMap(exported => Object.values(exported))
      .filter(isEntry)
      .filter(entry => !shipped.has(entry.id))
  })

/**
 * Loaded before any case: the first load of every plugin entry takes seconds on a busy host, and a file's imports are
 * outside its tests' time limits where a load inside the first case would spend that case's own.
 */
const { distribution, registered } = await Effect.runPromise(
  Effect.gen(function* () {
    const distribution = yield* distributionBuiltins()
    const catalog = [...distribution, ...(yield* hostEntries(distribution))]
    const kinds = yield* Effect.promise(() => installedNotificationKinds(catalog))

    return { distribution, registered: new Map(kinds.map(entry => [entry.kind.id, entry.owner.id])) }
  }).pipe(Effect.provide(NodeServices.layer)),
)

describe('notification kinds', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect('every kind a package declares is registered with the center under its own producer', () =>
      Effect.gen(function* () {
        const declared = yield* declaredKinds
        assert.isAbove(declared.length, 10, 'the scan found the declared kinds')
        const unregistered = declared
          .filter(kind => registered.get(kind.id) !== kind.producer)
          .map(kind => `${kind.file}: ${kind.id} (producer ${kind.producer})`)
        assert.deepStrictEqual(unregistered, [])
      }),
    )

    it.effect('every kind a source file defines is registered under its own producer, exported or not', () =>
      Effect.gen(function* () {
        const defined = yield* definedKinds
        assert.isAbove(defined.length, 15, 'the scan found the defined kinds')
        const unregistered = defined
          .filter(kind => registered.get(kind.id) !== kind.producer)
          .map(kind => `${kind.file}: ${kind.id} (producer ${kind.producer})`)
        assert.deepStrictEqual(unregistered, [])
      }),
    )

    it.effect('the runtime keeps no list of its own: an installation with no entry declares no kind', () =>
      Effect.gen(function* () {
        assert.deepStrictEqual(yield* Effect.promise(() => installedNotificationKinds([])), [])
      }),
    )

    it.effect('an entry the host drops or replaces to compose its plugin its own way still declares its kinds', () =>
      Effect.gen(function* () {
        const goals = distribution.find(entry => entry.id === 'goals')
        assert.isDefined(goals)
        const hosted = distribution.filter(entry => entry.id !== 'goals')
        const kinds = (entries: ReadonlyArray<(typeof distribution)[number]>) =>
          Effect.promise(() => installedNotificationKinds(entries)).pipe(Effect.map(found => found.map(entry => entry.kind.id)))
        assert.notInclude(yield* kinds(hosted), 'goals.stopped')
        assert.include(yield* kinds(KindDeclarations.declaringEntries({ catalog: hosted, distribution })), 'goals.stopped')
        // A host entry that replaces it without declaring kinds keeps the distribution's; one that declares its own is read once.
        const { notificationKinds: _declared, ...bare } = goals
        assert.include(yield* kinds(KindDeclarations.declaringEntries({ catalog: [...hosted, bare], distribution })), 'goals.stopped')
        const replaced = KindDeclarations.declaringEntries({ catalog: [{ ...goals, notificationKinds: async () => [] }], distribution })
        assert.deepStrictEqual(replaced.filter(entry => entry.id === 'goals').length, 1)
        assert.notInclude(yield* kinds(replaced.filter(entry => entry.id === 'goals')), 'goals.stopped')
      }),
    )
  })
})
