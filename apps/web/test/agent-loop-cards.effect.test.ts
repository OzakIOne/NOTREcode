// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { temporaryDatabase } from '@maocode/kernel-test/database'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, Layer } from 'effect'
import { appeared } from './fixtures/appeared.ts'
import { pluginSlots } from './fixtures/plugin-slots.ts'

/**
 * The agent loop's timeline slot bodies on the plugin UI API (`plans/30-effect-ui.md`, phase 2b), mounted as the page
 * mounts them (`fixtures/plugin-slots.ts`); the plugin's own tests assert its producer declares the module.
 */

const question = (status: 'open' | 'answered') => ({
  id: 'q-1',
  question: 'Ship it today?',
  options: [
    { label: 'Yes', preview: '<p>Today: ship the card</p>' },
    { label: 'No', description: 'wait for review', preview: '<p>Review first</p>' },
  ],
  multiSelect: false,
  allowCustom: true,
  preview: null,
  status,
  answer: status === 'answered' ? { selected: ['Yes'], custom: null } : null,
})

const turn = {
  runId: 'r-1',
  line: 'ran 1 command · edited 1 file · 4s',
  source: 'fold',
  counts: { commands: 1, searches: 0, otherCalls: 0, edited: ['src/a.ts'], read: [] },
}
const timing = { callId: 'c-1', startedAt: Date.UTC(2026, 10, 29, 13, 2, 11), endedAt: Date.UTC(2026, 10, 29, 13, 2, 12, 200), durationMs: 1200 }

/** The layout plugin keeps its layouts in SQLite: a fresh file per test. */
const services = Layer.provideMerge(temporaryDatabase('agent-loop-cards.db'), NodeServices.layer)

const card = { slot: 'timeline.card:questions.ask', id: 'questions.card', module: 'ui/question-card.js' }
const footer = { slot: 'timeline.turn.footer', id: 'turn-summary.footer', module: 'ui/turn-footer.js' }
const meta = { slot: 'timeline.tool.meta', id: 'turn-summary.tool-meta', module: 'ui/tool-meta.js' }

const cards = pluginSlots({
  plugin: 'agent-loop',
  folder: 'plugins/agent-loop',
  modules: [card, footer, meta],
  fixtures: [
    { operation: 'questions.get', reply: { ok: true, output: question('open') } },
    { operation: 'questions.answer', reply: { ok: true, output: question('answered') } },
    { operation: 'turns.summary', reply: { ok: true, output: { turns: [turn] } } },
    { operation: 'turns.timing', reply: { ok: true, output: { calls: [timing] } } },
  ],
})

describe('the agent loop timeline bodies on Effect UI', () => {
  it.effect('the question card reads its question by call id, and the person picks and answers it', () =>
    Effect.gen(function* () {
      const { mount } = yield* cards
      const shown = yield* mount(card, { threadId: 't-1', callId: 'call-7' })
      yield* appeared(shown, 'section[data-question="open"]')
      const yes = [...shown.querySelectorAll('[aria-label="Choices"] button')].find(button => button.textContent === 'Yes')
      // Not chosen yet: the choice carries no `aria-pressed` at all, as the Foldkit card drew it.
      assert.isFalse(yes?.hasAttribute('aria-pressed'))
      const answer = [...shown.querySelectorAll('button')].find(button => button.textContent === 'Answer')
      assert.isTrue(answer instanceof HTMLButtonElement && answer.disabled, 'nothing is chosen yet')
      if (yes instanceof HTMLElement) yes.click()
      yield* appeared(shown, 'button[aria-pressed="true"]')
      // A choice's own preview draws in the same sandboxed, no-network frame as the question's.
      const choices = shown.querySelector('[aria-label="Choices"]')
      const previews = [...(choices?.querySelectorAll('iframe') ?? [])]
      assert.strictEqual(previews.length, 2, 'one preview per option that carries one')
      for (const frame of previews) {
        assert.strictEqual(frame.getAttribute('sandbox'), 'allow-scripts')
        const srcdoc = frame.getAttribute('srcdoc') ?? ''
        assert.include(srcdoc, "default-src 'none'")
        assert.include(srcdoc, '--mao-color-bg:')
      }
      const ready = [...shown.querySelectorAll('button')].find(button => button.textContent === 'Answer')
      assert.isTrue(ready instanceof HTMLButtonElement && !ready.disabled)
      if (ready instanceof HTMLElement) ready.click()
      const done = yield* appeared(shown, '[data-answer]')
      assert.strictEqual(done.textContent, 'Answered: Yes')
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  it.effect('the turn footer draws the line turns.summary folds, with the files it touched as its title', () =>
    Effect.gen(function* () {
      const { mount } = yield* cards
      const line = yield* appeared(yield* mount(footer, { threadId: 't-1', runId: 'r-1' }), '[data-turn-summary="fold"]')
      assert.strictEqual(line.textContent, turn.line)
      assert.strictEqual(line.getAttribute('data-tip'), 'edited src/a.ts')
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  it.effect('a counted line of other tool calls only stays quiet: the fold above says the same (dogfood 2026-12-04 #7)', () =>
    Effect.gen(function* () {
      const others = {
        runId: 'r-2',
        line: '1 other tool call · 20s',
        source: 'counts',
        counts: { commands: 0, searches: 0, otherCalls: 1, edited: [], read: [] },
      }
      const { mount } = yield* pluginSlots({
        plugin: 'agent-loop',
        folder: 'plugins/agent-loop',
        modules: [footer],
        fixtures: [{ operation: 'turns.summary', reply: { ok: true, output: { turns: [others] } } }],
      })
      const quiet = yield* appeared(yield* mount(footer, { threadId: 't-1', runId: 'r-2' }), '[data-turn-summary="quiet"]')
      assert.strictEqual(quiet.textContent, '')
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  it.effect('a finished tool call shows how long it took, its start in the tooltip', () =>
    Effect.gen(function* () {
      const { mount } = yield* cards
      const done = yield* appeared(yield* mount(meta, { threadId: 't-1', callId: 'c-1' }), '[data-tool-timing="done"]')
      assert.strictEqual(done.textContent, '1.2s')
      assert.strictEqual(done.getAttribute('data-tip'), new Date(timing.startedAt).toISOString())
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  it.effect('a row the timeline says ended never shows the running read another row cached before it ended', () =>
    Effect.gen(function* () {
      // Every row of a thread shares one turns.timing read for a few seconds: the first row read it while the call ran.
      let ended = false
      const running = { ...timing, endedAt: null, durationMs: null }
      const { mount } = yield* pluginSlots({
        plugin: 'agent-loop',
        folder: 'plugins/agent-loop',
        modules: [meta],
        fixtures: [],
        invokeById: operation =>
          operation === 'turns.timing' ? Effect.sync(() => ({ calls: [ended ? timing : running] })) : Effect.fail(new Error(operation)),
      })
      yield* appeared(yield* mount(meta, { threadId: 't-1', callId: 'c-1', status: 'running' }), '[data-tool-timing="running"]')
      ended = true
      // The turn ended: its rows draw again, in their group, now settled.
      const settled = yield* mount(meta, { threadId: 't-1', callId: 'c-1', status: 'done' })
      const first = yield* appeared(settled, '[data-tool-timing="running"], [data-tool-timing="done"]')
      assert.strictEqual(first.getAttribute('data-tool-timing'), 'done')
      assert.strictEqual(first.textContent, '1.2s')
    }).pipe(Effect.scoped, Effect.provide(services)),
  )
})
