import { assert, describe, it } from '@effect/vitest'
import { EmptyActions } from '../src/web/empty-actions.ts'

/**
 * VISION §2.15, the shell half. `empty-states.scene.test.ts` proves the root draws each empty view's host and its event reaches the shell's branch;
 * this proves what the shell decides about the first-run card, so the test needs no browser.
 */
describe('web: an empty view’s next action reaches the shell', () => {
  it('the first-run checklist belongs to the machine that runs the installation, never to a remote view', () => {
    // A page another machine reaches answers a browser that is not at the installation, and every step the card lists
    // (`Trust this project`, `Connect a model`) is that machine's own shell work: QA remote #6 found both screenshots
    // showing the wizard instead of the thread the visitor came to read. `notre serve` on 127.0.0.1 is the guest's own
    // page and keeps the card (`onboarding-served-gate.test.ts`).
    assert.strictEqual(EmptyActions.setupPrompt({ threadId: '', remote: false }), 'card', 'the link `notre serve` prints is this machine’s own page')
    assert.strictEqual(EmptyActions.setupPrompt({ threadId: '', remote: true }), 'host', 'a remote view gets the line naming the host, not the checklist')
    assert.strictEqual(EmptyActions.setupPrompt({ threadId: '', remote: false }), 'card', 'the dev page runs this installation and keeps it')
    assert.strictEqual(EmptyActions.setupPrompt({ threadId: 't1', remote: false }), 'none', 'a thread page has its own timeline instead')
  })
})
