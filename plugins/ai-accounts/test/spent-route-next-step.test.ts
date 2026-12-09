import { assert, describe, it } from '@effect/vitest'
import { agentExternalAccount } from '@maocode/agent-runtime-contracts'
import { contribute, defineOperation, definePlugin } from '@maocode/kernel'
import { Effect, Schema } from 'effect'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { accountsAdd, accountsMarkRefused, accountsStatus } from '../src/contracts.ts'
import { accountsKernel, fakeCli, scratch } from './harness.ts'

/** `agents.get`: the runtime a subscription's agent turns are served by (`agent-runtimes` registers them). */
const agentsGet = defineOperation({
  id: 'agents.get',
  kind: 'query',
  description: 'One configured agent.',
  input: Schema.Struct({ id: Schema.String }),
  output: Schema.Struct({ id: Schema.String }),
  error: Schema.Struct({ _tag: Schema.Literal('AgentNotFound') }),
})

const agentsPlugin = (loaded: ReadonlyArray<string>) =>
  definePlugin({
    id: 'fixture-agents',
    version: '1.0.0',
    operations: [agentsGet],
    setup: Effect.succeed([
      contribute(agentsGet).impl({
        name: 'runtimes',
        run: input => (loaded.includes(input.id) ? Effect.succeed({ id: input.id }) : Effect.fail({ _tag: 'AgentNotFound' as const })),
      }),
    ]),
  })

const boots = 30_000

describe('a spent default route names the account that already answers (QA 2026-12-09, finding 4)', () => {
  it.live(
    "the turn's error names the healthy adopted login and the two commands that route turns to it",
    () =>
      Effect.gen(function* () {
        const where = yield* scratch
        // The QA machine: Claude's weekly plan is spent, Codex is signed in. Fixture CLIs, no real login is touched.
        const { kernel } = yield* accountsKernel({
          accounts: { cli: fakeCli(where.fakeCli, { 'claude-a': { loggedIn: false }, 'codex-a': { loggedIn: true } }), probeOnSelect: false },
          plugins: [agentsPlugin(['codex'])],
        })
        yield* kernel.invoke(accountsAdd, { id: 'claude-a', kind: 'claude' })
        yield* kernel.invoke(accountsAdd, { id: 'codex-a', kind: 'codex' })
        // The Codex login was read once: an authenticated adopted login is what the next step is built from.
        assert.strictEqual((yield* kernel.invoke(accountsStatus, { account: 'codex-a' })).state, 'authenticated')
        yield* kernel.invoke(accountsMarkRefused, { account: 'claude-a', refusal: 'quota', message: 'Weekly limit reached' })

        const refused = yield* Effect.flip(kernel.invoke(agentExternalAccount, { agent: 'claude-code', threadId: 't1', exclude: [] }))
        assert(refused._tag === 'ExternalAccountUnavailable')
        // The refusal itself is unchanged: every skipped account, with why it was refused.
        assert.match(refused.message, /no claude account can run claude-code: claude-a \(quota exhausted/)
        // And now the working route, with both ways to use it.
        assert.include(refused.hint, 'Codex is signed in')
        assert.include(refused.hint, '`mao chat --agent codex …`')
        assert.include(refused.hint, '`mao config set agent-loop.defaultAgent codex`')
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )
})
