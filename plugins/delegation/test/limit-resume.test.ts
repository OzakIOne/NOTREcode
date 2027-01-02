import { assert, describe, it } from '@effect/vitest'
import { LimitResume } from '../src/limit-resume.ts'

/**
 * The reasons below are the ones the live installation recorded for failed turns on 2026-12-20, copied verbatim apart
 * from the account ids, which are invented: a spent weekly plan that names its reset, one only an hour of, a provider
 * quota with no reset at all, a step that asked to wait longer than the retry budget, a context-length failure and a
 * plain stall. Only the limit ones are resumable, and the failures the 14-day audit found went untreated were exactly
 * these.
 */
const weekly =
  'ModelError: account opencode-go-ada-1 is spent: plan spent: Weekly limit, until 2026-12-21T00:00:00.000Z — Wait for the plan window to reset, pin another account, or check notre accounts list. A pinned account is never retried as another.'
const hourly =
  'ModelError: no account can pay for opencode-go/deepseek-v4.1-flash now: opencode-go-lena (spent); opencode-go-ada-1 (quota exhausted until 2026-12-21T00) — Sign an account in or turn one on (notre accounts list), wait for a spent one to reset, or add a route another account pays for.'
const mistral =
  'ModelError: mistral quota is exhausted — Add credits, switch the account, or configure a fallback chain starting with mistral/deepseek-v4-1-flash-1017 in models.fallbacks.'
const waitedTooLong =
  'ModelError: claude-code quota is exhausted (it asked to wait 300 min, over the 10 min limit) — Add credits, switch the account, or fall back.'
const contextLength =
  'ModelError: opencode-go rejected the request: Upstream request failed: [BadRequestError] Input too long: model context limit 1048576 tokens exceeded trace_id: c5636df539b543b7 (POST https://opencode.ai/inference/go/openai/v1/chat/completions) [type: server_error] — Check the model id and request options.'
const stalled =
  'ModelError: codex stalled (gave up after 8 attempts) — The step is retried; raise agent-loop.modelRetry.firstPartTimeoutSeconds if a step legitimately waits longer.'

const failedAt = 1_797_590_000_000
const hour = 60 * 60_000

const plan = (input: Partial<Parameters<typeof LimitResume.of>[0]> & { readonly reason: string | null }) =>
  LimitResume.of({
    failedRun: 'run-1',
    state: 'failed',
    failedAt,
    afterMillis: 30 * 60_000,
    runAccount: null,
    accounts: [],
    answeredRun: null,
    ...input,
  })

describe('which failed turns are started again after a limit resets', () => {
  it('reads the reset a spent plan names, and the account it blames', () => {
    assert.deepStrictEqual(plan({ reason: weekly }), {
      _tag: 'resume',
      resumeAt: Date.parse('2026-12-21T00:00:00.000Z'),
      account: 'opencode-go-ada-1',
    })
  })

  it('reads a reset the provider only names to the hour, as UTC', () => {
    assert.deepStrictEqual(plan({ reason: hourly }), { _tag: 'resume', resumeAt: Date.parse('2026-12-21T00:00:00.000Z'), account: null })
  })

  it('takes the wait the provider asked for when that is all the failure says', () => {
    assert.deepStrictEqual(plan({ reason: waitedTooLong }), { _tag: 'resume', resumeAt: failedAt + 300 * 60_000, account: null })
  })

  it('falls back to the configured wait when nothing names a reset', () => {
    assert.deepStrictEqual(plan({ reason: mistral }), { _tag: 'resume', resumeAt: failedAt + 30 * 60_000, account: null })
  })

  it('takes the reset of the account that failed, when its quota read knows one', () => {
    const spent = 'ModelError: account claude-lm is spent: plan spent — Wait for the plan window to reset, pin another account, or check notre accounts list.'
    assert.deepStrictEqual(plan({ reason: spent, accounts: [{ id: 'claude-lm', enabled: true, exhaustedUntil: failedAt + 2 * hour }] }), {
      _tag: 'resume',
      resumeAt: failedAt + 2 * hour,
      account: 'claude-lm',
    })
  })

  it('never starts a turn again over a context window, a stall or a run that failed rather than stopped by a limit', () => {
    assert.deepStrictEqual(plan({ reason: contextLength }), { _tag: 'skip', why: 'not-a-limit' })
    assert.deepStrictEqual(plan({ reason: stalled }), { _tag: 'skip', why: 'not-a-limit' })
    assert.deepStrictEqual(plan({ reason: 'AgentLoopFailure: agents.list has no agent worker — Check agents.list, then agent.run.' }), {
      _tag: 'skip',
      why: 'not-a-limit',
    })
  })

  it('leaves a cancelled turn alone: someone stopping it is a decision, not a failure to retry', () => {
    assert.deepStrictEqual(plan({ reason: 'Cancelled by the owner', state: 'cancelled' }), { _tag: 'skip', why: 'not-failed' })
    assert.deepStrictEqual(plan({ reason: null, state: 'running' }), { _tag: 'skip', why: 'not-failed' })
  })

  it('starts a child again at most once until its own work succeeds, and never on an account a person turned off', () => {
    assert.deepStrictEqual(plan({ reason: weekly, answeredRun: 'run-1' }), { _tag: 'skip', why: 'already-resumed' })
    // A resumed turn that hit a limit again is not resumed again: one attempt, then the coordinator's report carries it.
    assert.deepStrictEqual(plan({ reason: weekly, answeredRun: 'run-9' }), { _tag: 'skip', why: 'already-resumed' })
    assert.deepStrictEqual(plan({ reason: weekly, accounts: [{ id: 'opencode-go-ada-1', enabled: false, exhaustedUntil: null }] }), {
      _tag: 'skip',
      why: 'account-disabled',
    })
    // The account the turn was pinned to counts too, when the failure names none.
    assert.deepStrictEqual(
      plan({ reason: mistral, runAccount: 'claude-existing-login', accounts: [{ id: 'claude-existing-login', enabled: false, exhaustedUntil: null }] }),
      {
        _tag: 'skip',
        why: 'account-disabled',
      },
    )
  })
})

it('reopens only a stale claim whose failed turn is still the latest turn', () => {
  const answer = (latest: string, at: number | null, now: number) => LimitResume.answeredRun({ limit_resumed_run: 'failed', limit_resumed_at: at }, latest, now)
  assert.strictEqual(answer('failed', 0, 59_999), 'failed')
  assert.strictEqual(answer('failed', 0, 60_000), null)
  assert.strictEqual(answer('replacement', 0, 60_000), 'failed')
  assert.strictEqual(answer('failed', null, 60_000), 'failed')
})
