import { Participants } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { migrate, type Migration } from '@notrecode/storage'
import { Clock, Effect, Layer, Option, Schema } from 'effect'
import { SecureRandom, Signature } from 'effect/crypto'
import { SqlClient } from 'effect/sql'

/**
 * Enrolling a machine as a *writer* of the shared result cache, in one command: `notre cache enroll <machine>` generates an
 * Ed25519 key into this installation's secret store and prints the `trusted-keys.json` line a reviewer commits.
 *
 * Why the key is per machine and not the owner's: an entry is accepted by a gate only when the key that signed it is
 * listed in `tooling/cache/trusted-keys.json`, so a leaked write token can fill the cache but cannot plant a green, and a
 * worker never holds the owner credential. Enrolment stays a commit, and revocation is a commit removing the line.
 * Rotation is the same command with `--replace`, so the one call that makes a new key also records its public half, and the
 * commit that adds the new line drops the old one.
 *
 * The seed lives in the secret store under `secret:CACHE_SIGNING` (a `secret:` alias is letters, digits and underscores,
 * so the reference cannot be spelled `cache-signing`), stored as the signer-file JSON `tooling/cache` already reads, so a
 * server or a CI job can be pointed at the same document through `NOTRECODE_CACHE_SIGNER_FILE`,
 * `NOTRECODE_CACHE_SIGNER` + `NOTRECODE_CACHE_SIGNING_KEY`. Only the public half is ever answered.
 *
 * The public half is also recorded in this installation's own table: a secret store answers a value only to the runtime's
 * resolution chain (`secrets.lookup` refuses to encode one), so reprinting the line on a second call needs a record the
 * plugin may read. That record is public data, one row, and it is what makes a second `notre cache enroll` idempotent.
 */

/** The `secret:ALIAS` this installation's signing key lives under: only the public half is ever printed. */
const signingKeyAlias = 'CACHE_SIGNING'
const signingKeyReference = `secret:${signingKeyAlias}`

/** A machine's name as `trusted-keys.json` lists it: lowercase, the form the tooling's signer files already use. */
const machineName = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9._-]{0,63}$/u, { message: 'a machine name is lowercase letters, digits, dot, dash and underscore, at most 64 characters' }),
)

/** The stored value: exactly the signer file `tooling/cache` reads, so one key serves the CLI, a server and a CI job. */
const SigningKey = Schema.Struct({
  version: Schema.Literal(1),
  name: machineName,
  /** Base64 of the 32-byte Ed25519 seed. A secret: it never leaves the store. */
  seed: Schema.String.check(Schema.isNonEmpty()),
  publicKey: Schema.String.check(Schema.isNonEmpty()),
})

class CacheEnrollFailure extends Schema.TaggedError<CacheEnrollFailure>()('CacheEnrollFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** What one enrollment answers: the line to commit, and whether this call made the key or found it. */
const CacheEnrollment = Schema.Struct({
  name: machineName,
  publicKey: Schema.String,
  /** `{ "name": …, "publicKey": … }` on one line: the element to add to `trusted-keys.json`'s `keys`. */
  line: Schema.String,
  reference: Schema.Literal(signingKeyReference),
  /** `true` when this call generated the key, `false` when it printed the one already enrolled. */
  created: Schema.Boolean,
})
type CacheEnrollment = typeof CacheEnrollment.Type

export const cacheEnroll = defineOperation({
  id: 'cache.enroll',
  kind: 'mutation',
  asksAs: 'lets this machine write the shared cache',
  description:
    'Enrol this machine as a writer of the shared result cache: generate its own Ed25519 key into this installation’s secret store as `secret:CACHE_SIGNING` (or reuse the key already enrolled, or replace it with `--rotate`) and answer the `trusted-keys.json` line to commit. Only that public line is ever answered; the seed stays in the store. Runs only when the user asked.',
  input: Schema.Struct({
    name: machineName,
    // A plain boolean, not the `Literal(true)` a destructive operation uses as its `--yes` opt-in: the CLI reserves that
    // shape for confirmation, and a preview of enroll would have to generate and store a key to answer anything.
    rotate: Schema.optionalKey(
      Schema.Boolean.annotate({ description: 'Replace the key this installation enrolled (`--rotate`). Omitted: the key already enrolled is reused.' }),
    ),
  }),
  output: CacheEnrollment,
  error: CacheEnrollFailure,
})

/** The one row an installation holds: the public half of the key that is currently enrolled. */
const enrollMigrations: ReadonlyArray<Migration> = [
  {
    id: '002-cache-signing-keys',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        sql`CREATE TABLE IF NOT EXISTS cache_signing_keys (
          alias TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          public_key TEXT NOT NULL,
          created_at INTEGER NOT NULL
        )`,
      ),
    ),
  },
]

const RecordRow = Schema.Struct({ name: Schema.String, public_key: Schema.String })
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(RecordRow))

/** What a store or the kernel said, as the store's own encoded failure: the value in a message is never printed. */
const StoreRefusal = Schema.Struct({ _tag: Schema.String, message: Schema.optionalKey(Schema.String) })
const refusalOf = (error: unknown) => Option.getOrUndefined(Schema.decodeUnknownOption(StoreRefusal)(error))

const noStore = () =>
  new CacheEnrollFailure({
    message: 'this installation has no secret store loaded, so a signing key has nowhere to live',
    hint: 'Enable the store with `notre plugins enable secret-stores` (it registers the plain file store on every platform), then run `notre cache enroll <machine>` again.',
  })

/** A refusal from `secrets.set`, as this operation's answer: the recovery path, never the value. */
const storeRefusal = (error: { readonly _tag: string; readonly error?: unknown }) => {
  const inner = refusalOf(error.error)
  if (inner?._tag === 'SecretExists')
    return new CacheEnrollFailure({
      message: `${signingKeyReference} already holds a signing key, and this installation has no record of its public half, so the line a gate needs cannot be reprinted`,
      hint: `Remove the key with \`notre secrets remove ${signingKeyAlias} --yes\` and run \`notre cache enroll <machine>\` again, then commit the new line to tooling/cache/trusted-keys.json and remove the old one in the same commit.`,
    })
  return new CacheEnrollFailure({
    message: `the signing key could not be stored: ${inner?.message ?? error._tag}`,
    hint: 'Run `notre secrets backends` to see which store is ready and the one command that makes one usable, then enroll again.',
  })
}

/** Why the kernel answered no `secrets.set` at all: a build without the secret-stores plugin. */
const isResolution = (error: { readonly _tag: string }) => error._tag === 'ResolutionError'

const cryptoLayer = Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto))

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))

/** A key pair for this machine: the seed stays in the store, the public half is what a commit enrols. */
const generateKeyPair = Effect.gen(function* () {
  const service = yield* Signature.Signature
  const pair = yield* service.generateKeyPair(Signature.ed25519)

  return { seed: toBase64(yield* Signature.toBytes(pair.privateKey)), publicKey: toBase64(yield* Signature.toBytes(pair.publicKey)) }
}).pipe(
  Effect.provide(cryptoLayer),
  Effect.mapError(
    cause =>
      new CacheEnrollFailure({
        message: `this runtime cannot generate an Ed25519 key: ${cause.message}`,
        hint: 'Run `notre cache enroll <machine>` on a machine whose WebCrypto has Ed25519 (Node 20+, workerd, every current browser), or sign with `tooling/cache` and point a gate at keys committed there.',
      }),
  ),
)

const enrollmentOf = (record: { readonly name: string; readonly publicKey: string }, created: boolean): CacheEnrollment => ({
  name: record.name,
  publicKey: record.publicKey,
  line: JSON.stringify({ name: record.name, publicKey: record.publicKey }),
  reference: signingKeyReference,
  created,
})

/**
 * The enrollment, bound to this installation's database: one row says which key is enrolled, and the secret store holds
 * the key itself. Runs in the plugin's setup so the migration lands with the plugin's own.
 */
export const makeEnroller = Effect.fn('enroller make')(function* (options: { readonly sql: SqlClient.SqlClient }) {
  yield* migrate({ plugin: 'cache', migrations: enrollMigrations })
  const sql = options.sql

  const record = sql`SELECT name, public_key FROM cache_signing_keys WHERE alias = ${signingKeyAlias}`.pipe(
    Effect.flatMap(decodeRows),
    Effect.map(rows => rows[0]),
    Effect.mapError(
      cause =>
        new CacheEnrollFailure({
          message: `this installation's enrolled key could not be read: ${cause.message}`,
          hint: 'Check that the SQLite database is readable and not locked by another process, then retry; the stored key is unchanged.',
        }),
    ),
  )

  const enroll = (input: { readonly name: string; readonly rotate?: boolean | undefined }) =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      // A rotation ignores the record on purpose: the new key replaces the old one in the store and in the row, in one
      // call, and the two lines a reviewer commits (the new one added, the old one dropped) belong to one commit.
      const enrolled = input.rotate === true ? undefined : yield* record
      if (enrolled !== undefined) {
        // The name is inside the stored key (a signature carries it), so a different one cannot be enrolled over it:
        // that would leave the committed line naming a key this machine no longer signs with.
        if (enrolled.name !== input.name)
          return yield* new CacheEnrollFailure({
            message: `${signingKeyReference} holds the signing key of ${enrolled.name}, and this machine was named ${input.name}`,
            hint: `Enrol under the name already committed to tooling/cache/trusted-keys.json (\`notre cache enroll ${enrolled.name}\`), or remove ${signingKeyReference} with \`notre secrets remove ${signingKeyAlias} --yes\` and enroll the new name in its own commit.`,
          })
        return enrollmentOf({ name: enrolled.name, publicKey: enrolled.public_key }, false)
      }
      const generated = yield* generateKeyPair
      const stored = yield* Schema.encodeEffect(Schema.fromJsonString(SigningKey))({ version: 1, name: input.name, ...generated }).pipe(
        Effect.mapError(
          cause =>
            new CacheEnrollFailure({
              message: `the generated key could not be written as a signer file: ${cause.message}`,
              hint: 'Report this: the key shape and its schema disagree, so nothing was stored and no line was printed.',
            }),
        ),
      )
      const setInput = input.rotate === true ? { value: stored, alias: signingKeyAlias, replace: true } : { value: stored, alias: signingKeyAlias }
      yield* Participants.asPartOf('cache')(kernel.invokeEncoded('secrets.set', setInput)).pipe(
        Effect.asVoid,
        Effect.catch(error => Effect.fail(isResolution(error) ? noStore() : storeRefusal(error))),
      )
      const createdAt = yield* Clock.currentTimeMillis
      yield* sql`INSERT INTO cache_signing_keys (alias, name, public_key, created_at)
          VALUES (${signingKeyAlias}, ${input.name}, ${generated.publicKey}, ${createdAt})
          ON CONFLICT (alias) DO UPDATE SET name = excluded.name, public_key = excluded.public_key, created_at = excluded.created_at`.pipe(
        Effect.mapError(
          cause =>
            new CacheEnrollFailure({
              message: `the signing key was stored as ${signingKeyReference} but its public half could not be recorded: ${cause.message}`,
              hint: `Run \`notre cache enroll ${input.name}\` again once the SQLite database is writable; if it reports the key already stored, \`notre secrets remove ${signingKeyAlias} --yes\` clears it.`,
            }),
        ),
      )

      return enrollmentOf({ name: input.name, publicKey: generated.publicKey }, true)
    })

  return { enroll }
})
