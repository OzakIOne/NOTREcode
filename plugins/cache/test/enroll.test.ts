import { assert, describe, it } from '@effect/vitest'
import { contribute, defineOperation, definePlugin, type KernelShape, makeKernel } from '@maocode/kernel'
import { toolsExposed, type ToolExposure } from '@maocode/mcp/contracts'
import { kebab } from '@maocode/runtime-contracts/kebab'
import { renderOutput } from '@maocode/runtime-contracts/render'
import { Effect, Layer, Redacted, Schema } from 'effect'
import { cacheEnroll } from '../src/enroll.ts'
import { cachePlugin } from '../src/index.ts'
import { database } from './harness.ts'

/**
 * `mao cache enroll`: this machine's own Ed25519 signing key, generated into the secret store as `secret:CACHE_SIGNING`
 * and answered as the `trusted-keys.json` line a reviewer commits. Nothing about a machine's authority changes: the key
 * only signs cache entries, and a gate accepts one only when its public half is listed in that file. The seed never
 * leaves the secret store or appears in an answer.
 *
 * The store below is a real in-memory implementation of the `secrets.set` contract, alias grammar included, so the write
 * path is proven without a keyring. A kernel without it proves the recovery path a machine with no store gets.
 */

const aliasPattern = /^[A-Za-z_][A-Za-z0-9_]*$/u

/** `secret:ALIAS` already stored: the real contract's own refusal, so the no-record path is proven as a machine meets it. */
class SecretExists extends Schema.TaggedError<SecretExists>()('SecretExists', {
  alias: Schema.String,
  store: Schema.String,
  message: Schema.String,
  hint: Schema.String,
}) {}

/** The real `secrets.set` contract, implemented by a fixture store so enrollment needs no OS keychain. */
const secretsSet = defineOperation({
  id: 'secrets.set',
  kind: 'mutation',
  input: Schema.Struct({
    value: Schema.RedactedFromValue(Schema.String),
    alias: Schema.optionalKey(Schema.String.check(Schema.isPattern(aliasPattern))),
    for: Schema.optionalKey(Schema.String),
    replace: Schema.optionalKey(Schema.Literal(true)),
  }),
  output: Schema.Struct({ alias: Schema.String, reference: Schema.String, store: Schema.String, location: Schema.String }),
  error: SecretExists,
})

/** One store per test: the aliases it holds, and every value written, in order. */
const secretStore = (options?: { readonly held?: Readonly<Record<string, string>> }) => {
  const held = new Map(Object.entries(options?.held ?? {}))
  const written: Array<string> = []
  const plugin = definePlugin({
    id: 'secret-store-fixture',
    version: '1.0.0',
    operations: [secretsSet],
    setup: Effect.succeed([
      contribute(secretsSet).impl({
        name: 'fixture',
        strength: 'default',
        run: input => {
          const alias = input.alias ?? 'FIXTURE_API_KEY'
          if (held.has(alias) && input.replace !== true)
            return Effect.fail(
              new SecretExists({ alias, store: 'fixture', message: `${alias} is already stored in fixture`, hint: 'Pass `replace: true` to overwrite it.' }),
            )
          return Effect.sync(() => {
            const value = Redacted.value(input.value)
            held.set(alias, value)
            written.push(value)
            return { alias, reference: `secret:${alias}`, store: 'fixture', location: 'memory' }
          })
        },
      }),
    ]),
  })
  return { plugin, held, written }
}

/** A base implementation of `tools.exposed`, so the entries the plugin marks are read without the MCP plugin. */
const exposureBase = definePlugin({
  id: 'cache-exposure-base',
  version: '1.0.0',
  operations: [toolsExposed],
  setup: Effect.succeed([contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })]),
})

/** One kernel over a fresh database; the layer is built once and handed over, as the other cache tests do. */
const boot = (options?: { readonly store?: boolean; readonly held?: Readonly<Record<string, string>> }) =>
  Effect.gen(function* () {
    const services = yield* Layer.build(database)
    const fixture = secretStore(options?.held === undefined ? {} : { held: options.held })
    const kernel = yield* makeKernel([exposureBase, cachePlugin(), ...(options?.store === false ? [] : [fixture.plugin])]).pipe(Effect.provideContext(services))
    return { kernel, held: fixture.held, written: fixture.written }
  })

const exposedTools = (kernel: KernelShape) =>
  kernel.invoke(toolsExposed, {}).pipe(Effect.map(exposed => exposed.filter((entry): entry is ToolExposure => entry._tag === 'Tool')))

/** The stored value is a signer file: the document `tooling/cache` reads from `NOTRECODE_CACHE_SIGNER_FILE` too. */
const signerFile = (value: string | undefined) =>
  Schema.decodeUnknownSync(
    Schema.fromJsonString(
      Schema.Struct({
        version: Schema.Literal(1),
        name: Schema.String,
        seed: Schema.String.check(Schema.isNonEmpty()),
        publicKey: Schema.String.check(Schema.isNonEmpty()),
      }),
    ),
  )(value ?? '')

/** What one enrollment answers, as the operation declares it. */
type Enrollment = typeof cacheEnroll.output.Type

/** The refusal, asserted to be this operation's own typed one instead of a kernel resolution error. */
const refusal = (error: { readonly _tag: string; readonly message?: string | undefined; readonly hint?: string | undefined }) =>
  error._tag === 'CacheEnrollFailure' ? error : assert.fail(`expected a cache enrollment refusal, got ${error._tag}`)

describe('mao cache enroll', () => {
  it.effect('reaches every channel as `mao cache enroll`, with the machine name as its argument', () =>
    Effect.gen(function* () {
      const { kernel } = yield* boot()
      const exposed = yield* exposedTools(kernel)
      const entry = exposed.find(each => each.operation === cacheEnroll.id)
      // The Red this fixes: `cache.enroll` was in no exposure group, so a machine had no command to enroll with and the
      // owner had to run the tooling keygen by hand and paste a seed into CI.
      assert.isDefined(entry, `${cacheEnroll.id} reaches no channel: \`mao cache enroll\` is an unknown command`)
      if (entry === undefined) return
      assert.deepStrictEqual(entry.cli?.path, ['cache', 'enroll'])
      assert.deepStrictEqual(entry.cli?.positional, ['name'], 'the machine name is the argument, so enrolling is one command')
      assert.strictEqual(
        (entry.cli?.path ?? []).map(kebab).join(' '),
        cacheEnroll.id.split('.').map(kebab).join(' '),
        'a generated command is spelled from its id',
      )
      assert.isDefined(entry.render, 'the answer is the line to commit, not a JSON dump')
    }).pipe(Effect.scoped),
  )

  it.effect('generates one key into secret:CACHE_SIGNING, prints the line a reviewer commits, and reuses it on a second call', () =>
    Effect.gen(function* () {
      const { kernel, held, written } = yield* boot()
      const enrolled = yield* kernel.invoke(cacheEnroll, { name: 'vibe-linux' })
      assert.isTrue(enrolled.created, 'a fresh installation has no key yet, so the first call creates one')
      assert.strictEqual(enrolled.name, 'vibe-linux')
      assert.strictEqual(enrolled.reference, 'secret:CACHE_SIGNING')
      const stored = signerFile(held.get('CACHE_SIGNING'))
      assert.strictEqual(stored.version, 1)
      assert.strictEqual(stored.name, 'vibe-linux', 'the name is inside the stored key: a signature carries it')
      assert.strictEqual(stored.publicKey, enrolled.publicKey, 'the stored key holds the public half that was printed')
      assert.notInclude(JSON.stringify(enrolled), stored.seed, 'the seed never comes back out of the secret store')

      assert.strictEqual(
        enrolled.line,
        JSON.stringify({ name: 'vibe-linux', publicKey: enrolled.publicKey }),
        'the printed line is the trusted-keys.json entry, one line, no indentation',
      )
      assert.deepStrictEqual(
        Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ name: Schema.String, publicKey: Schema.String })))(enrolled.line),
        { name: 'vibe-linux', publicKey: enrolled.publicKey },
        'and it parses as it prints',
      )

      const reused = yield* kernel.invoke(cacheEnroll, { name: 'vibe-linux' })
      assert.isFalse(reused.created, 'a machine that already enrolled has one key, not a new one per call')
      assert.strictEqual(reused.publicKey, enrolled.publicKey, 'the same public half is printed again, so a committed line stays true')
      assert.strictEqual(reused.line, enrolled.line)
      assert.lengthOf(written, 1, 'a second call writes no key: rotating one is an explicit removal, not a re-enroll')
      assert.lengthOf([...held.keys()], 1)
    }).pipe(Effect.scoped),
  )

  it.effect('rotates only on the explicit opt-in, replacing the stored key and the public half in the same call', () =>
    Effect.gen(function* () {
      const { kernel, held, written } = yield* boot()
      const enrolled = yield* kernel.invoke(cacheEnroll, { name: 'vibe-linux' })
      const rotated = yield* kernel.invoke(cacheEnroll, { name: 'vibe-linux', rotate: true })
      assert.isTrue(rotated.created, 'a rotation makes a new key: that is what renewing a leaked one means')
      assert.notStrictEqual(rotated.publicKey, enrolled.publicKey, 'the committed line changes, so the old one must be dropped in the same commit')
      assert.strictEqual(signerFile(held.get('CACHE_SIGNING')).publicKey, rotated.publicKey, 'the store holds the new key, not a second one beside it')
      assert.lengthOf(written, 2)
      assert.lengthOf([...held.keys()], 1, 'one alias, replaced: the old key is not kept where a gate could still trust it')
      const reused = yield* kernel.invoke(cacheEnroll, { name: 'vibe-linux' })
      assert.strictEqual(reused.publicKey, rotated.publicKey, 'and the record follows, so the next call reprints the new line')
      assert.strictEqual(reused.line, rotated.line)
    }).pipe(Effect.scoped),
  )

  it.effect('tells a machine with no secret store which command gives it one, instead of failing bare', () =>
    Effect.gen(function* () {
      const { kernel } = yield* boot({ store: false })
      const failed = refusal(yield* Effect.flip(kernel.invoke(cacheEnroll, { name: 'vibe-linux' })))
      assert.include(failed.hint, 'mao plugins enable secret-stores', 'the recovery path is the command that enables a store')
      assert.notInclude(failed.message, 'secrets.set', 'a resolution error is turned into an answer, not forwarded')
    }).pipe(Effect.scoped),
  )

  it.effect('refuses a key it cannot reprint, and names the removal that lets the machine enroll again', () =>
    Effect.gen(function* () {
      // A key stored with no record of its public half: the machine can sign, but no gate could ever accept the entry.
      const { kernel } = yield* boot({ held: { CACHE_SIGNING: '{"version":1,"name":"vibe-linux","seed":"c2VlZA==","publicKey":"cHVi"}' } })
      const failed = refusal(yield* Effect.flip(kernel.invoke(cacheEnroll, { name: 'vibe-linux' })))
      assert.include(failed.hint, 'mao secrets remove CACHE_SIGNING', 'the fix names the alias to remove, not a JSON edit')
      assert.notInclude(failed.message, 'c2VlZA==', 'the stored value never appears in the refusal')
    }).pipe(Effect.scoped),
  )

  it.effect('keeps the enrolled name: another machine name is refused instead of silently replacing the key', () =>
    Effect.gen(function* () {
      const { kernel } = yield* boot()
      yield* kernel.invoke(cacheEnroll, { name: 'vibe-linux' })
      const failed = refusal(yield* Effect.flip(kernel.invoke(cacheEnroll, { name: 'other-box' })))
      assert.include(failed.message, 'vibe-linux', 'the refusal names the key this installation already enrolled')
      assert.include(failed.hint, 'trusted-keys.json', 'and the file whose committed name would otherwise stop matching')
    }).pipe(Effect.scoped),
  )

  it.effect('renders the line and what to do with it, so the CLI answer is the commit, not a JSON dump', () =>
    Effect.gen(function* () {
      const { kernel, held } = yield* boot()
      const exposed = yield* exposedTools(kernel)
      const spec = exposed.find(each => each.operation === cacheEnroll.id)?.render
      if (spec === undefined) return assert.fail('cache.enroll declares no render')
      const enrolled = yield* kernel.invoke(cacheEnroll, { name: 'vibe-linux' })
      const render = (output: Enrollment) => (renderOutput({ spec, output })?.lines ?? []).map(rendered => rendered.text).join('\n')
      const text = render(enrolled)
      assert.include(text, enrolled.line, 'the parseable line is printed')
      assert.include(text, 'trusted-keys.json', 'and the file it belongs in')
      assert.include(text, 'secret:CACHE_SIGNING', 'plus the alias the key is stored under, so a server can point at the same key')
      assert.include(text, 'generated', 'a first enrollment says it made the key')
      assert.notInclude(text, signerFile(held.get('CACHE_SIGNING')).seed, 'nothing prints the seed')
      const reused = yield* kernel.invoke(cacheEnroll, { name: 'vibe-linux' })
      assert.include(render(reused), 'reused', 'a second call says it reused the enrolled key, so a script reads what happened')
    }).pipe(Effect.scoped),
  )
})
