import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { vi } from 'vitest'
import type { ThreadViewStep } from '@notrecode/threads/web/thread-view-part'

// Each test gets its own copy of the view part, so the bar's code is unloaded at the start of the first test and
// loaded only by the command the first open asks for. Other files in the same worker load the code on their own copy.
const freshPart = async () => {
  vi.resetModules()
  const part = await import('@notrecode/threads/web/thread-view-part')
  return part
}

const threadWith = (part: Awaited<ReturnType<typeof freshPart>>, threadId: string) =>
  part.openThread(part.ThreadViewPart.init().model, threadId, 'Thread', undefined)

describe('the find bar loads its code on the first open', () => {
  it('opens nothing before the code is loaded: the model is kept and the step asks for the code', async () => {
    const part = await freshPart()
    const model = threadWith(part, 't1')
    const step = part.ThreadViewPart.update(model, part.ThreadViewMessage.FindOpened({ query: 'watcher' }))
    assert.strictEqual(step.model, model)
    assert.deepStrictEqual(
      step.commands.map(command => (command._tag === 'Interrupt' ? `Interrupt ${command.name}` : command.name)),
      ['LoadFind'],
    )
  })

  it('applies the message the load hands back: the bar opens with the same query, kinds and place', async () => {
    const part = await freshPart()
    const model = threadWith(part, 't1')
    const place = { messageId: null, top: 40, offset: 0 }
    const dispatched = part.ThreadViewMessage.FindOpened({ query: 'watcher', kinds: ['user'], place })
    // The first open's load: the code arrives, then the message it was given is applied again.
    await Effect.runPromise(part.ThreadViewPart.loadFind)
    const opened = part.ThreadViewPart.update(model, dispatched)
    assert.isTrue(opened.model.find.open)
    assert.strictEqual(opened.model.find.query, 'watcher')
    assert.deepStrictEqual(opened.model.find.kinds, ['user'])
    assert.deepStrictEqual(opened.model.find.returnPlace, place)
  })

  it('returns the same step when the bar is closed and nothing waits to be restored', async () => {
    const part = await freshPart()
    const step: ThreadViewStep = { model: threadWith(part, 't1'), commands: [] }
    assert.strictEqual(part.ThreadViewPart.refreshFind(step), step)
    assert.strictEqual(part.ThreadViewPart.refreshFind(step, true), step)
  })
})
