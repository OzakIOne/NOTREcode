// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Component, UiSchema } from '@effect/ui'
import { BrowserHost, Html } from '@effect/ui/html'
import { assert, describe, it } from '@effect/vitest'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { CurrentInvocation, withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { agent, human } from '@notrecode/kernel-test/invocation'
import { parseBlocks } from '@notrecode/runtime-contracts/markdown'
import { IslandEvents, IslandParams } from '@notrecode/web-plugin'
import { sharedPanelsPlugin } from '@notrecode/shared-panels'
import { sharedPanelsGet } from '@notrecode/shared-panels/contracts'
import { sharedPanelsWatch } from '@notrecode/runtime-contracts/shared-panel-feed'
import { threadsPlugin } from '@notrecode/threads'
import { type MessagePart, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { KernelClient } from '@notrecode/web-plugin/client'
import { pagePathOpeners } from '@notrecode/web-plugin/path-openers'
import { Effect, Layer, Schema, Stream } from 'effect'
import { notreuiCardOpen, notreuiSavedList, replyPartKind } from '../src/contracts.ts'
import { evaluateProgram } from '../src/lang/evaluate.ts'
import { parseProgram } from '../src/lang/parse.ts'
import { notreuiPlugin } from '../src/plugin.ts'
import { AskToEdit } from '@notrecode/web-plugin/shared-panel'
import card, { lookOnlyAskedReason, lookOnlyReason } from '../src/ui/card.ts'
import { CardState } from '../src/ui/card-chrome.ts'
import { temporaryDatabase } from '@notrecode/storage-test/database'

/** A fresh SQLite file per test; scoped to the test that created it. */
const database = temporaryDatabase('notreui.db')

/**
 * The card island mounted on a real kernel with the threads, shared panels and NOTREui plugins over SQLite: what it draws,
 * what a press keeps in the card's shared panel, and what a reply posts. `agent.run` is a stand-in that records its calls
 * (the agent plugin is not what these tests are about); `failSend` makes the next post fail.
 */

const alice = human('alice')
const sent: Array<{ readonly thread: string; readonly text: string }> = []
const runs: Array<string> = []
let failSend = false
/** The right to post refused, as members does for somebody who may only read the thread. */
let refuseOpen = false

const agentRun = defineOperation({
  id: 'agent.run',
  kind: 'mutation',
  description: 'Test stand-in for agent.run.',
  input: Schema.Struct({ threadId: Schema.String }),
  output: Schema.Struct({}),
})

const threadStandIn = definePlugin({
  id: 'thread-stand-in',
  version: '0.0.0',
  operations: [agentRun],
  setup: Effect.succeed([
    contribute(messagesSend).admit({
      name: 'record',
      guard: input =>
        Effect.sync(() => {
          if (failSend) return Verdict.deny('the thread is archived')
          sent.push({ thread: input.thread, text: input.parts.map(part => (part._tag === 'Text' ? part.text : '')).join('') })

          return Verdict.allow
        }),
    }),
    contribute(notreuiCardOpen).admit({
      name: 'reader',
      guard: () => Effect.sync(() => (refuseOpen ? Verdict.deny('needs the right to post in the thread') : Verdict.allow)),
    }),
    contribute(agentRun).impl({ name: 'record', strength: 'default', run: input => Effect.sync(() => (runs.push(input.threadId), {})) }),
  ]),
})

/** A kernel with one thread alice made. */
const start = Effect.gen(function* () {
  const kernel = yield* makeKernelWithBus([threadsPlugin, sharedPanelsPlugin(), notreuiPlugin(), threadStandIn])
  const thread = (yield* kernel.invoke(threadsCreate, { title: 'cards' }).pipe(withInvocation(alice))).id

  return { kernel, thread }
})

const clientOf = (kernel: KernelShape) =>
  KernelClient.of({
    participant: alice.participant,
    invoke: (operation, input) => kernel.invoke(operation, input).pipe(withInvocation(alice)),
    invokeById: (operation, input) => kernel.invokeEncoded(operation, input).pipe(withInvocation(alice)),
    stream: (operation, input) => kernel.stream(operation, input).pipe(Stream.provideService(CurrentInvocation, alice)),
    generations: Stream.empty,
    // A shared panel follows its values only on a live connection: this client is one from the start.
    status: Stream.concat(Stream.succeed('connected' as const), Stream.never),
    nextAttempt: Stream.empty,
    retryNow: Effect.void,
    protocol: Effect.succeed(2),
    backlog: Effect.succeed({ streams: 0, queued: 0 }),
  })

/** What the card's shared panel holds. */
const panelOf = (kernel: KernelShape, thread: string, cardKey: string) =>
  kernel.invoke(sharedPanelsGet, { thread, kind: 'notreui-card', panel: cardKey }).pipe(
    withInvocation(alice),
    Effect.map(read => read.panels[0]?.values ?? {}),
  )

/**
 * The card's stored values once they pass `test`. The view shows a change before it is saved, so a test that reads the
 * store after the view waits for the save here.
 */
const storedOnce = (kernel: KernelShape, thread: string, cardKey: string, test: (values: Effect.Success<ReturnType<typeof panelOf>>) => boolean) =>
  kernel.stream(sharedPanelsWatch, { thread, kind: 'notreui-card', id: cardKey }).pipe(
    Stream.provideService(CurrentInvocation, alice),
    Stream.mapEffect(() => panelOf(kernel, thread, cardKey)),
    Stream.filter(test),
    Stream.runHead,
  )

/** Resolves once `predicate` holds: the island's commands answer on their own fibers. */
const settled = (element: Element, predicate: () => boolean) =>
  Effect.callback<void>(resume => {
    if (predicate()) return resume(Effect.void)
    const observer = new MutationObserver(() => {
      if (!predicate()) return
      observer.disconnect()
      resume(Effect.void)
    })
    observer.observe(element, { subtree: true, childList: true, attributes: true, characterData: true })
    return Effect.sync(() => observer.disconnect())
  }).pipe(Effect.timeout('3 seconds'))

const mount = (kernel: KernelShape, params: { readonly threadId: string; readonly text: string }) =>
  Effect.gen(function* () {
    const element = yield* Effect.acquireRelease(
      Effect.sync(() => document.body.appendChild(document.createElement('div'))),
      created => Effect.sync(() => created.remove()),
    )
    const island = card.component.pipe(Component.provide([Layer.succeed(IslandParams, IslandParams.of({ threadId: params.threadId, name: 'notreui' }))]))
    yield* BrowserHost.mountEffect(island, { text: params.text, open: 'false' }, element, { head: false }).pipe(
      Effect.provideService(KernelClient, clientOf(kernel)),
    )
    // Loaded: the stored state was read, so presses are live.
    yield* settled(element, () => element.querySelector('[data-notreui-card-island]')?.getAttribute('aria-busy') === 'false')

    return element
  })

const mountCaptured = (kernel: KernelShape, params: { readonly threadId: string; readonly text: string }, onEvent: (event: IslandEvents) => void) =>
  Effect.gen(function* () {
    const element = yield* Effect.acquireRelease(
      Effect.sync(() => document.body.appendChild(document.createElement('div'))),
      created => Effect.sync(() => created.remove()),
    )
    const HostMessage = UiSchema.TaggedEnum({ Emitted: { event: IslandEvents } })
    const Host = Html.component({ name: 'CardHost', model: Schema.Struct({ count: Schema.Number }), message: HostMessage }).make({
      init: () => ({ count: 0 }),
      update: {
        Emitted: ($, { event }) => {
          onEvent(event)
          return $.evolve({ count: $.model.count + 1 })
        },
      },
      view: (h, model) =>
        h.div
          .attr('data-captured', String(model.count))
          .children(card.component(h, { props: { text: params.text, open: 'false' }, onEmit: event => HostMessage.Emitted({ event }) })),
    })
    const island = Host.pipe(Component.provide([Layer.succeed(IslandParams, IslandParams.of({ threadId: params.threadId, name: 'notreui' }))]))
    yield* BrowserHost.mountEffect(island, {}, element, { head: false }).pipe(Effect.provideService(KernelClient, clientOf(kernel)))
    yield* settled(element, () => element.querySelector('[data-notreui-card-island]')?.getAttribute('aria-busy') === 'false')

    return element
  })

const buttonNamed = (element: Element, name: string): HTMLButtonElement => {
  const found = [...element.querySelectorAll('button')].find(
    button => button.textContent?.trim() === name || button.getAttribute('aria-label') === name || button.textContent?.trim().startsWith(name) === true,
  )
  if (found === undefined) throw new Error(`no button named ${name}: ${[...element.querySelectorAll('button')].map(b => b.textContent).join(' | ')}`)
  return found
}

const choice = `root = Card("Deploy strategy", [pick])
pick = Actions([Button("Canary"), Button("Rolling")])`

describe('the notreui card island', () => {
  it.live('draws a program through the catalog, with the lines it left out folded', () =>
    Effect.gen(function* () {
      const { kernel, thread } = yield* start
      const element = yield* mount(kernel, {
        threadId: thread,
        text: 'root = Card("Weekly revenue", [Metrics([Metric("Orders", 1284, "+5%")])])\nthis line is broken',
      })
      assert.include(element.textContent, 'Weekly revenue')
      assert.include(element.textContent, 'Orders')
      assert.strictEqual(element.querySelector('[data-notreui-diagnostics]')?.getAttribute('data-notreui-diagnostics'), '1')
      assert.include(element.querySelector('[data-notreui-diagnostics] summary')?.textContent, '1 line left out')
      assert.isNotNull(element.querySelector('[data-notreui-action="expand"]'))
      assert.isNull(element.querySelector('[data-notreui-fallback]'))
    }).pipe(Effect.scoped, Effect.provide(database), Effect.provide(NodeServices.layer)),
  )

  it.live('a program that draws nothing shows its code', () =>
    Effect.gen(function* () {
      const { kernel, thread } = yield* start
      const element = yield* mount(kernel, { threadId: thread, text: 'x = 1' })
      assert.include(element.querySelector('[data-notreui-fallback] pre')?.textContent, 'x = 1')
      assert.isNull(element.querySelector('[data-notreui-action="expand"]'))
    }).pipe(Effect.scoped, Effect.provide(database), Effect.provide(NodeServices.layer)),
  )

  it.live('a once-mode pick posts the reply, starts a turn and locks the card; Change unlocks it', () =>
    Effect.gen(function* () {
      sent.length = 0
      runs.length = 0
      failSend = false
      const { kernel, thread } = yield* start
      const element = yield* mount(kernel, { threadId: thread, text: choice })
      const island = () => element.querySelector('[data-notreui-card-island]')

      buttonNamed(element, 'Canary').click()
      yield* settled(element, () => island()?.getAttribute('data-notreui-locked') === 'true' && island()?.getAttribute('aria-busy') === 'false')
      assert.deepStrictEqual(sent, [{ thread, text: 'Canary' }])
      assert.deepStrictEqual(runs, [thread])
      assert.strictEqual(element.querySelector('[data-notreui-answered]')?.getAttribute('data-notreui-answered'), 'Canary')
      assert.isTrue(buttonNamed(element, 'Rolling').disabled, 'a locked card disables its buttons')

      const cardKey = yield* CardState.key(choice)
      assert.deepStrictEqual(yield* panelOf(kernel, thread, cardKey), { locked: true, answered: ['Canary'] })

      buttonNamed(element, 'Change').click()
      yield* settled(element, () => island()?.getAttribute('data-notreui-locked') === 'false' && island()?.getAttribute('aria-busy') === 'false')
      assert.isFalse(buttonNamed(element, 'Rolling').disabled)
      const stored = yield* storedOnce(kernel, thread, cardKey, values => values['locked'] === false)
      assert.isTrue(stored._tag === 'Some', 'Change is saved')
      assert.strictEqual(sent.length, 1, 'Change sends nothing')
    }).pipe(Effect.scoped, Effect.provide(database), Effect.provide(NodeServices.layer)),
  )

  it.live('a refused post unlocks the card again and says why', () =>
    Effect.gen(function* () {
      failSend = true
      const { kernel, thread } = yield* start
      const element = yield* mount(kernel, { threadId: thread, text: choice })
      buttonNamed(element, 'Rolling').click()
      yield* settled(
        element,
        () =>
          element.querySelector('[data-notreui-error]') !== null && element.querySelector('[data-notreui-card-island]')?.getAttribute('aria-busy') === 'false',
      )
      assert.include(element.querySelector('[data-notreui-error]')?.textContent, 'The answer was not sent')
      assert.strictEqual(element.querySelector('[data-notreui-card-island]')?.getAttribute('data-notreui-locked'), 'false')
      failSend = false
    }).pipe(Effect.scoped, Effect.provide(database), Effect.provide(NodeServices.layer)),
  )

  it.live('somebody who may only read the thread sees what was answered and what is closed, changes nothing, and is told no error', () =>
    Effect.gen(function* () {
      const { kernel, thread } = yield* start
      const lunch = 'root = Card("Lunch", [Actions([Button("Pizza"), Button("Salad")])])'
      yield* kernel
        .invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text: `Two.\n\n<!--notreui\n${choice}\n-->\n\n<!--notreui\n${lunch}\n-->` }] })
        .pipe(withInvocation(agent('bot')))
      const said = (parts: ReadonlyArray<MessagePart>) => kernel.invoke(messagesSend, { thread, parts }).pipe(withInvocation(alice))
      yield* said([
        { _tag: 'Text', text: 'Canary' },
        { _tag: 'Extension', kind: replyPartKind, data: { cardKey: yield* CardState.key(choice), label: 'Canary', once: true } },
      ])
      yield* said([{ _tag: 'Text', text: 'Thanks' }])
      refuseOpen = true

      const answered = yield* mount(kernel, { threadId: thread, text: choice })
      yield* settled(answered, () => answered.querySelector('[data-notreui-answered]') !== null)
      assert.strictEqual(answered.querySelector('[data-notreui-answered]')?.getAttribute('data-notreui-answered'), 'Canary')
      assert.isTrue(buttonNamed(answered, 'Rolling').disabled, 'nothing to press')
      assert.isNull(answered.querySelector('[data-notreui-action="change"]'), 'no Change')
      assert.isNull(answered.querySelector('[data-notreui-error]'), 'no error line')

      const closed = yield* mount(kernel, { threadId: thread, text: lunch })
      const island = () => closed.querySelector('[data-notreui-card-island]')
      yield* settled(closed, () => island()?.getAttribute('data-notreui-closed') === 'true')
      assert.isTrue(buttonNamed(closed, 'Pizza').disabled, 'a closed card takes no answer')
      assert.isNull(closed.querySelector('[data-notreui-error]'), 'no error line')
    }).pipe(Effect.ensuring(Effect.sync(() => (refuseOpen = false))), Effect.scoped, Effect.provide(database), Effect.provide(NodeServices.layer)),
  )

  it.live('a card somebody may only look at draws no notice of its own and takes no answer: the thread says it once, and a press says why', () =>
    Effect.gen(function* () {
      const { kernel, thread } = yield* start
      yield* kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text: `One.\n\n<!--notreui\n${choice}\n-->` }] }).pipe(withInvocation(agent('bot')))
      refuseOpen = true

      const element = yield* mount(kernel, { threadId: thread, text: choice })
      yield* settled(element, () => buttonNamed(element, 'Canary').disabled)
      assert.isNull(element.querySelector('[data-notice]'), 'no notice on the card: the thread’s one Ask to edit line says it')
      assert.isNull(element.querySelector('[data-notreui-error]'), 'looking is not an error')
      assert.isTrue(buttonNamed(element, 'Rolling').disabled)
      // Why it is greyed: the page's tip on the card for a pointer, the same words for a screen reader, and on a press
      // (a finger has no hover) one quiet line under the card.
      const body = element.querySelector('[data-tip]')
      assert.strictEqual(body?.getAttribute('data-tip'), lookOnlyReason)
      assert.strictEqual(body?.getAttribute('aria-description'), lookOnlyReason)
      assert.isNull(element.querySelector('[data-notreui-look-only]'), 'no line before a press')
      buttonNamed(element, 'Canary').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }))
      yield* settled(element, () => element.querySelector('[data-notreui-look-only]')?.textContent === lookOnlyReason)
      // Once this page asked to edit the thread, the line points at nothing: it goes, a press does not bring it back,
      // and the tip says it was asked.
      yield* AskToEdit.sent(thread)
      yield* settled(element, () => element.querySelector('[data-notreui-look-only]') === null)
      buttonNamed(element, 'Canary').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }))
      yield* settled(element, () => element.querySelector('[data-tip]')?.getAttribute('data-tip') === lookOnlyAskedReason)
      assert.isNull(element.querySelector('[data-notreui-look-only]'))
    }).pipe(Effect.ensuring(Effect.sync(() => (refuseOpen = false))), Effect.scoped, Effect.provide(database), Effect.provide(NodeServices.layer)),
  )

  it.live('Copy program writes the program as a notreui comment; Pin saves it from its thread', () =>
    Effect.gen(function* () {
      const written: Array<string> = []
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (text: string) => (written.push(text), Promise.resolve()) } })
      const { kernel, thread } = yield* start
      const element = yield* mount(kernel, { threadId: thread, text: choice })

      // One word per concept on every width: a phone's row says Copy program too, its visible words its own name.
      const copy = buttonNamed(element, 'Copy program')
      assert.strictEqual(copy.textContent, 'Copy program')
      assert.isNull(copy.getAttribute('aria-label'))
      copy.click()
      yield* settled(element, () => element.querySelector('[role="status"]')?.textContent === 'Program copied')
      assert.deepStrictEqual(written, [`<!--notreui\n${choice}\n-->`])

      buttonNamed(element, 'Pin').click()
      yield* settled(element, () => element.querySelector('[data-notreui-action="pin"]')?.getAttribute('aria-pressed') === 'true')
      const saved = yield* kernel.invoke(notreuiSavedList, {})
      assert.deepStrictEqual(
        saved.cards.map(row => ({ title: row.title, threadId: row.threadId, source: row.source })),
        [{ title: 'Deploy strategy', threadId: thread, source: choice }],
      )
    }).pipe(Effect.scoped, Effect.provide(database), Effect.provide(NodeServices.layer)),
  )

  it('copies a program holding --> so its comment still closes at the end and draws the same text', () => {
    const source = 'root = Card("Flow", [Text("build --> test")])'
    const copied = CardState.comment(source)
    assert.strictEqual(copied, '<!--notreui\nroot = Card("Flow", [Text("build --\\> test")])\n-->')
    const [block, ...rest] = parseBlocks(`Here.\n\n${copied}`).slice(1)
    assert.deepStrictEqual(rest, [])
    assert.deepInclude(block, { _tag: 'Comment', name: 'notreui', text: 'root = Card("Flow", [Text("build --\\> test")])' })
    const drawn = evaluateProgram(parseProgram(block?._tag === 'Comment' ? block.text : ''), {
      card: { vars: {}, initials: {} },
      shared: { vars: {}, initials: {} },
    })
    assert.include(JSON.stringify(drawn.root), 'build --> test')
  })

  it('never writes a password field’s variable', () => {
    const root = {
      _tag: 'Component',
      name: 'Card',
      args: [
        'Sign in',
        [{ _tag: 'Component', name: 'Input', args: ['PIN', { _tag: 'Binding', name: 'pin', scope: 'card', value: '' }, '', { type: 'Password' }] }],
      ],
    } as const
    assert.deepStrictEqual(CardState.secrets(root as never), ['pin'])
    assert.deepStrictEqual(CardState.withoutSecrets({ pin: '1234', name: 'Ada' }, ['pin']), { name: 'Ada' })
  })

  it.live('a press on a changed file or a TestRun location runs the opener the page declares, with change: true for changes', () =>
    Effect.gen(function* () {
      const events: Array<IslandEvents> = []
      const { kernel, thread } = yield* start
      pagePathOpeners.provide(() => [
        {
          _tag: 'PathOpener',
          plugin: 'host-open',
          id: 'editor',
          title: 'Open in editor',
          command: 'page.hostopen.path',
          input: { thread: '{threadId}', path: '{path}', line: '{line}' },
        },
        {
          _tag: 'PathOpener',
          plugin: 'host-open',
          id: 'changed',
          title: 'Open changed file',
          command: 'page.hostopen.change',
          change: true,
          input: { thread: '{threadId}', path: '{path}' },
        },
      ])
      yield* Effect.addFinalizer(() => Effect.sync(() => pagePathOpeners.provide(() => [])))
      const source = [
        'root = Card("Report", [tests, files])',
        'tests = TestRun([1, 1], "1s", [["src/a.test.ts:18", "suite > fails", "boom"]])',
        'files = Changes([["src/b.ts", 12, 3, "modified"]])',
      ].join('\n')
      const element = yield* mountCaptured(kernel, { threadId: thread, text: source }, event => events.push(event))
      const location = element.querySelector('[data-failure-open="src/a.test.ts:18"]')
      assert.instanceOf(location, HTMLButtonElement)
      location.click()
      yield* settled(element, () => element.querySelector('[data-captured]')?.getAttribute('data-captured') === '1')
      const changed = element.querySelector('[data-file-change="src/b.ts"]')
      assert.instanceOf(changed, HTMLButtonElement)
      changed.click()
      yield* settled(element, () => element.querySelector('[data-captured]')?.getAttribute('data-captured') === '2')
      assert.deepStrictEqual(events, [
        IslandEvents.RunCommand({ command: 'hostopen.path', input: { thread, path: 'src/a.test.ts', line: 18 } }),
        IslandEvents.RunCommand({ command: 'hostopen.change', input: { thread, path: 'src/b.ts' } }),
      ])
    }).pipe(Effect.scoped, Effect.provide(database), Effect.provide(NodeServices.layer)),
  )
})
