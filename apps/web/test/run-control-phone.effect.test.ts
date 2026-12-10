// @vitest-environment happy-dom
import { BrowserHost } from '@effect/ui/html'
import { maocodePreset } from '@maocode/design/preset'
import { assert, describe, it } from '@effect/vitest'
import type { ApprovalView } from '@maocode/runtime-contracts/ui'
import { pageApprovalViews } from '@maocode/web-plugin/approval-views'
import { Effect } from 'effect'
import { createStylesheet } from 'yumcss/css/create-stylesheet'
import { answerSeat, answersRow, declaredRow, declaredSeat, quietSeat, RunControl } from '../src/web/views/run-control-component.ts'
import { type RunControlFacts, runControlChannels } from '../src/web/views/run-control-facts.ts'
import { appeared } from './fixtures/appeared.ts'

/**
 * The approval card on a phone: the card mounted into `document.body`, and the stylesheet its own declarations compile
 * to read the way a browser reads it. Two answers sit under a parked approval, and a hand on a phone must reach both of
 * them: under the phone condition the row stacks and each answer is a full-width 44 px target, while a wide screen
 * keeps one row. Approve never takes focus on its own, and the preview of the change folds after eight lines behind
 * one native disclosure.
 *
 * The rules are read from the class names the card draws and the declarations it styles with — the same atoms the
 * extractor folds into the page's sheet — because a hashed atom that starts with a digit is written escaped in CSS
 * (`.\33 1bzcrdd`), which the test DOM's selector engine does not match.
 *
 * The advisory note P9 would add to the approval has not landed on `PendingApproval` (`plugins/runs/src/run-schemas.ts`
 * carries `key`, `reason`, `onReject` only), so no level and no sentence is drawn there yet.
 */

interface SheetRule {
  /** The `@media`/`@container` conditions around the rule, empty for a plain rule. */
  readonly conditions: ReadonlyArray<string>
  readonly body: string
}

/** Every rule of the atomic sheet, by selector, with the conditions around it. */
const rulesOf = (text: string): Map<string, ReadonlyArray<SheetRule>> => {
  const rules = new Map<string, Array<SheetRule>>()
  const open: Array<{ readonly header: string; readonly rule: boolean }> = []
  let header = ''
  let body = ''
  for (const character of text) {
    if (character === '{') {
      open.push({ header: header.trim(), rule: header.trim().startsWith('.') })
      header = ''
      body = ''
    } else if (character === '}') {
      const block = open.pop()
      if (block?.rule === true) {
        const conditions = open.map(frame => frame.header).filter(name => name.startsWith('@'))
        rules.set(block.header, [...(rules.get(block.header) ?? []), { conditions, body }])
      }
      header = ''
      body = ''
    } else if (open.at(-1)?.rule === true) {
      body += character
    } else {
      header += character
    }
  }
  return rules
}

const sheet = createStylesheet(maocodePreset, { tokenVariableNames: 'authored' }).generate([answersRow, answerSeat, declaredRow, declaredSeat, quietSeat])
const rules = rulesOf(sheet)

/** A class name as CSS writes it: a name that starts with a digit is escaped (`3obni5` → `\33 obni5`). */
const selectorOf = (className: string): string => `.${className.replace(/^\d/u, digit => `\\${digit.codePointAt(0)?.toString(16)} `)}`

const phoneCondition = /^@media \(max-width: 767px\)/u

/** The declarations the card's own atoms give an element, under the phone condition and outside it. */
const drawn = (element: Element): { readonly phone: string; readonly base: string } => {
  const own = element.className.split(' ').filter(className => className !== '')
  const declarations = own.flatMap(className => rules.get(selectorOf(className)) ?? [])
  const text = (kept: ReadonlyArray<SheetRule>) => kept.map(rule => rule.body).join(';')
  return {
    phone: text(declarations.filter(rule => rule.conditions.some(condition => phoneCondition.test(condition)))),
    base: text(declarations.filter(rule => rule.conditions.length === 0)),
  }
}

const parked = (content: string): RunControlFacts => ({
  scope: '',
  state: 'waitingApproval',
  reason: '',
  pendingApproval: { key: 'approval-1', reason: 'fs.write is not in the allow list' },
  pendingWait: null,
  decided: null,
  call: { tool: 'Fs write', summary: content, operation: 'fs.write', input: { path: 'notes.txt', content } },
  answering: false,
  error: '',
  mayDecide: true,
  runId: '',
  threadId: '',
  asksQuestion: false,
  question: null,
})

/** Mounts the card in the document and waits for the approval it draws. */
const mounted = (panel: string, facts: RunControlFacts, views: ReadonlyArray<ApprovalView> = []) =>
  Effect.gen(function* () {
    pageApprovalViews.provide({ views: () => views, subscribe: () => () => undefined })
    yield* Effect.addFinalizer(() => Effect.sync(() => pageApprovalViews.provide({ views: () => [], subscribe: () => () => undefined })))
    runControlChannels.of(panel).publish(facts)
    const host = document.createElement('div')
    document.body.append(host)
    yield* Effect.addFinalizer(() => Effect.sync(() => host.remove()))
    yield* BrowserHost.mountEffect(RunControl, { panel }, host, { head: false })
    yield* appeared(host, '#approval')
    return host
  })

const element = (host: Element, selector: string): HTMLElement => {
  const node = host.querySelector(selector)
  assert.instanceOf(node, HTMLElement, `${selector} is drawn`)
  return node
}

describe('the approval card on a phone', () => {
  it.effect('stacks its three answers full width at 390, each a 44 px target, and keeps one row without the phone condition', () =>
    Effect.gen(function* () {
      const host = yield* mounted('rc-phone-targets', parked('notes.txt'))
      const row = drawn(element(host, '#approval-actions'))
      assert.include(row.phone, 'flex-direction:column', 'the row stacks under the phone condition')
      assert.include(row.base, 'flex-direction:row', 'a wide screen keeps one row')
      for (const id of ['#reject', '#approve-thread', '#approve']) {
        const answer = drawn(element(host, id))
        assert.include(answer.phone, 'width:100%', `${id} takes the width of the card under the phone condition`)
        assert.include(answer.phone, 'min-height:44px', `${id} is a 44 px target under the phone condition`)
        assert.notInclude(answer.base, 'width:100%', `${id} keeps its own width on a wide screen`)
      }
    }).pipe(Effect.scoped),
  )

  it.effect('a question wait keeps Answer then Skip on one row at 390, each a 44 px half of it', () =>
    Effect.gen(function* () {
      const host = yield* mounted(
        'rc-phone-question',
        {
          ...parked('notes.txt'),
          pendingApproval: { key: 'approval-q', reason: 'codex asks: Which style?', request: { tool: 'question', agent: 'codex', cwd: null, digest: 'd' } },
          call: null,
          asksQuestion: true,
        },
        [
          {
            _tag: 'ApprovalView',
            plugin: 'codex',
            id: 'codex.approval.question',
            tool: 'question',
            decide: false,
            question: true,
            actions: [
              { label: 'Skip', command: 'runs.approve', input: {}, quiet: true, hint: 'The agent continues without an answer' },
              { label: 'Answer', command: 'page.panel.open', input: {}, primary: true, formLabel: 'Open in Questions' },
            ],
          },
        ],
      )
      const actions = element(host, '#approval-actions')
      assert.deepStrictEqual(
        [...actions.querySelectorAll('button')].map(button => button.textContent),
        ['Answer', 'Skip'],
        'the main answer comes first, in the DOM and on screen',
      )
      assert.notInclude(drawn(actions).phone, 'flex-direction:column', 'one row on a phone')
      for (const id of ['#approval-declared-0', '#approval-declared-1']) {
        const answer = drawn(element(host, id))
        assert.include(answer.phone, 'min-height:44px', `${id} is a 44 px target under the phone condition`)
        assert.include(answer.phone, 'flex:1 1 0', `${id} takes half the row under the phone condition`)
      }
    }).pipe(Effect.scoped),
  )

  // Council round 10 (codex-ask20): reviewers cannot see invisible padding, so a phone shows the 44 px seats' bounds.
  it.effect('Skip and See all questions after the choices show their bounds on every screen, 44 px seats on a phone', () =>
    Effect.gen(function* () {
      const host = yield* mounted(
        'rc-phone-quiet-seats',
        {
          ...parked('notes.txt'),
          pendingApproval: { key: 'approval-q', reason: 'codex asks: Which style?', request: { tool: 'question', agent: 'codex', cwd: null, digest: 'd' } },
          call: null,
          asksQuestion: true,
          question: {
            id: 'q-1',
            text: 'Which style?',
            asker: 'codex',
            options: [{ label: 'Concise', description: '' }],
            multiSelect: false,
            allowCustom: true,
          },
        },
        [
          {
            _tag: 'ApprovalView',
            plugin: 'codex',
            id: 'codex.approval.question',
            tool: 'question',
            decide: false,
            question: true,
            actions: [
              { label: 'Skip', command: 'runs.approve', input: {}, quiet: true, hint: 'The agent continues without an answer' },
              { label: 'Answer', command: 'page.panel.open', input: {}, primary: true, formLabel: 'See all questions' },
            ],
          },
        ],
      )
      for (const id of ['#approval-declared-0', '#approval-declared-1']) {
        const seat = drawn(element(host, id))
        assert.include(seat.phone, 'min-height:44px', `${id} is a 44 px target under the phone condition`)
        // Council round 11 (codex-ask20): one look on a phone and a desktop, the quiet outline on both.
        const own = element(host, id).className.split(' ').map(selectorOf)
        const outlined = [...rules].filter(([selector]) => own.some(name => selector.startsWith(`${name}:is(`))).flatMap(([, list]) => list)
        assert.isTrue(
          outlined.some(rule => rule.conditions.length === 0 && /border-color:var\(--[^)]*border\)/u.test(rule.body)),
          `${id} shows its bounds on a desktop too, over the ghost's transparent border`,
        )
        assert.notInclude(seat.base, 'min-height:44px', `${id} keeps the desktop's own height`)
      }
    }).pipe(Effect.scoped),
  )

  it.effect('folds the preview after eight lines, and the rest waits behind one disclosure', () =>
    Effect.gen(function* () {
      const written = Array.from({ length: 11 }, (_, index) => `line ${index + 1}`)
      const host = yield* mounted('rc-phone-fold', parked(written.join('\n')))
      const shown = [...element(host, '#approval-preview').querySelectorAll('[data-sign="+"]')].map(line => line.textContent)
      assert.deepStrictEqual(
        shown,
        written.slice(0, 8).map(line => `+${line}`),
        'the card shows the first eight lines as additions',
      )
      const more = element(host, '#approval-more')
      assert.strictEqual(more.tagName, 'DETAILS', 'the rest is a disclosure')
      assert.isFalse(more.hasAttribute('open'), 'the disclosure starts closed')
      assert.strictEqual(more.querySelector('summary')?.textContent, 'Show 3 more lines')
      assert.include(more.textContent ?? '', 'line 11')

      // One line is the whole change: nothing to unfold, so no disclosure is drawn.
      const short = yield* mounted('rc-phone-fold-short', parked('plan'))
      assert.strictEqual(element(short, '#approval-preview').textContent, '+plan')
      assert.isNull(short.querySelector('#approval-more'))
    }).pipe(Effect.scoped),
  )

  it.effect('never puts focus on Approve: a person asks for it, the card does not', () =>
    Effect.gen(function* () {
      const host = yield* mounted('rc-phone-focus', parked('notes.txt'))
      const approve = element(host, '#approve')
      assert.isFalse(approve.hasAttribute('autofocus'), 'Approve carries no autofocus')
      assert.notStrictEqual(document.activeElement, approve, 'Approve is not focused by the card')
      assert.notStrictEqual(document.activeElement, element(host, '#reject'), 'and neither is Reject: no answer is pre-chosen')
    }).pipe(Effect.scoped),
  )
})
