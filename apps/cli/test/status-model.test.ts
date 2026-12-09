import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { StatusModel } from '../src/commands/status.ts'

/** The model row's input: a subscription-only installation, as `models.recommend` answers it after an adopted login. */
const subscriptionOnly = {
  id: null,
  usable: true,
  fallback: false,
  answering: ['codex-default (codex) answers via the Codex CLI'],
}

/** The same installation before the fix read `none — nothing answers yet` while `mao -p` answered (QA 2026-12-09). */
describe('mao status names the subscription that answers (QA 2026-12-09, finding 3)', () => {
  it.effect('the model row and its --json twin name the subscription, not "nothing answers yet"', () =>
    Effect.sync(() => {
      assert.strictEqual(StatusModel.value(subscriptionOnly), 'codex-default (codex) answers via the Codex CLI')
      assert.strictEqual(StatusModel.json(subscriptionOnly), 'codex-default (codex) answers via the Codex CLI')
      // The model row keeps its own words when a model answers: the subscription is only the reason nothing is named.
      assert.strictEqual(StatusModel.value({ ...subscriptionOnly, id: 'deepseek/deepseek-chat' }), 'deepseek/deepseek-chat')
      // Nothing answers at all: the older row, unchanged.
      assert.strictEqual(StatusModel.value({ id: null, usable: false, fallback: false, answering: [] }), 'none — nothing answers yet')
    }),
  )

  it.effect('the verdict says ready once a subscription answers, with no setup step pushed', () =>
    Effect.sync(() => {
      const verdict = StatusModel.verdict({ model: subscriptionOnly, blocking: 0, untrusted: false, color: false })
      assert.include(verdict, 'ready')
      assert.notInclude(verdict, 'needs an account')
      // No route at all still names the account command.
      assert.include(
        StatusModel.verdict({ model: { id: null, usable: false, fallback: false, answering: [] }, blocking: 0, untrusted: false, color: false }),
        'needs an account',
      )
    }),
  )
})
