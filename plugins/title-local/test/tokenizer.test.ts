import { assert, describe, it } from '@effect/vitest'
import { type Piece, SentencePiece, SentencePieceModelInvalid } from '../src/tokenizer.ts'
import fixture from './fixtures/tokenizer.json' with { type: 'json' }

const special: ReadonlyArray<Piece> = [
  { piece: '<pad>', score: 0, type: 3 },
  { piece: '</s>', score: 0, type: 3 },
  { piece: '<unk>', score: 0, type: 2 },
]

/** The vocabulary of one case: the special pieces and every piece SentencePiece could have used on its text. */
const piecesOf = (vocab: ReadonlyArray<ReadonlyArray<string | number>>): Array<Piece | undefined> => {
  const pieces: Array<Piece | undefined> = [...special]
  for (const [id, piece, score] of vocab) pieces[Number(id)] = { piece: String(piece), score: Number(score), type: 1 }
  return pieces
}

// A `ModelProto` written by hand: field 1 per piece, and a field the reader must skip (the trainer spec).
const varint = (value: number): Array<number> => {
  const bytes: Array<number> = []
  let rest = value
  while (rest >= 0x80) {
    bytes.push((rest % 0x80) | 0x80)
    rest = Math.floor(rest / 0x80)
  }
  bytes.push(rest)
  return bytes
}
const lengthDelimited = (field: number, body: ReadonlyArray<number>) => [...varint(field * 8 + 2), ...varint(body.length), ...body]
const encodePiece = (piece: Piece): Array<number> => {
  const score = new Uint8Array(4)
  new DataView(score.buffer).setFloat32(0, piece.score, true)
  return [...lengthDelimited(1, [...new TextEncoder().encode(piece.piece)]), 0x15, ...score, 0x18, ...varint(piece.type)]
}
const modelBytes = (pieces: ReadonlyArray<Piece>) =>
  Uint8Array.from([...pieces.flatMap(piece => lengthDelimited(1, encodePiece(piece))), ...lengthDelimited(2, [0x08, 0x96, 0x01])])

describe('SentencePiece tokenizer', () => {
  it('normalizes, encodes and decodes every fixture case as SentencePiece does', () => {
    for (const { text, normalized, ids, decoded, vocab } of fixture.cases) {
      const tokenizer = SentencePiece.make(piecesOf(vocab), fixture.minScore)
      assert.strictEqual(SentencePiece.normalize(text), normalized.replaceAll('▁', ' ').trim(), text)
      assert.deepStrictEqual(tokenizer.encode(text), ids, text)
      assert.strictEqual(tokenizer.decode(ids), decoded, text)
    }
  })

  it('decodes unknown and control ids the way SentencePiece does', () => {
    const vocab = fixture.cases.flatMap(entry => entry.vocab)
    const tokenizer = SentencePiece.make(piecesOf(vocab), fixture.minScore)
    for (const { ids, decoded } of fixture.decode)
      if (ids.every(id => id < 3 || vocab.some(([known]) => known === id))) assert.strictEqual(tokenizer.decode(ids), decoded)
    assert.strictEqual(tokenizer.decode([2]), ' ⁇ ')
  })

  it('reads the pieces of a model file, skipping the fields it does not need', () => {
    const pieces = [...special, { piece: '▁a', score: -1.5, type: 1 }, { piece: 'b', score: -2.25, type: 1 }]
    const read = SentencePiece.readPieces(modelBytes(pieces))
    assert.deepStrictEqual(read, pieces)
    assert.deepStrictEqual(SentencePiece.make(read).encode('ab a'), [3, 4, 3])
  })

  it('refuses a file that is not a model', () => {
    assert.throws(() => SentencePiece.readPieces(Uint8Array.of(0x0a, 0x05, 0x0a)), SentencePieceModelInvalid)
    assert.throws(() => SentencePiece.readPieces(new Uint8Array(0)), SentencePieceModelInvalid)
    assert.throws(() => SentencePiece.make([{ piece: 'a', score: -1, type: 1 }]), SentencePieceModelInvalid)
  })
})
