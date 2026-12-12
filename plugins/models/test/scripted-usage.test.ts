import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { ModelPart } from '../src/contracts.ts'
import { scriptedModels } from '../src/scripted.ts'
import { collect, modelsKernel } from './harness.ts'

/**
 * The scripted provider reports the only usage it can know without a tokenizer: 4 characters per token, marked
 * `measured: false` so nothing downstream reads it as a provider's count (plans/17 row X5). A script that does give
 * usage keeps the provider's number instead, which is what makes the estimate honest rather than authoritative: the same
 * call reports 1 token for a two-character prompt and 101 for 400 characters, and a measured finish wins over both.
 */
const finishOf = (parts: ReadonlyArray<ModelPart>) => {
  const finish = parts.at(-1)
  assert(finish?._tag === 'Finish')
  return finish
}

describe('the scripted provider’s token estimates', () => {
  it.effect('says 4 characters per token and marks it unmeasured', () =>
    Effect.gen(function* () {
      const kernel = yield* modelsKernel([scriptedModels({ turns: [{ text: ['Hello'] }] })])
      const finish = finishOf(yield* collect(kernel, { model: 'scripted/default', messages: [{ role: 'user', content: 'hi' }] }))

      // JSON.stringify('hi').length is 4: one token, with the quotes that the estimator counts.
      assert.isFalse(finish.measured)
      assert.strictEqual(finish.usage.inputTokens, 1)
      // 'Hello' is 5 characters: the output side estimates the deltas it streamed.
      assert.strictEqual(finish.usage.outputTokens, 2)
    }),
  )

  it.effect('keeps within a token of a tenth of a long prompt', () =>
    Effect.gen(function* () {
      const kernel = yield* modelsKernel([scriptedModels({ turns: [{ text: ['ok'] }] })])
      const content = 'y'.repeat(1_600)
      const finish = finishOf(yield* collect(kernel, { model: 'scripted/default', messages: [{ role: 'user', content }] }))

      // 1,600 characters of prompt plus the JSON quotes: 4 characters a token, so 400 with a token of slack.
      assert.isFalse(finish.measured)
      assert.isAtLeast(finish.usage.inputTokens, 400)
      assert.isAtMost(finish.usage.inputTokens, 402)
    }),
  )

  it.effect('reports the script’s own usage as measured, not the estimate', () =>
    Effect.gen(function* () {
      const kernel = yield* modelsKernel([scriptedModels({ turns: [{ text: ['hi'], usage: { inputTokens: 37, outputTokens: 9 } }] })])
      const finish = finishOf(yield* collect(kernel, { model: 'scripted/default', messages: [{ role: 'user', content: 'a much longer prompt than one token' }] }))

      assert.isTrue(finish.measured)
      assert.strictEqual(finish.usage.inputTokens, 37)
      assert.strictEqual(finish.usage.outputTokens, 9)
    }),
  )
})
