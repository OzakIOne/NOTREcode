const base58Alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

/** Multicodec varint for an Ed25519 public key, as did:key prescribes. */
const ed25519Multicodec = [0xed, 0x01]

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

/**
 * The 32-byte Ed25519 key inside a `did:key`: what iroh calls its endpoint id, so dialing an installation by the did it
 * already publishes adds no second key system (plan §7.2). `did:key` is base58btc over the multicodec-tagged key; this
 * package decodes it because `@notrecode/runtime-contracts/key-identity` produces the encoding but exports no decoder, and the carrier
 * needs no other part of that package to dial.
 */
export const endpointBytesOfDid = (did: string): Uint8Array | undefined => {
  if (!did.startsWith('did:key:z')) return undefined
  const bytes = decodeBase58(did.slice('did:key:z'.length))
  if (bytes === undefined || bytes.length !== 34 || bytes[0] !== ed25519Multicodec[0] || bytes[1] !== ed25519Multicodec[1]) return undefined
  return bytes.slice(2)
}
