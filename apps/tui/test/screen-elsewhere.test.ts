import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import type { Schema } from 'effect'
import elsewhereScreen from '@maocode/runs/tui/elsewhere'
import { Effect, FileSystem, Path } from 'effect'
import { type Model, type Msg, TuiModel } from '../src/app/model.ts'
import { Slash } from '../src/app/slash.ts'
import { darkTheme } from '../src/app/theme.ts'
import { ScreenRegistry } from '../src/app/screens/index.ts'
import { Update } from '../src/app/update.ts'
import { view } from '../src/app/view.ts'
import { Canvas } from '../src/render/screen.ts'

/**
 * What runs elsewhere (`plans/04-federation-multiplayer.md`, batch T): `runs.elsewhere` reads, without one network call, every
 * source this installation already holds — its servers, the machines it paired, the fleet's workers, the shared threads
 * cached from a peer, the team feed cached from a teammate (`team.requests` aside) — and `p` probes them, which is the
 * only press that spends time on the network. The frames below come from the real transition and the real view, so a row
 * here is a row the terminal draws; a remote connection offers the screen only while it exposes `runs.elsewhere`.
 *
 * The screen counts answers, not rows: a `null` source means nothing checked that place, so an empty answer says which
 * scope it covers instead of claiming nothing runs, and a partial answer says who answered, who is active and who stayed
 * silent. A cached share and a local worker row are things this installation keeps, not a peer's answer, so they are
 * labeled and never counted as one.
 */

const threadResource = 'mao://z6Mkowner/thread/t-1'

// A plugin screen is in the registry once its module loaded, which is what opening it does.
ScreenRegistry.remember(elsewhereScreen)

const key = (id: string): Msg => ({ _tag: 'Input', event: { _tag: 'Key', key: { id, text: '' } } })
const char = (text: string): Msg => ({ _tag: 'Input', event: { _tag: 'Key', key: { id: 'char', text } } })

const tool = (operation: string) => ({
  operation,
  kind: 'query' as const,
  description: 'What runs elsewhere.',
  readOnly: true,
  destructive: false,
  inputSchema: {},
  outputSchema: {},
})

const model = (options: { readonly exposed: boolean; readonly channel?: 'local' | 'remote' }): Model => ({
  ...TuiModel.initial({ width: 80, height: 24, channel: options.channel ?? 'local' }),
  connection: 'ready',
  me: 'local',
  tools: options.exposed ? [tool('runs.elsewhere')] : [tool('threads.list')],
  focus: 'composer',
})

const type = (start: Model, text: string): Model => {
  let next = start
  for (const character of text) next = Update.apply(next, char(character)).model
  return next
}

const sharedThread = { owner: 'Ada', threadId: threadResource, title: 'Fix the watcher race', state: 'running', updatedAt: 0 }

/**
 * What this installation already knows, in the shape `runs.elsewhere` really answers (`ElsewhereReport`, decoded by the
 * operation's own schema in the screen): a paired server, a peer that did not answer, one shared thread, no probe.
 */
const cached: Schema.Json = {
  servers: [{ name: 'vps' }],
  machines: null,
  workers: null,
  shared: [sharedThread],
  team: null,
  runs: null,
  unreachable: [{ name: 'studio', reason: 'Run `mao pairing list` on that machine and reopen the app.' }],
}

/** The same sources once a probe answered: the run the studio machine is on joins the shared thread. */
const probed: Schema.Json = {
  servers: [{ name: 'vps' }],
  machines: null,
  workers: null,
  shared: [sharedThread],
  team: null,
  runs: [{ owner: 'studio', threadId: 'mao://z6Mkpeer/thread/t-9', title: 'Probe the watcher', state: 'running', updatedAt: 0 }],
  unreachable: [],
}

/** A partial probe: one peer answered with a live run, one shared thread is cached, one machine stayed silent. */
const partial: Schema.Json = {
  servers: [{ name: 'vps' }],
  machines: null,
  workers: null,
  shared: [sharedThread],
  team: null,
  runs: [{ owner: 'studio', threadId: 'mao://z6Mkpeer/thread/t-9', title: 'Probe the watcher', state: 'running', updatedAt: 0 }],
  unreachable: [{ name: 'studio', reason: 'Run `mao pairing list` on that machine and reopen the app.' }],
}

const teamThread = { owner: 'Bo', threadId: 'mao://z6Mkbo/thread/t-7', title: 'Split the quota ledger', state: 'running', updatedAt: 0 }

/**
 * The same sources once a check answered some of them: the held share answered idle, the paired server's check stopped
 * before it answered, the team row is the feed's cache of a run, and the fleet worker counts its own outstanding request.
 * Only the check's own answers are answers; the worker's slots and the cached team run are this installation's
 * bookkeeping, and they say nothing on Ada's or Bo's behalf.
 */
const answered: Schema.Json = {
  servers: [{ name: 'vps' }],
  machines: null,
  workers: [{ id: 'w-1', slots: 2, outstanding: 1, draining: false }],
  shared: [sharedThread],
  team: [teamThread],
  runs: [],
  probes: {
    [`shared:Ada:${threadResource}`]: { state: 'idle' },
    'server:vps': { state: 'pending', hint: 'the check stopped before this source answered: ask again' },
  },
  unreachable: [],
}

/** `runs: null`: nothing asked a peer, and no source names a place. Never the same answer as a probe's empty list. */
const nothing: Schema.Json = { servers: null, machines: null, workers: null, shared: null, team: null, runs: null, unreachable: [] }

/** `runs: []`: a probe ran and no peer reported active work. */
const probedNothing: Schema.Json = { servers: null, machines: null, workers: null, shared: null, team: null, runs: [], unreachable: [] }

/** The frame the view really draws for a model, as the terminal shows it. */
const frameOf = (start: Model): string => Canvas.toPlainText(view(start, darkTheme).screen)

/** `/elsewhere` opened and answered with `output`, through the real transition. */
const screenWith = (output: Schema.Json): Model =>
  Update.apply(Update.apply(type(model({ exposed: true }), '/elsewhere'), key('return')).model, {
    _tag: 'ScreenLoaded',
    at: 0,
    id: 'elsewhere',
    query: '',
    output,
  }).model

/** The result `p` shows over `output`, as the terminal draws it. */
const probeOf = (output: Schema.Json) => {
  const asked = Update.apply(screenWith(cached), char('p'))
  const command = asked.commands[0]
  assert.strictEqual(command?._tag, 'ScreenAction')
  if (command?._tag !== 'ScreenAction') return expect.fail('p runs an action')
  const text = command.format?.(output) ?? ''
  const result = Update.apply(asked.model, {
    _tag: 'ScreenActionDone',
    id: 'elsewhere',
    operation: 'runs.elsewhere',
    text,
    isError: false,
    after: 'result',
    input: { probe: true },
    pollMs: 0,
    patch: false,
  }).model
  return { text, frame: frameOf(result) }
}

describe('the elsewhere screen', () => {
  it('the /elsewhere name appears on this installation, and on a remote only while it offers runs.elsewhere', () => {
    const names = (options: { readonly exposed: boolean; readonly channel?: 'local' | 'remote' }) =>
      Slash.rows({ ...model(options), composer: { text: '/', caret: 1 } }).map(row => row.name)
    assert.include(names({ exposed: false }), 'elsewhere', 'this installation lists it, and the screen says how to turn its plugin on')
    assert.include(names({ exposed: true }), 'elsewhere')
    assert.notInclude(names({ exposed: false, channel: 'remote' }), 'elsewhere', 'a remote shows no dead screen')
    assert.include(names({ exposed: true, channel: 'remote' }), 'elsewhere')
  })

  it('reads runs.elsewhere without a probe, and groups what it already knows by source', () => {
    const opened = Update.apply(type(model({ exposed: true }), '/elsewhere'), key('return'))
    assert.deepStrictEqual(opened.commands, [{ _tag: 'LoadScreen', id: 'elsewhere', operation: 'runs.elsewhere', input: {}, query: '' }])
    const screen = screenWith(cached)
    if (screen.overlay._tag !== 'Screen') return expect.fail('the screen overlay is open')
    assert.deepStrictEqual(
      screen.overlay.rows.map(row => row.section),
      ['servers', 'machines', 'threads'],
    )
    assert.deepStrictEqual(
      screen.overlay.rows.map(row => row.label),
      ['· vps', '✗ studio', '▶ Fix the watcher race'],
    )
    // The report's own ids key the rows, so two rows from two sources never collide and the thread a row names is data.
    assert.deepStrictEqual(
      screen.overlay.rows.map(row => row.key),
      ['server:vps', 'unreachable:studio', `shared:Ada:${threadResource}`],
    )
    assert.include(screen.overlay.rows[1]?.detail ?? '', 'Run `mao pairing list`', 'a silent machine names the next step')
    assert.include(screen.overlay.rows[2]?.detail ?? '', 'cached share', 'a cached thread says it is cached, not answered')

    const frame = frameOf(screen)
    assert.include(frame, 'Elsewhere · servers · 3', 'the title names the section Tab is in and the source count')
    assert.include(frame, '✗ studio')
    assert.include(frame, '[p] Probe  [esc] close', 'p is the one press that spends time on the network')
  })

  it('p probes every source once and counts the answers apart', () => {
    const asked = Update.apply(screenWith(cached), char('p'))
    const command = asked.commands[0]
    assert.strictEqual(command?._tag, 'ScreenAction')
    if (command?._tag !== 'ScreenAction') return
    assert.strictEqual(command.operation, 'runs.elsewhere')
    assert.deepStrictEqual(command.input, { probe: true })
    assert.strictEqual(command.after, 'result')

    const { text, frame } = probeOf(probed)
    assert.include(
      text,
      'probed · 3 known · 1 answered · 2 active · 0 unanswered',
      'the result says it probed, how many places it knows, how many answered, run, and stayed silent',
    )
    assert.include(text, '▶ Probe the watcher · studio', 'the run the probe found is listed with the machine it runs on')
    assert.include(frame, 'runs.elsewhere', 'the result names the operation it ran')
    assert.include(frame, '1 answered')
    assert.include(frame, '[esc] close', 'the result names the key that returns to the rows')
  })

  it('a partial probe counts what answered, what is active and what stayed silent, apart', () => {
    const { text } = probeOf(partial)
    assert.include(text, 'probed · 4 known · 1 answered · 2 active · 1 unanswered')
    assert.include(
      text,
      '✗ studio · did not answer — Run `mao pairing list`',
      'a place that did not answer says so on its own row, with the step that unblocks it',
    )
    assert.include(text, '▶ Fix the watcher race · Ada · cached share', 'a cached share stays labeled and out of the answer count')
    assert.notInclude(text, '4 answered', 'the shared cache and the silent machine are not answers')
  })

  it('counts what a check answered whatever the source, and a cached or local row never as an answer', () => {
    const { text, frame } = probeOf(answered)
    assert.include(
      text,
      'probed · 4 known · 1 answered · 2 active · 1 unanswered',
      'one place the check answered, one it could not answer, and one it said nothing about',
    )
    assert.include(text, '○ Fix the watcher race · Ada', 'the share the check answered idle is drawn idle, whatever the source')
    assert.include(text, 'the check stopped before this source answered', 'a place the check left pending says why, on its own row')
    assert.include(text, '▶ Split the quota ledger · Bo · cached team feed', 'the cached team row stays labeled as a cache')
    assert.include(text, '▶ w-1 · 2 slots, 1 outstanding', 'the fleet worker keeps its own counts')
    assert.include(frame, '1 answered')
    assert.include(frame, '1 unanswered')

    // `active` counts the rows drawn `▶` wherever the report learned it: the worker's own count and the cached team run.
    const { text: idle } = probeOf({ ...answered, team: null, workers: null })
    assert.include(idle, 'probed · 2 known · 1 answered · 0 active · 1 unanswered', 'an idle answer is not an active one')
  })

  it('a press whose check never ran says the probe is unavailable, never to press the same key again', () => {
    const { text, frame } = probeOf(cached)
    assert.include(text, 'probe unavailable', '`runs: null` after an explicit press is a check that did not run')
    assert.notInclude(text, 'press p', 'the same key is not the next step when no peer was asked')
    assert.include(text, '3 known · 0 answered · 1 active · 1 unanswered', 'the cached rows keep their own counts, and no peer answered')
    assert.include(text, '· cached ', 'the shares this installation holds are still labeled as cached')
    assert.include(frame, 'probe unavailable')

    const { text: empty } = probeOf(nothing)
    assert.include(empty, 'probe unavailable')
    assert.notInclude(empty, 'press p', 'a press nobody could run is not an invitation to press it again')
    assert.include(empty, 'mao ops describe runs.elsewhere', 'the unavailable answer names where the next step is')
  })

  it('Enter opens the thread a row names, and a row naming none opens nothing', () => {
    const opened = screenWith(cached)
    if (opened.overlay._tag !== 'Screen') return expect.fail('the screen overlay is open')
    const onServer = Update.apply(opened, key('return')).model
    assert.strictEqual(onServer.selected, null, 'a paired server names no thread, so Enter opens none')
    const onSilent = Update.apply(Update.apply(opened, char('j')).model, key('return')).model
    assert.strictEqual(onSilent.selected, null, 'a machine that did not answer has no thread to open')
    const onShared = Update.apply(Update.apply(Update.apply(opened, char('j')).model, char('j')).model, key('return')).model
    assert.strictEqual(onShared.selected, threadResource, 'the shared row still opens the thread it names')
  })

  it('with no place known, one row says what the next press does', () => {
    const empty = screenWith(nothing)
    if (empty.overlay._tag !== 'Screen') return expect.fail('the screen overlay is open')
    assert.strictEqual(empty.overlay.rows.length, 1)
    assert.strictEqual(empty.overlay.rows[0]?.label, 'No places known here', 'nothing known is not "nothing runs"')
    assert.include(empty.overlay.rows[0]?.detail ?? '', 'press p', 'the empty row names the press that asks the peers')
    assert.include(empty.overlay.rows[0]?.detail ?? '', 'mao servers list', 'the empty row names where the places come from')
    const frame = frameOf(empty)
    assert.include(frame, 'No places known here')
    assert.include(frame, '[p] Probe')
  })

  it('a probe that found nothing running says so, and is not the local empty state', () => {
    const answered = screenWith(probedNothing)
    if (answered.overlay._tag !== 'Screen') return expect.fail('the screen overlay is open')
    assert.strictEqual(answered.overlay.rows.length, 1)
    assert.notStrictEqual(answered.overlay.rows[0]?.label, 'No places known here', 'a probe that answered is a different answer from a place nothing checked')
    assert.include(answered.overlay.rows[0]?.detail ?? '', 'every peer that answered', 'the row says the answer covers the peers')
    const frame = frameOf(answered)
    assert.include(frame, 'No active work reported', 'a probe that found nothing active says so, and does not claim nothing runs')
  })
})

/**
 * The order's evidence, at the width a person reads it: the answers this screen now tells apart — nothing known,
 * a probe that found nothing active, a partial probe, one the check partly answered, and a press whose check never ran —
 * drawn by the real transition and the real view.
 */
const frame80 = (output: Schema.Json): string => {
  const screen = screenWith(output)
  if (screen.overlay._tag !== 'Screen') return expect.fail('the screen overlay is open')
  return Canvas.toPlainText(view(screen, darkTheme).screen)
}

const transcript = [
  '$ mao tui, scratch home, scripted model; /elsewhere at 80x24, five answers of runs.elsewhere',
  '',
  '# runs: null — nothing here knows a place yet: the press that asks, not a claim that nothing runs',
  frame80(nothing),
  '',
  '# runs: [] — a probe answered: every known peer answered, none reported active work',
  frame80(probedNothing),
  '',
  '# partial — one run answered, one cached share, one machine silent',
  frame80(partial),
  '',
  '# the same partial answer under p: known, answered, active and unanswered counted apart',
  probeOf(partial).frame,
  '',
  '# answered — one share the check answered idle, one server left pending, one cached team run, one fleet worker',
  frame80(answered),
  '',
  '# the same answer under p: one answered, one unanswered, and the cached and local rows never answers',
  probeOf(answered).text,
  '',
  '# a press whose check never ran, runs: null: probe unavailable, not an invitation to press p again',
  probeOf(cached).text,
  '',
].join('\n')

/** The transcript, written on `NOTRECODE_SCREENSHOTS=1` and compared otherwise, so the evidence cannot drift. */
const record = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const file = path.join(import.meta.dirname, '..', 'artifacts', 'elsewhere-scope.txt')
  if (globalThis.process?.env['NOTRECODE_SCREENSHOTS'] === '1') return yield* fs.writeFileString(file, transcript)
  assert.strictEqual(yield* fs.readFileString(file), transcript, 'apps/tui/artifacts/elsewhere-scope.txt drifted; refresh it with NOTRECODE_SCREENSHOTS=1')
})

describe('the elsewhere transcript', () => {
  it.live('records the local, probed-empty and partial answers at 80 columns', () => record.pipe(Effect.provide(NodeServices.layer)), 20_000)
})
