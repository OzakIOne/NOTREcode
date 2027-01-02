import { assert, describe, it } from '@effect/vitest'
import { planKeyOf, sendLock, type SendLockInput } from '@notrecode/web-plugin/cloud-send-lock'

const plan = { works: 'someone/app @ aaaaaaa' }
const key = planKeyOf('env-1', '/work/app', 'Fix the login')

const open: SendLockInput = { plan, planKey: key, currentKey: key, verified: true, busy: '', session: null }

describe('the Codex sheet send lock', () => {
  it('enables Send only for a plan held for the current fields, with the access ticked and nothing busy', () => {
    assert.deepStrictEqual(sendLock(open), { disabled: false, label: 'Send to OpenAI' })
  })

  it('keeps Send disabled until a plan is held', () => {
    assert.strictEqual(sendLock({ ...open, plan: null, planKey: null }).disabled, true)
  })

  it('disables Send against a plan for fields edited since it was asked', () => {
    // A plan for the old environment is still held until the new one arrives: Send must not use it.
    const edited = planKeyOf('env-2', '/work/app', 'Fix the login')
    assert.strictEqual(sendLock({ ...open, currentKey: edited }).disabled, true)
  })

  it('disables Send after the message is edited, until the plan for the new message arrives', () => {
    const edited = planKeyOf('env-1', '/work/app', 'Fix the login and the logout')
    assert.strictEqual(sendLock({ ...open, currentKey: edited }).disabled, true)
    // The plan asked for the edited message is the one that unlocks Send.
    assert.strictEqual(sendLock({ ...open, planKey: edited, currentKey: edited }).disabled, false)
  })

  it('disables Send until the access tick is set and while a send is running', () => {
    assert.strictEqual(sendLock({ ...open, verified: false }).disabled, true)
    assert.strictEqual(sendLock({ ...open, busy: 'sending' }).disabled, true)
  })

  it('locks Send and names the check for an unsure session, not only a changed label', () => {
    const unsure = sendLock({ ...open, session: { state: 'unsure' } })
    assert.deepStrictEqual(unsure, { disabled: true, label: 'Unsure: check on OpenAI' })
    assert.strictEqual(sendLock({ ...open, session: { state: 'stop-asked' } }).disabled, true)
  })

  it('never sends a second start from a recorded session', () => {
    assert.deepStrictEqual(sendLock({ ...open, session: { state: 'running' } }), { disabled: true, label: 'Sent to OpenAI' })
  })

  it('stays locked as a recorded start once a check says the session is running or ended', () => {
    assert.deepStrictEqual(sendLock({ ...open, session: { state: 'running' } }), { disabled: true, label: 'Sent to OpenAI' })
    assert.deepStrictEqual(sendLock({ ...open, session: { state: 'ended' } }), { disabled: true, label: 'Sent to OpenAI' })
  })

  it('opens Send again when the check says nothing was made (not there, no session held)', () => {
    assert.deepStrictEqual(sendLock({ ...open, session: null }), { disabled: false, label: 'Send to OpenAI' })
  })

  it('trims the fields so spaces do not make a new plan key', () => {
    assert.strictEqual(planKeyOf(' env-1 ', ' /work/app ', 'Fix the login'), key)
  })
})
