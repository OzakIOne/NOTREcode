import { Effect } from 'effect'

import type { Tokenizer } from './tokenizer.ts'

/**
 * The beam search of `notre_title.py` in the notre-title repository, step for step, so a title here is the title the
 * measurements were made with: 4 beams, at most 24 tokens, scores divided by the sequence length counting the start
 * token, and the search stops once the 4 best finished titles all score at least the best open one.
 */

const titlePrefix = 'title: '
/** Tokens read from the message: its head (3/4) and its tail (1/4), the end token included. */
export const maxInputTokens = 200
const maxOutputTokens = 24
export const beams = 4
/** Characters of the message the tokenizer reads at most. */
const maxInputCharacters = 4000
const endToken = 1
const startToken = 0

/** One run of the decoder over the 4 beams of one message. */
export interface DecoderRun<E> {
  /**
   * The next-token logits of each beam, `beams × vocabulary` numbers in beam order. `tokens` holds the last token of
   * each beam; `keep` says, for each beam, which beam of the previous step it continues (the session reorders its
   * cached keys with it), and is null at the first step.
   */
  readonly step: (tokens: ReadonlyArray<number>, keep: ReadonlyArray<number> | null) => Effect.Effect<Float32Array, E>
}

/** What runs the model: the encoder once per message, then the decoder step by step. */
export interface TitleSession<E> {
  readonly vocabulary: number
  readonly start: (ids: ReadonlyArray<number>) => Effect.Effect<DecoderRun<E>, E>
}

/** The ids the encoder reads: the prefixed message, its head and tail when too long, and the end token. */
export const inputIds = (tokenizer: Tokenizer, message: string): ReadonlyArray<number> => {
  const ids = tokenizer.encode(titlePrefix + Array.from(message).slice(0, maxInputCharacters).join(''))
  const room = maxInputTokens - 1
  const head = Math.floor((room * 3) / 4)
  const fitted = ids.length > room ? [...ids.slice(0, head), ...ids.slice(ids.length - (room - head))] : ids
  return [...fitted, endToken]
}

interface Finished {
  readonly score: number
  readonly ids: ReadonlyArray<number>
}

/** The `2 × beams` best (score, flat index) pairs of `scores`, best first; an equal score keeps the lower index first. */
const topPairs = (scores: Float64Array, count: number): ReadonlyArray<number> => {
  const best: Array<number> = []
  for (let index = 0; index < scores.length; index++) {
    const score = scores[index] ?? Number.NEGATIVE_INFINITY
    if (best.length === count && score <= (scores[best[count - 1] ?? 0] ?? Number.NEGATIVE_INFINITY)) continue
    let at = best.length
    while (at > 0 && (scores[best[at - 1] ?? 0] ?? Number.NEGATIVE_INFINITY) < score) at--
    best.splice(at, 0, index)
    if (best.length > count) best.pop()
  }
  return best
}

/** Up to {@link beams} titles for `message`, best first (length-normalised log probability). */
export const titleCandidates = Effect.fn('title candidates')(function* <E>(session: TitleSession<E>, tokenizer: Tokenizer, message: string) {
  const vocabulary = session.vocabulary
  const run = yield* session.start(inputIds(tokenizer, message))
  let sequences: ReadonlyArray<ReadonlyArray<number>> = Array.from({ length: beams }, () => [startToken])
  let scores: ReadonlyArray<number> = [0, ...Array.from({ length: beams - 1 }, () => -1e9)]
  let keep: ReadonlyArray<number> | null = null
  let tokens: ReadonlyArray<number> = Array.from({ length: beams }, () => startToken)
  const finished: Array<Finished> = []
  const logProbabilities = new Float64Array(beams * vocabulary)
  for (let step = 0; step < maxOutputTokens; step++) {
    const logits = yield* run.step(tokens, keep)
    for (let beam = 0; beam < beams; beam++) {
      const row = logits.subarray(beam * vocabulary, (beam + 1) * vocabulary)
      let max = Number.NEGATIVE_INFINITY
      for (const value of row) max = Math.max(max, value)
      let sum = 0
      for (const value of row) sum += Math.exp(value - max)
      const offset = (scores[beam] ?? 0) - Math.log(sum)
      for (let word = 0; word < vocabulary; word++) logProbabilities[beam * vocabulary + word] = (row[word] ?? 0) - max + offset
    }
    const nextBeams: Array<number> = []
    const nextScores: Array<number> = []
    const nextSequences: Array<ReadonlyArray<number>> = []
    for (const flat of topPairs(logProbabilities, 2 * beams)) {
      const beam = Math.floor(flat / vocabulary)
      const word = flat % vocabulary
      const sequence = sequences[beam] ?? [startToken]
      const score = logProbabilities[flat] ?? Number.NEGATIVE_INFINITY
      if (word === endToken) finished.push({ score: score / sequence.length, ids: sequence.slice(1) })
      else {
        nextBeams.push(beam)
        nextScores.push(score)
        nextSequences.push([...sequence, word])
      }
      if (nextBeams.length === beams) break
    }
    const bestOpen = (nextScores[0] ?? Number.NEGATIVE_INFINITY) / (nextSequences[0]?.length ?? 1)
    if (finished.length >= beams) {
      const kept = finished.map(title => title.score).sort((a, b) => b - a)
      if ((kept[beams - 1] ?? Number.NEGATIVE_INFINITY) >= bestOpen) break
    }
    keep = nextBeams
    scores = nextScores
    sequences = nextSequences
    tokens = nextSequences.map(sequence => sequence[sequence.length - 1] ?? endToken)
  }
  if (finished.length < beams)
    sequences.forEach((sequence, beam) => finished.push({ score: (scores[beam] ?? 0) / (sequence.length - 1), ids: sequence.slice(1) }))

  // A stable sort, like Python's `list.sort(key=…)`: equal scores keep the order they finished in.
  return finished
    .toSorted((a, b) => b.score - a.score)
    .slice(0, beams)
    .map(title => tokenizer.decode(title.ids).trim())
})
