import type { KeyIdentity } from './services.ts'
import { Context, Effect, Layer, Result, Schema } from 'effect'
import { Signature } from 'effect/crypto'
import { Base64Url } from 'effect/encoding'

const base58Alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
/** Multicodec varint for an Ed25519 public key, as did:key prescribes. */
const ed25519Multicodec = [0xed, 0x01]

const encodeBase58 = (bytes: Uint8Array): string => {
  let value = 0n
  for (const byte of bytes) value = value * 256n + BigInt(byte)
  let encoded = ''
  while (value > 0n) {
    encoded = base58Alphabet[Number(value % 58n)] + encoded
    value /= 58n
  }
  for (const byte of bytes) {
    if (byte !== 0) break
    encoded = `1${encoded}`
  }
  return encoded
}

const decodeBase58 = (text: string): Uint8Array | undefined => {
  let value = 0n
  for (const char of text) {
    const digit = base58Alphabet.indexOf(char)
    if (digit < 0) return undefined
    value = value * 58n + BigInt(digit)
  }
  const bytes: Array<number> = []
  while (value > 0n) {
    bytes.unshift(Number(value % 256n))
    value /= 256n
  }
  for (const char of text) {
    if (char !== '1') break
    bytes.unshift(0)
  }
  return Uint8Array.from(bytes)
}

/** Multibase (base58btc, `z` prefix) of the multicodec-tagged raw public key: the self-certifying part of a did:key. */
const multibaseFromRaw = (raw: Uint8Array): string => `z${encodeBase58(Uint8Array.from([...ed25519Multicodec, ...raw]))}`

const didFromMultibase = (multibase: string): string => `did:key:${multibase}`

const multibaseFromDid = (did: string): string | undefined => (did.startsWith('did:key:z') ? did.slice('did:key:'.length) : undefined)

const rawFromMultibase = (multibase: string): Uint8Array | undefined => {
  if (!multibase.startsWith('z')) return undefined
  const bytes = decodeBase58(multibase.slice(1))
  if (!bytes || bytes.length !== 34 || bytes[0] !== ed25519Multicodec[0] || bytes[1] !== ed25519Multicodec[1]) return undefined
  return bytes.slice(2)
}

/** Deterministic JSON: sorted keys at every level, so signer and verifier hash the same bytes on every platform. */
export const canonicalJson = (value: Schema.Json): string => {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value)
      .filter(([, field]) => field !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    return `{${entries.map(([key, field]) => `${JSON.stringify(key)}:${canonicalJson(field)}`).join(',')}}`
  }
  return JSON.stringify(value)
}

const utf8 = new TextEncoder()
const canonicalBytes = (payload: Schema.Json): Uint8Array => utf8.encode(canonicalJson(payload))

export type { KeyIdentity }

export interface VerifyOptions {
  readonly did: string
  readonly payload: Schema.Json
  readonly signature: string
}

const make = Effect.gen(function* () {
  const signature = yield* Signature.Signature

  const identityFromPrivateKey = Effect.fn('identity restore')(function* (privateKey: Signature.PrivateKey<Signature.Ed25519>) {
    const multibase = multibaseFromRaw(yield* Signature.toBytes(yield* signature.publicKeyOf(privateKey)))

    return {
      did: didFromMultibase(multibase),
      multibase,
      seed: yield* Signature.toBytes(privateKey),
      sign: payload => signature.sign(privateKey, canonicalBytes(payload)).pipe(Effect.map(Base64Url.encode), Effect.orDie),
    } satisfies KeyIdentity
  })

  const verify = (options: VerifyOptions): Effect.Effect<boolean> => {
    const multibase = multibaseFromDid(options.did)
    const raw = multibase === undefined ? undefined : rawFromMultibase(multibase)
    const signed = Base64Url.decode(options.signature)
    if (raw === undefined || Result.isFailure(signed)) return Effect.succeed(false)
    return Signature.publicKey(Signature.ed25519, raw).pipe(
      Effect.flatMap(publicKey => signature.verify(publicKey, signed.success, canonicalBytes(options.payload))),
      Effect.orElseSucceed(() => false),
    )
  }

  return KeyIdentities.of({
    generate: signature.generateKeyPair(Signature.ed25519).pipe(
      Effect.flatMap(pair => identityFromPrivateKey(pair.privateKey)),
      Effect.orDie,
    ),
    restore: seed => Signature.privateKey(Signature.ed25519, seed).pipe(Effect.flatMap(identityFromPrivateKey), Effect.orDie),
    verify,
  })
})

/** Self-certifying Ed25519 identities: the did embeds the public key, so verification needs no directory and no network. */
export class KeyIdentities extends Context.Service<
  KeyIdentities,
  {
    readonly generate: Effect.Effect<KeyIdentity>
    readonly restore: (seed: Uint8Array) => Effect.Effect<KeyIdentity>
    readonly verify: (options: VerifyOptions) => Effect.Effect<boolean>
  }
>()('notrecode/runtime/KeyIdentities') {
  static readonly layer = Layer.effect(KeyIdentities, make)
}
