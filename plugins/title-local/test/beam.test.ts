import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { beams, type DecoderRun, inputIds, maxInputTokens, type TitleSession, titleCandidates } from '../src/beam.ts'
import { type Piece, SentencePiece } from '../src/tokenizer.ts'
import fixture from './fixtures/beam.json' with { type: 'json' }

/** Ten ids: the pad (start) and end tokens, the unknown piece, and seven words `▁w3` … `▁w9`. */
const vocabulary = 10
const pieces: ReadonlyArray<Piece> = [
  { piece: '<pad>', score: 0, type: 3 },
  { piece: '</s>', score: 0, type: 3 },
  { piece: '<unk>', score: 0, type: 2 },
  ...Array.from({ length: 7 }, (_, index) => ({ piece: `▁w${index + 3}`, score: -1, type: 1 })),
]
const tokenizer = SentencePiece.make(pieces)
const words = (ids: ReadonlyArray<number>) => ids.map(id => `w${id}`).join(' ')

/** The fake decoder of `beam_fixture.py`: a table of quarters by last token, and an end token that gains with length. */
const logitsFor = (sequence: ReadonlyArray<number>, seed: number): Array<number> => {
  const last = sequence[sequence.length - 1] ?? 0
  const row = Array.from({ length: vocabulary }, (_, word) => ((last * 7 + word * 3 + seed * 5) % 11) / 4 - 1)
  row[0] = -20
  row[2] = -20
  row[1] = ((last * 5 + seed) % 7) / 4 - 2 + (0.5 * (sequence.length - 1) * ((seed % 3) + 1)) / 2
  if (seed >= 100) {
    // Titles that run to the token limit: a term by position keeps two beams from scoring exactly alike, since the
    // order of exact ties is numpy's and not part of the search.
    for (let word = 0; word < vocabulary; word++) row[word] = (row[word] ?? 0) + ((sequence.length * sequence.length * 31 + last * 17 + word * 7) % 97) / 256
    row[1] = -20 + (sequence.length > 20 ? 30 * (seed - 100) : 0)
  }
  return row
}

/** A session that keeps each beam's sequence itself, from the tokens and `keep` it is given, as the real one keeps keys. */
const fakeSession = (seed: number, steps: { count: number }): TitleSession<never> => ({
  vocabulary,
  start: () =>
    Effect.sync(() => {
      let sequences: ReadonlyArray<ReadonlyArray<number>> = Array.from({ length: beams }, () => [0])
      const run: DecoderRun<never> = {
        step: (tokens, keep) =>
          Effect.sync(() => {
            steps.count++
            sequences = keep === null ? sequences : keep.map((from, beam) => [...(sequences[from] ?? []), tokens[beam] ?? 0])
            return Float32Array.from(sequences.flatMap(sequence => logitsFor(sequence, seed)))
          }),
      }
      return run
    }),
})

describe('title beam search', () => {
  it.effect('finds the titles notre_title.py finds, in the same order and the same number of steps', () =>
    Effect.gen(function* () {
      for (const { seed, steps, candidates } of fixture.cases) {
        const counted = { count: 0 }
        const titles = yield* titleCandidates(fakeSession(seed, counted), tokenizer, 'a message')
        assert.deepStrictEqual(titles, candidates.map(words), `seed ${seed}`)
        assert.strictEqual(counted.count, steps, `seed ${seed}`)
      }
    }),
  )

  it('reads the head and the tail of a long message, ending with the end token', () => {
    const long = Array.from({ length: 300 }, (_, index) => (index < 150 ? 'w3' : 'w4')).join(' ')
    const ids = inputIds(tokenizer, long)
    assert.strictEqual(ids.length, maxInputTokens)
    assert.strictEqual(ids[ids.length - 1], 1)
    // `title:` has no piece in this vocabulary: its characters make one unknown piece.
    assert.deepStrictEqual(ids.slice(0, 2), [2, 3])
    assert.strictEqual(ids[ids.length - 2], 4)
    assert.deepStrictEqual(inputIds(tokenizer, 'w5'), [2, 5, 1])
  })
})
