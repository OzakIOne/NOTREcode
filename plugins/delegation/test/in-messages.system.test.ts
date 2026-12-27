import { assert, describe, it } from '@effect/vitest'
import { Effect, Path, Schedule, Schema } from 'effect'
import { openSession, platform, seeText, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * `delegation.inMessages`: a finished batch posts a stored results message (its raw Text plus the `delegation.results`
 * Extension part). With the setting off the whole message row leaves the timeline — no raw text, no author line, no
 * empty row — while the stored message stays as it is; with it on the results notice draws as today.
 */

const viewport: Viewport = { name: 'desktop', width: 1280, height: 800 }
const tasks = ['Count apples', 'Count pears', 'Count plums']
const Created = Schema.Struct({ id: Schema.String })
const Listed = Schema.Struct({
  messages: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      parts: Schema.Array(Schema.Struct({ _tag: Schema.String, kind: Schema.optionalKey(Schema.String) })),
    }),
  ),
})

/** A thread with a finished three-child batch, and the stored message its report posted. */
const finishedBatch = (inMessages: boolean) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const script = JSON.stringify([
      { match: 'Lead batch', toolCalls: [{ name: 'agent_delegate', params: { tasks: tasks.map(task => ({ task, agent: 'worker', title: task })) } }] },
      { match: 'Lead batch', text: ['Delegating.'] },
      ...tasks.map(task => ({ match: task, text: ['Counted.'] })),
      { match: 'Lead batch', text: ['All counted.'] },
    ])
    const { open, pageErrors, invoke } = yield* openSession(script, {
      devArgs: ['--project', path.resolve(import.meta.dirname, '..')],
    })
    yield* invoke('config.set', {
      key: 'agent-loop.agents',
      value: [
        { id: 'default', tools: ['shell.run', 'agent.delegate'], model: 'scripted/default' },
        { id: 'worker', tools: ['shell.run'], model: 'scripted/default' },
      ],
    })
    yield* invoke('config.set', { key: 'approvals.mode', value: 'full-access' })
    if (!inMessages) yield* invoke('config.set', { key: 'delegation.inMessages', value: false })
    const thread = Schema.decodeUnknownSync(Created)(yield* invoke('threads.create', { title: 'Batch 2026-12-27' }))
    const page = yield* open(viewport)
    const origin = new URL(page.url()).origin
    yield* Effect.promise(() => page.goto(`${origin}/?thread=${encodeURIComponent(thread.id)}`))
    yield* seeVisible(page, '#connection[data-status="connected"]', 30_000)
    yield* seeVisible(page, '#message-draft', 30_000)
    yield* invoke('messages.send', { thread: thread.id, parts: [{ _tag: 'Text', text: 'Lead batch' }] })
    yield* invoke('agent.run', { threadId: thread.id, agent: 'default', wait: false })

    const read = Effect.gen(function* () {
      const listed = Schema.decodeUnknownSync(Listed)(yield* invoke('messages.list', { thread: thread.id, order: 'asc' }))
      const found = listed.messages.find(message => message.parts.some(part => part._tag === 'Extension' && part.kind === 'delegation.results'))

      return found?.id
    })
    const storedId = yield* read.pipe(Effect.repeat({ schedule: Schedule.spaced('200 millis'), until: id => id !== undefined }), Effect.timeout('40 seconds'))
    if (storedId === undefined) return yield* Effect.die('the finished batch posted no results message')
    yield* seeText(page, '#messages', 'Lead batch')
    yield* seeText(page, '#messages', 'All counted.')

    return { page, pageErrors, invoke, thread: thread.id, storedId }
  })

describe('delegation.inMessages in a finished batch', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'off leaves the whole results message row out (no raw text, author line or empty row), while the stored message stays',
      () =>
        Effect.gen(function* () {
          const off = yield* finishedBatch(false)
          const text = yield* Effect.promise(() => off.page.locator('#messages').innerText())
          assert.notInclude(text, 'Subagent result', 'the stored report text is not drawn as prose')
          assert.notInclude(text, 'reported):', 'nor its fallback line')
          assert.notInclude(text, 'trigger:', 'nor its author line')
          assert.strictEqual(yield* Effect.promise(() => off.page.locator(`[id="messages"] [data-message-id="${off.storedId}"]`).count()), 0)
          assert.strictEqual(yield* Effect.promise(() => off.page.locator('[data-kind="delegation.results"]').count()), 0)
          assert.strictEqual(yield* Effect.promise(() => off.page.locator('[data-slot-item="delegation.results"]').count()), 0, 'no empty row')
          assert.strictEqual(yield* Effect.promise(() => off.page.locator('[data-slot-item="delegation.turn"]').count()), 0)
          // The stored message itself is untouched: its Text and Extension parts are still there.
          const stored = Schema.decodeUnknownSync(Listed)(yield* off.invoke('messages.list', { thread: off.thread, order: 'asc' })).messages
          assert.isDefined(stored.find(message => message.id === off.storedId))
        }).pipe(Effect.scoped),
      120_000,
    )

    it.effect(
      'on draws the results notice as today, with the raw stored text still left out',
      () =>
        Effect.gen(function* () {
          const on = yield* finishedBatch(true)
          yield* seeVisible(on.page, '[data-part="subagent-reported"]', 30_000)
          yield* seeText(on.page, '[data-part="subagent-reported"]', 'Subagents reported back')
          assert.strictEqual(yield* Effect.promise(() => on.page.locator('[data-part="subagent-result"]').count()), 3)
          const text = yield* Effect.promise(() => on.page.locator('#messages').innerText())
          assert.notInclude(text, 'Subagent result (', 'the raw stored text is never drawn when the notice draws')
          assert.deepStrictEqual(on.pageErrors, [])
        }).pipe(Effect.scoped),
      120_000,
    )
  })
})
