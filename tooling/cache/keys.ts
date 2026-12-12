/* oxlint-disable antislop/no-export-bag -- one key module: the CLI, the store and the tests share these seven steps, and splitting them would thread a path through every caller. */
import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import { type Signer, Stores, type TrustedKeys } from './store.ts'

/**
 * Per-machine signing keys. Each machine generates one Ed25519 seed with `keygen` and keeps it outside the repository
 * (0600, under the local store's directory by default); the public half is enrolled by a commit to
 * `tooling/cache/trusted-keys.json`, which is reviewed like code. A reader in `--trust signed` mode (a gate) accepts an
 * entry only when a listed key signed exactly these bytes, so a leaked upload token or a compromised bucket cannot plant
 * a green, and a signature cannot be moved from one key to another: the signer's name is inside the signed bytes.
 *
 * Enrolment is a commit, and revocation is a commit removing the key: entries signed by a removed key stop counting at
 * once, everywhere, without touching the entries themselves.
 */

/** One machine's key file: the seed is the secret, so the file is written 0600 and never printed. */
export const SignerFile = Schema.Struct({
  version: Schema.Literal(1),
  /** The machine's name as it appears in `trusted-keys.json` and in an entry's `signer` field. */
  name: Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9._-]{0,63}$/u)),
  /** Base64 of the 32-byte Ed25519 seed. A secret: `enroll` prints only the public half. */
  seed: Schema.String.check(Schema.isMinLength(1)),
  publicKey: Schema.String.check(Schema.isMinLength(1)),
})
export type SignerFile = typeof SignerFile.Type

const decodeSignerFile = Schema.decodeUnknownEffect(Schema.fromJsonString(SignerFile))
const encodeSignerFile = Schema.encodeSync(Schema.fromJsonString(SignerFile))

/** Where a machine's key lives unless `NOTRECODE_CACHE_SIGNER_FILE` says otherwise: beside the local result store. */
export const signerFileOf = (input: { readonly home: string; readonly dir: string; readonly path: Path.Path }) =>
  input.path.join(input.dir === '' ? input.path.join(input.home, '.cache/maocode') : input.dir, 'signer.json')

/** The name a machine uses when it does not pass one: its platform and architecture, which is what a fleet lists. */
export const defaultSignerName = (input: { readonly platform: string; readonly arch: string }) =>
  `${input.platform}-${input.arch}`.toLowerCase().replace(/[^a-z0-9._-]+/gu, '-')

class SignerFileInvalid extends Schema.TaggedError<SignerFileInvalid>()('SignerFileInvalid', {
  file: Schema.String,
  message: Schema.String,
  hint: Schema.String,
}) {}

/** The key this machine already holds, or `None` when it has to generate one first. */
export const readSignerFile = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const text = yield* fs.readFileString(file).pipe(Effect.option)
    if (Option.isNone(text)) return Option.none<SignerFile>()
    const decoded = yield* decodeSignerFile(text.value).pipe(
      Effect.mapError(
        error =>
          new SignerFileInvalid({
            file,
            message: `the signing key file does not decode: ${error.message}`,
            hint: `Regenerate it with \`node tooling/cache/main.ts keygen --name <machine> --write\` and re-enrol the public key; check that no secret value was pasted into a config file.`,
          }),
      ),
    )
    return Option.some(decoded)
  })

/**
 * Writes this machine's key 0600 (owner read/write only), through a temporary file and a rename so a crash never leaves
 * half a key at the path. Overwrites: a key that is lost or suspected leaked is regenerated, and the old public key is
 * removed from `trusted-keys.json` by a commit.
 */
export const writeSignerFile = (input: { readonly file: string; readonly signer: SignerFile }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(path.dirname(input.file), { recursive: true })
    const temporary = `${input.file}.${Math.random().toString(36).slice(2)}.tmp`
    yield* fs.writeFileString(temporary, `${encodeSignerFile(input.signer)}\n`, { mode: 0o600 })
    yield* fs.rename(temporary, input.file)
    return input.file
  })

/** A fresh key for this machine: the seed stays here, the public half is what a commit enrols. */
export const generateMachineKey = (input: { readonly name: string }) =>
  Effect.map(
    Stores.generateSigner(),
    generated => ({ version: 1, name: input.name, seed: generated.seed, publicKey: generated.publicKey }) satisfies SignerFile,
  )

/** The signer a store and an upload use, from the key file: no seed ever passed through a command line or a log. */
export const signerOf = (signer: SignerFile): Signer => Stores.signerFromSeed({ name: signer.name, seed: signer.seed })

export const trustedKeysFile = 'trusted-keys.json'

/**
 * The trusted keys after enrolling this machine's public key, sorted by name. Enrolling a name that is already listed
 * with a different key is refused: rotating a key is an explicit removal plus an addition, so a compromised machine
 * cannot be silently replaced by a new one holding its name.
 */
export const enrollKey = (input: { readonly trusted: TrustedKeys; readonly name: string; readonly publicKey: string }) => {
  const existing = input.trusted.keys.find(key => key.name === input.name)
  if (existing !== undefined && existing.publicKey === input.publicKey) return { trusted: input.trusted, changed: false } as const
  if (existing !== undefined)
    return {
      refused: `trusted-keys.json already lists ${input.name} with a different public key`,
      hint: `Remove the ${input.name} entry in its own commit (that revokes the old key at once), then enrol this one.`,
    } as const
  const keys = [...input.trusted.keys, { name: input.name, publicKey: input.publicKey }].sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  )
  return { trusted: { keys }, changed: true } as const
}

/** `trusted-keys.json` as it is written back: two-space JSON, one key per line block, newline at the end. */
export const trustedKeysJson = (trusted: TrustedKeys) =>
  `${JSON.stringify({ keys: [...trusted.keys].sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0)) }, null, 2)}\n`
