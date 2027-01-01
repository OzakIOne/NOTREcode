/**
 * The T5 tokenizer: a SentencePiece Unigram model read from the `spiece.model` file next to the model, encoded with the
 * same best-path search SentencePiece runs. Built rather than adopted: the JavaScript ports either bundle a WebAssembly
 * build of SentencePiece or wrap a whole model hub, for what is a protobuf list of pieces and one dynamic program.
 *
 * Normalization follows SentencePiece's `nmt_nfkc` rule as far as a T5 model needs it: control characters dropped,
 * line breaks, tabs and zero-width spaces read as spaces, NFKC, runs of spaces collapsed and trimmed, and a `▁` put
 * before every word. The parity fixture (`test/fixtures/tokenizer.json`, written by SentencePiece 0.2.3 from invented
 * strings) holds the cases that rule has to meet.
 */

/** SentencePiece's piece types; a T5 vocabulary holds normal, unknown and control pieces only. */
const PieceType = { normal: 1, unknown: 2, control: 3, userDefined: 4, unused: 5, byte: 6 } as const

export interface Piece {
  readonly piece: string
  readonly score: number
  readonly type: number
}

/** The word boundary SentencePiece writes for a space. */
const boundary = '▁'
/** What an unknown piece decodes to, with the spaces SentencePiece puts around it. */
const unknownSurface = ' ⁇ '
/** SentencePiece's penalty under the lowest piece score for a character no piece covers. */
const unknownPenalty = 10

export class SentencePieceModelInvalid extends Error {
  override readonly name = 'SentencePieceModelInvalid'
}

/** Reads the `pieces` field of a SentencePiece `ModelProto`; every other field is skipped. */
const readPieces = (bytes: Uint8Array): ReadonlyArray<Piece> => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const varint = (state: { at: number }, end: number): number => {
    let value = 0
    let shift = 0
    for (;;) {
      if (state.at >= end) throw new SentencePieceModelInvalid('the tokenizer file ends inside a number')
      const byte = bytes[state.at++] ?? 0
      value += (byte & 0x7f) * 2 ** shift
      if ((byte & 0x80) === 0) return value
      shift += 7
    }
  }
  const skip = (state: { at: number }, wire: number, end: number) => {
    if (wire === 0) varint(state, end)
    else if (wire === 1) state.at += 8
    else if (wire === 2) {
      // Read the length first: `state.at += varint(…)` would add it to the position from before the length was read.
      const length = varint(state, end)
      state.at += length
    } else if (wire === 5) state.at += 4
    else throw new SentencePieceModelInvalid(`the tokenizer file holds an unknown field type ${wire}`)
  }
  const readPiece = (start: number, end: number): Piece => {
    const state = { at: start }
    let piece = ''
    let score = 0
    let type: number = PieceType.normal
    while (state.at < end) {
      const key = varint(state, end)
      const field = Math.floor(key / 8)
      const wire = key % 8
      if (field === 1 && wire === 2) {
        const length = varint(state, end)
        piece = decoder.decode(bytes.subarray(state.at, state.at + length))
        state.at += length
      } else if (field === 2 && wire === 5) {
        score = view.getFloat32(state.at, true)
        state.at += 4
      } else if (field === 3 && wire === 0) type = varint(state, end)
      else skip(state, wire, end)
    }
    return { piece, score, type }
  }
  const pieces: Array<Piece> = []
  const state = { at: 0 }
  while (state.at < bytes.length) {
    const key = varint(state, bytes.length)
    const field = Math.floor(key / 8)
    const wire = key % 8
    if (field === 1 && wire === 2) {
      const length = varint(state, bytes.length)
      if (state.at + length > bytes.length) throw new SentencePieceModelInvalid('the tokenizer file ends inside a piece')
      pieces.push(readPiece(state.at, state.at + length))
      state.at += length
    } else skip(state, wire, bytes.length)
  }
  if (state.at !== bytes.length) throw new SentencePieceModelInvalid('the tokenizer file ends inside a field')
  if (pieces.length === 0) throw new SentencePieceModelInvalid('the tokenizer file holds no pieces')
  return pieces
}

/** Dropped, like SentencePiece's `nmt_nfkc` rule does. */
// oxlint-disable-next-line eslint/no-control-regex -- dropping control characters is exactly what nmt_nfkc does
const controlCharacters = /[\u0000-\u0008\u000E-\u001F\u007F\u008F\u009F]/gu
/** Read as a space before NFKC. */
// oxlint-disable-next-line eslint/no-control-regex -- tab, newline and the other control spaces read as a space
const spaceLike = /[\t\n\u000B\f\r\u1680\u200B-\u200F\u2028\u2029\u2581\uFEFF\uFFFD]/gu

/** The text SentencePiece segments, without the `▁` marks: `sp.normalize(text)`. */
const normalize = (text: string): string => text.replace(controlCharacters, '').replace(spaceLike, ' ').normalize('NFKC').replace(/ +/gu, ' ').trim()

export interface Tokenizer {
  readonly size: number
  readonly encode: (text: string) => ReadonlyArray<number>
  readonly decode: (ids: ReadonlyArray<number>) => string
}

/**
 * A tokenizer over `pieces`, where a piece's id is its index. `minScore` is the lowest normal score of the whole
 * vocabulary; a test passes it when it builds a small vocabulary, since the score of an unknown character hangs on it.
 */
const makeTokenizer = (pieces: ReadonlyArray<Piece | undefined>, minScore?: number): Tokenizer => {
  const vocabulary = new Map<string, { readonly id: number; readonly score: number }>()
  let unknownId = -1
  let lowest = Number.POSITIVE_INFINITY
  let longest = 1
  pieces.forEach((piece, id) => {
    if (piece === undefined) return
    if (piece.type === PieceType.unknown) unknownId = id
    if (piece.type !== PieceType.normal && piece.type !== PieceType.userDefined) return
    vocabulary.set(piece.piece, { id, score: piece.score })
    lowest = Math.min(lowest, piece.score)
    longest = Math.max(longest, Array.from(piece.piece).length)
  })
  if (unknownId < 0) throw new SentencePieceModelInvalid('the tokenizer file names no unknown piece')
  // SentencePiece keeps scores and path sums in 32-bit floats: summing in the same precision keeps ties where it has them.
  const unknownScore = Math.fround(Math.fround(minScore ?? lowest) - unknownPenalty)

  const encode = (text: string): ReadonlyArray<number> => {
    const normalized = normalize(text)
    if (normalized === '') return []
    const characters = Array.from(boundary + normalized.replaceAll(' ', boundary))
    const count = characters.length
    const best = new Float64Array(count + 1).fill(Number.NEGATIVE_INFINITY)
    const from = new Int32Array(count + 1).fill(-1)
    const chosen = new Int32Array(count + 1).fill(-1)
    best[0] = 0
    for (let start = 0; start < count; start++) {
      const base = best[start] ?? Number.NEGATIVE_INFINITY
      if (base === Number.NEGATIVE_INFINITY) continue
      let single = false
      let candidate = ''
      for (let length = 1; length <= longest && start + length <= count; length++) {
        candidate += characters[start + length - 1]
        const entry = vocabulary.get(candidate)
        if (entry === undefined) continue
        if (length === 1) single = true
        const score = Math.fround(base + entry.score)
        const end = start + length
        // Strictly greater: on a tie the path found first, the one starting earlier, stays.
        if (from[end] === -1 || score > (best[end] ?? Number.NEGATIVE_INFINITY)) {
          best[end] = score
          from[end] = start
          chosen[end] = entry.id
        }
      }
      if (!single) {
        const score = Math.fround(base + unknownScore)
        const end = start + 1
        if (from[end] === -1 || score > (best[end] ?? Number.NEGATIVE_INFINITY)) {
          best[end] = score
          from[end] = start
          chosen[end] = unknownId
        }
      }
    }
    const reversed: Array<number> = []
    for (let end = count; end > 0; end = from[end] ?? 0) reversed.push(chosen[end] ?? unknownId)
    // Unknown characters next to each other make one unknown piece.
    return reversed.reverse().filter((id, index, ids) => !(id === unknownId && ids[index - 1] === unknownId))
  }

  const decode = (ids: ReadonlyArray<number>): string => {
    let text = ''
    let first = true
    for (const id of ids) {
      const piece = pieces[id]
      if (piece === undefined || piece.type === PieceType.control) continue
      if (piece.type === PieceType.unknown) text += unknownSurface
      else {
        const surface = piece.piece.replaceAll(boundary, ' ')
        text += first && surface.startsWith(' ') ? surface.slice(1) : surface
      }
      first = false
    }
    return text
  }

  return { size: pieces.length, encode, decode }
}

/** The SentencePiece unigram tokenizer of a T5 model: read its pieces, normalize a text, build the tokenizer. */
export class SentencePiece {
  static readonly readPieces = readPieces
  static readonly normalize = normalize
  static readonly make = makeTokenizer
}
