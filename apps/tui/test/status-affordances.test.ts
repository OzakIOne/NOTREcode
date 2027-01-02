import { assert, describe, it } from '@effect/vitest'
import type { ToolDescriptor } from '@notrecode/runtime-contracts/exposure'
import type { Message, Thread } from '@notrecode/threads/contracts'
import { type Model, TuiModel } from '../src/app/model.ts'
import { darkTheme } from '../src/app/theme.ts'
import { view } from '../src/app/view.ts'
import { Canvas } from '../src/render/screen.ts'
import { makeRawDriver } from './harness.ts'

/**
 * The status line and the panel headers are hit targets for what they name, and a footer hint group presses the key it
 * spells: a mouse reaches the picker, the keys, the mode form, the connection and the threads list. Driven
 * through raw SGR mouse reports, as a terminal sends them.
 */

const human = { id: 'local', kind: 'human' as const, installation: null }
const agent = { id: 'agent:default', kind: 'agent' as const, installation: null }

const thread = (id: string, title: string, updatedAt: number): Thread => ({
  id,
  title,
  project: null,
  createdBy: human,
  createdAt: 0,
  updatedAt,
  archivedAt: null,
  forkedFrom: null,
  importedFrom: null,
})

const message = (seq: number, text: string): Message => ({
  id: 'm' + String(seq),
  thread: 't1',
  seq,
  parts: [{ _tag: 'Text', text }],
  author: seq === 1 ? human : agent,
  onBehalfOf: null,
  correlationId: 'c',
  at: 0,
})

const tool = (operation: string, description: string): ToolDescriptor => ({
  operation,
  kind: 'query',
  description,
  readOnly: true,
  destructive: false,
  inputSchema: {},
  outputSchema: {},
})

const base = (change: Partial<Model> = {}): Model => ({
  ...TuiModel.initial({ width: 80, height: 24, channel: 'local' }),
  connection: 'ready',
  me: 'local',
  threads: [thread('t1', 'Fix the flaky watcher test', 5), thread('t2', 'Port the inbox to the TUI', 4)],
  selected: 't1',
  messages: [message(1, 'Why does the watcher test flake?'), message(2, 'It races its first event with the ready line.')],
  ...change,
})

/** A press at the first cell where `text` is drawn, as the terminal reports it (1-based). */
const click = (tui: ReturnType<typeof makeRawDriver>, text: string): void => {
  const cell = tui.find(text)
  tui.bytes('\u001b[<0;' + String(cell.x + 1) + ';' + String(cell.y + 1) + 'M')
}

const statusLine = (model: Model): string => Canvas.toPlainText(view(model, darkTheme).screen).split('\n').at(-1) ?? ''

/** A press on the status line, where a footer hint or a chip whose words also appear above it is drawn. */
const clickStatus = (tui: ReturnType<typeof makeRawDriver>, text: string): void => {
  const rows = tui.screen.split('\n')
  const y = rows.length - 1
  const x = (rows[y] ?? '').indexOf(text)
  if (x === -1) throw new Error(text + ' is not on the status line:\n' + String(rows[y]))
  tui.bytes('\u001b[<0;' + String(x + 1) + ';' + String(y + 1) + 'M')
}

const operations = (tui: ReturnType<typeof makeRawDriver>): ReadonlyArray<string> =>
  tui.commands.map(command => (command._tag === 'Invoke' ? command.operation : command._tag))

describe('the status line and the panel headers open what they name', () => {
  it('a click on the agent and model chip opens the picker', () => {
    const tui = makeRawDriver(base({ choice: { agent: null, model: 'scripted/default' } }))
    click(tui, 'default · scripted/default')
    assert.strictEqual(tui.model.overlay._tag, 'Picker', 'the chip opened the picker')
  })

  it('a click on the connection dot opens the runtime details', () => {
    const tui = makeRawDriver(base({ tools: [tool('runtime.info', 'Runtime, generation and plugins.')] }))
    click(tui, '● idle')
    assert.deepStrictEqual(operations(tui), ['runtime.info'], 'the connection dot ran the details the status name')
  })

  it('without the catalog yet, the connection dot loads it and shows the row it opens', () => {
    const tui = makeRawDriver(base({ tools: null }))
    click(tui, '● idle')
    assert.strictEqual(tui.model.overlay._tag, 'Palette', 'the palette is the row that names runtime.info')
    assert.deepStrictEqual(
      tui.commands.map(command => command._tag),
      ['LoadTools'],
      'and the catalog it filters was asked for',
    )
  })

  it('a click on the plan chip opens the mode switch', () => {
    const tui = makeRawDriver(
      base({
        context: { through: 3, mode: 'plan' },
        tools: [tool('agent.mode', 'Switches a thread between build and plan.')],
      }),
    )
    click(tui, ' plan ')
    const overlay = tui.model.overlay
    assert.strictEqual(overlay._tag === 'OpForm' ? overlay.tool.operation : null, 'agent.mode', 'the plan chip opened the mode form')
  })

  it('a click on the remote marker opens the connection details', () => {
    const tui = makeRawDriver(base({ channel: 'remote', place: 'remote', tools: [tool('runtime.info', 'Runtime, generation and plugins.')] }))
    click(tui, ' remote ')
    assert.deepStrictEqual(operations(tui), ['runtime.info'], 'the remote chip ran the connection details')
  })

  it("this installation's own daemon says local, though the transport is remote; only an explicit server says remote", () => {
    const daemon = makeRawDriver(base({ channel: 'remote', place: 'local', tools: [tool('runtime.info', 'Runtime, generation and plugins.')] }))
    assert.include(statusLine(daemon.model), ' local ')
    assert.notInclude(statusLine(daemon.model), ' remote ')
    clickStatus(daemon, ' local ')
    assert.deepStrictEqual(operations(daemon), ['runtime.info'], 'the chip still opens the connection details')
    assert.include(statusLine(base({ channel: 'remote', place: 'remote' })), ' remote ', 'a --url server keeps the remote word')
    assert.strictEqual(TuiModel.initial({ width: 80, height: 24, channel: 'remote' }).place, 'remote', 'the place defaults to the channel')
  })

  it('a click on the thread title takes the thread list, with the sidebar shown where it was hidden', () => {
    const tui = makeRawDriver(base({ panes: { intent: 'transcript' } }))
    click(tui, 'Fix the flaky watcher test')
    assert.strictEqual(tui.model.focus, 'sidebar', 'the title names the thread, and the sidebar lists threads')
    assert.strictEqual(tui.model.panes.intent, 'threads', 'and the list it names takes the width')
  })

  it('a click on the ? keys hint asks for the keys', () => {
    const tui = makeRawDriver(base({ width: 120 }))
    clickStatus(tui, '? keys')
    assert.strictEqual(tui.model.overlay._tag, 'Help', 'the ? hint asked for the keys')
  })

  it('a click on a hint presses its key, and a release presses nothing', () => {
    const tui = makeRawDriver(base({ composer: { text: 'go on', caret: 5 } }))
    const rows = tui.screen.split('\n')
    const y = rows.length - 1
    const x = (rows[y] ?? '').indexOf('enter send') + 1
    tui.bytes('\u001b[<0;' + String(x) + ';' + String(y + 1) + 'm')
    assert.strictEqual(tui.model.composer.text, 'go on', 'a release is not a press')
    tui.bytes('\u001b[<0;' + String(x) + ';' + String(y + 1) + 'M')
    assert.strictEqual(tui.model.composer.text, '', 'enter sent what was typed')
  })
})

/**
 * A plugin's status item (additions A7, `StatusItem`): data the web status bar, this status line and `notre status` all
 * draw from one declaration. The TUI reads the items once connected and again when a turn ends, and draws each text.
 */
describe('a contributed status item', () => {
  it('draws its label on the status line, and nothing once its text is gone', () => {
    // Like every number on the line it yields to the keys of what the person is doing: a wide terminal has room for both.
    const shown = base({ width: 140, statusItems: [{ id: 'watchtower.new', text: 'Watchtower · 3 new', tone: null }] })
    assert.include(statusLine(shown), 'Watchtower · 3 new')
    assert.notInclude(statusLine(base({ width: 140, statusItems: [] })), 'Watchtower')
  })

  it('gives a warning its place before the items that only report, which keep their order', () => {
    const statusItems: Model['statusItems'] = [
      { id: 'runs.at-work', text: '1 waiting', tone: null },
      { id: 'inbox.unread', text: '2 unread', tone: 'accent' },
      { id: 'budgets.spend', text: 'budget 100%', tone: 'warning' },
      { id: 'health.failing', text: '1 failing', tone: 'danger' },
    ]
    const wide = statusLine(base({ width: 200, statusItems }))
    const places = ['budget 100%', '1 failing', '1 waiting', '2 unread'].map(text => wide.indexOf(text))
    assert.notInclude(places, -1)
    assert.deepStrictEqual(
      places,
      places.toSorted((left, right) => left - right),
    )
    // Where the width takes one item only, the count is what leaves the line, not the warning.
    const narrow =
      Array.from({ length: 160 }, (_, index) => statusLine(base({ width: 40 + index, statusItems }))).find(line => /budget|waiting/u.test(line)) ?? ''
    assert.include(narrow, 'budget 100%')
    assert.notInclude(narrow, '1 waiting')
  })

  it('is read once connected and again when a turn ends', () => {
    const tui = makeRawDriver(base({ connection: 'connecting' }))
    tui.send({ _tag: 'Connected', me: 'local' })
    assert.include(operations(tui), 'LoadStatusItems')
    tui.send({ _tag: 'StatusItemsLoaded', thread: tui.model.selected, items: [{ id: 'watchtower.new', text: 'Watchtower · 3 new', tone: 'accent' }] })
    assert.deepStrictEqual(tui.model.statusItems, [{ id: 'watchtower.new', text: 'Watchtower · 3 new', tone: 'accent' }])
  })

  it('is read again when the run it counts starts or parks, not only when one ends', () => {
    // A run's state is what the bar's chip counts (`runs.statusLines`, which names `runs.watchLifecycle` as its trigger):
    // read only at the end, the line keeps whatever the run was when it was last read, which is the queue it sat in.
    const started = makeRawDriver(base({ run: { runId: 'r1', state: 'queued', step: 0 } }))
    started.send({ _tag: 'RunState', runId: 'r1', state: 'running', reason: null })
    assert.include(operations(started), 'LoadStatusItems', 'the bar learns the run started')

    const parked = makeRawDriver(base({ run: { runId: 'r1', state: 'running', step: 1 } }))
    parked.send({ _tag: 'RunState', runId: 'r1', state: 'waiting', reason: null })
    assert.include(operations(parked), 'LoadStatusItems', 'and that it parked on an event')
  })
})
