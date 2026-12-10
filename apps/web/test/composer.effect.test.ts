// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { Composer, ComposerEvents, Editor, ComposerMessage, Mentions, SharedDraft, receive } from '../src/web/views/composer-component.ts'
import { ComposerTray, ComposerTrayEvents, ComposerTrayMessage, TrayScroll } from '../src/web/views/composer-tray-component.ts'
import { type ComposerFacts, composerAnswers, composerChannels } from '../src/web/views/composer-facts.ts'
import { runControlChannels } from '../src/web/views/run-control-facts.ts'

/**
 * A thread tab's composer field as an Effect UI component (`plans/30-effect-ui.md`, phase 3): its keys tell the
 * thread view what to do, and the facts it draws arrive on the tab's own channel. Each case uses a panel id of its own,
 * as two tabs do, so no case reads another's facts.
 */

const facts = (seed: Partial<ComposerFacts> = {}): ComposerFacts => ({
  busyEnter: 'queue',
  scope: '',
  threadId: 't1',
  draft: '',
  recalling: false,
  busy: false,
  answerWait: false,
  runId: '',
  pending: [],
  ...seed,
})

const field = Locator.attr('id', 'message-draft')

/** A composer on `panel` whose thread view drew `seed`: the mention host and the caret container are mounted. */
const opened = (panel: string, seed: Partial<ComposerFacts> = {}) =>
  Effect.gen(function* () {
    composerChannels.of(panel).publish(facts(seed))
    const s = yield* HtmlScene.make(Composer, { panel })
    s.expectMount(Mentions({}))
    const threadId = seed.threadId ?? 't1'
    if (threadId !== '') s.expectMount(SharedDraft({ threadId }))
    return s
  })

describe('the composer reports what the person does', () => {
  it.effect('typing reports every edit; Enter sends; Shift+Enter keeps typing', () =>
    Effect.gen(function* () {
      const s = yield* opened('p-enter')
      s.fireElement(Editor, field, 'draft-input', { value: 'hello' }).emitted(ComposerEvents.Typed({ value: 'hello' }))
      s.keydown(field, 'Enter', { shift: true }).expectIgnored()
      s.keydown(field, 'Enter').emitted(ComposerEvents.Submitted())
    }),
  )

  it.effect('↑, ↓ and Escape walk the recall of earlier messages: the thread view picks the message (DSH prompt recall)', () =>
    Effect.gen(function* () {
      const s = yield* opened('p-recall')
      s.fireElement(Editor, field, 'draft-recall', { step: 'older' }).emitted(ComposerEvents.Recalled({ step: 'older' }))
      s.fireElement(Editor, field, 'draft-recall', { step: 'newer' }).emitted(ComposerEvents.Recalled({ step: 'newer' }))
      s.fireElement(Editor, field, 'draft-recall', { step: 'leave' }).emitted(ComposerEvents.Recalled({ step: 'leave' }))
    }),
  )

  it.effect('`/` is a character the field keeps: the slash menu completes it in the card, ⌘K is the command list', () =>
    Effect.gen(function* () {
      const s = yield* opened('p-slash')
      s.keydown(field, '/').expectIgnored()
      s.fireElement(Editor, field, 'draft-input', { value: '/' }).emitted(ComposerEvents.Typed({ value: '/' }))
    }),
  )

  it.effect('while a turn runs: Enter queues, Alt+Enter steers and Mod+Enter sends now (DSH)', () =>
    Effect.gen(function* () {
      const s = yield* opened('p-busy', { busy: true, runId: 'r1', draft: 'more' })
      s.expect(field).toHaveAttribute('placeholder', 'Queue a message for after this turn')
      s.keydown(field, 'Enter', { meta: true }).emitted(ComposerEvents.SubmittedNow())
      s.keydown(field, 'Enter', { alt: true }).emitted(ComposerEvents.Submitted())
      s.keydown(field, 'Enter').emitted(ComposerEvents.SubmittedQueue())
    }),
  )

  it.effect('while the turn waits on a question it asked, the field offers a message as the second way, not that a message queues', () =>
    Effect.gen(function* () {
      const s = yield* opened('p-asks', { busy: true, answerWait: true, runId: 'r1' })
      s.expect(field).toHaveAttribute('placeholder', 'Or write a message')
    }),
  )

  // Council round 9 (codex-ask18): one text input while a question waits. The field answers the question its run waits on
  // (its own words allowed, the reader may answer), says so in a chip whose × writes a message instead, and hands its
  // sends to the question card through the tab's answer channel, which answers with its picks.
  it.effect('while a question takes its own words, the field says "Answering codex", sends the draft as the answer, and its × writes a message instead', () =>
    Effect.gen(function* () {
      const s = yield* opened('p-answering', { busy: true, answerWait: true, runId: 'r1', draft: 'Shorter' })
      const answers = composerAnswers.of('p-answering')
      const question = { id: 'q-1', text: 'Which style?', asker: 'codex', options: [], multiSelect: false, allowCustom: true }
      const pendingApproval = {
        key: 'approval:q-1',
        reason: 'codex asks: Which style?',
        request: { tool: 'question', agent: 'codex', cwd: null, digest: 'd-1' },
      }
      const run = {
        ...runControlChannels.of('p-answering').current(),
        state: 'waitingApproval',
        asksQuestion: true,
        mayDecide: true,
        pendingApproval,
        question,
      }
      s.subscription('run', ComposerMessage.ReceivedRun({ run }))
      s.expect(Locator.attr('data-part', 'composer-answering')).toHaveText('Answering codex')
      s.expect(field).toHaveAttribute('placeholder', 'Type your own answer…')
      assert.strictEqual(answers.current().as, 'codex')
      // Enter answers: the words go to the card, and the field empties instead of queueing a message.
      s.keydown(field, 'Enter').emitted(ComposerEvents.Typed({ value: '' }))
      assert.deepStrictEqual([answers.current().custom, answers.current().sent], ['Shorter', 1])
      s.click(Locator.attr('id', 'composer-answering-close'))
      assert.strictEqual(answers.current().dismissed, 'q-1')
      s.expect(Locator.attr('data-part', 'composer-answering')).toBeAbsent()
      s.expect(field).toHaveAttribute('placeholder', 'Or write a message')
      s.subscription('facts', ComposerMessage.Received({ facts: facts({ busy: true, answerWait: true, runId: 'r1', draft: 'Later' }) }))
      s.keydown(field, 'Enter').emitted(ComposerEvents.SubmittedQueue())
      assert.strictEqual(answers.current().sent, 1, 'a normal message: the question still waits')
      // A reader who may not answer never draws the chip.
      s.subscription('run', ComposerMessage.ReceivedRun({ run: { ...run, question: { ...question, id: 'q-2' }, mayDecide: false } }))
      s.expect(Locator.attr('data-part', 'composer-answering')).toBeAbsent()
    }),
  )

  it.effect("a pending file shows in the tray, the attachment row's core item, and can be removed", () =>
    Effect.gen(function* () {
      composerChannels.of('p-files').publish(facts())
      const s = yield* HtmlScene.make(ComposerTray, { panel: 'p-files' })
      s.expect(Locator.attr('id', 'attachment-tray')).toHaveAttribute('hidden', '')
      s.subscription(
        'facts',
        ComposerTrayMessage.Received({
          facts: facts({
            pending: [
              { name: 'notes.txt', mediaType: 'text/plain', size: 2048, dataUrl: 'data:,' },
              { name: 'chart.png', mediaType: 'image/png', size: 4096, dataUrl: 'data:image/png;base64,AA==' },
            ],
          }),
        }),
      )
      // DSH's strip: a tile per file, scrolled by its own ‹ ›.
      s.expectMount(TrayScroll({}))
      s.expect(Locator.attr('data-part', 'pending-file')).toHaveCount(2)
      s.expect(Locator.attr('data-part', 'file-name')).toHaveText('notes.txt')
      // An image's tile opens the gallery on it; a file's has none to open.
      s.click(HtmlLocator.role('button', { name: 'Open Image 1, chart.png' })).emitted(ComposerTrayEvents.OpenedPending({ index: 1 }))
      s.click(HtmlLocator.role('button', { name: 'Remove notes.txt' })).emitted(ComposerTrayEvents.RemovedFile({ index: 0 }))
    }),
  )

  it.effect('each image tile carries its number, as a caption and a #n badge, counting images only (owner round 33, items 12/13)', () =>
    Effect.gen(function* () {
      composerChannels.of('p-numbers').publish(facts())
      const s = yield* HtmlScene.make(ComposerTray, { panel: 'p-numbers' })
      s.subscription(
        'facts',
        ComposerTrayMessage.Received({
          facts: facts({
            pending: [
              { name: 'chart.png', mediaType: 'image/png', size: 4096, dataUrl: 'data:image/png;base64,AA==' },
              { name: 'notes.txt', mediaType: 'text/plain', size: 2048, dataUrl: 'data:,' },
              { name: 'diagram.webp', mediaType: 'image/webp', size: 4096, dataUrl: 'data:image/webp;base64,AA==' },
            ],
          }),
        }),
      )
      s.expectMount(TrayScroll({}))
      const second = Locator.attr('data-image-number', '2')
      s.expect(Locator.attr('data-image-number')).toHaveCount(2)
      s.expect(Locator.inside(second, Locator.attr('data-part', 'image-caption'))).toHaveText('Image 2')
      s.expect(Locator.inside(second, Locator.attr('data-part', 'image-badge'))).toHaveText('#2')
      s.expect(Locator.inside(Locator.attr('data-image-number', '1'), Locator.attr('data-part', 'image-caption'))).toHaveText('Image 1')
      s.click(HtmlLocator.role('button', { name: 'Open Image 2, diagram.webp' })).emitted(ComposerTrayEvents.OpenedPending({ index: 2 }))
    }),
  )

  it.effect('another tab draws its own ids, and a new thread asks for anything', () =>
    Effect.gen(function* () {
      composerChannels.of('p-other').publish(facts({ scope: 'p-other', threadId: '' }))
      const s = yield* HtmlScene.make(Composer, { panel: 'p-other' })
      s.expectMount(Mentions({}))
      s.expect(Locator.attr('id', 'message-draft--p-other')).toHaveAttribute('placeholder', 'Ask anything   @ mention · / commands')
      s.expect(Locator.attr('id', 'message-draft')).toBeAbsent()
    }),
  )
})

describe('the draft the thread view draws back', () => {
  const model = { facts: facts(), draft: 'ab', echoes: ['a', 'ab'] }

  it('a late echo of the person’s own typing leaves the field alone', () => {
    const next = receive(model, facts({ draft: 'a' }))
    assert.strictEqual(next.draft, 'ab')
    assert.deepStrictEqual(next.echoes, ['ab'])
  })

  it('the drawn draft catching up clears the echoes', () => {
    assert.deepStrictEqual(receive(model, facts({ draft: 'ab' })).echoes, [])
  })

  it('any other draft — a command typed it, a send cleared it — replaces the field', () => {
    assert.strictEqual(receive(model, facts({ draft: '' })).draft, '')
    assert.strictEqual(receive(model, facts({ draft: 'from a command' })).draft, 'from a command')
  })

  it.effect('a drawn draft reaches the field without a remount', () =>
    Effect.gen(function* () {
      const s = yield* opened('p-command')
      s.subscription('facts', ComposerMessage.Received({ facts: facts({ draft: 'typed by page.composer.type' }) }))
      s.expect(field).toHaveValue('typed by page.composer.type')
    }),
  )
})
