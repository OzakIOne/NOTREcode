// @vitest-environment happy-dom
import { RevealListRow } from '@maocode/web-plugin/keyboard-list'
import { HtmlCommand } from '@effect/ui/html'
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { OperationDenied } from '@maocode/kernel'
import type { PaletteScope } from '@maocode/runtime-contracts/ui'
import { Effect } from 'effect'
import {
  FocusFirstField,
  LoadTools,
  PaletteEvents,
  PaletteMessage,
  PaletteNoDeps,
  type PaletteProps,
  paletteRows,
  ReadPicks,
  ReadScopes,
  RunTool,
} from '../src/web/views/palette-component.ts'
import { loadShellActions, type PaletteContext } from '../src/web/views/palette.ts'
import { loadPaletteTools, type PaletteTool } from '../src/web/views/palette-tools.ts'

/**
 * The command palette's body as an Effect UI component (`plans/30-effect-ui.md`, phase 3): its query, rows, keys, search
 * hits and generated forms are its own, and the shell hears only the command the chosen row names -- the same id a WebMCP
 * call sends -- or that it closed. The shell actions and the form code are loaded first, as the page does right after
 * boot, so the rows are the page's real ones.
 */

const context: PaletteContext = {
  threadId: 't1',
  followedThreadId: 't1',
  runId: '',
  busy: false,
  runFailed: false,
  pendingApproval: null,
  pendingReview: null,
  composerOpen: true,
  canSend: false,
  canAttach: true,
  enabledPlugins: [],
  pluginsLoaded: false,
}

const props = (seed: Partial<PaletteProps> = {}): PaletteProps => ({
  query: '',
  tool: '',
  error: '',
  context,
  object: null,
  objectOnly: false,
  sheet: false,
  ...seed,
})

const notesAdd: PaletteTool = {
  operation: 'notes.add',
  kind: 'mutation',
  description: 'Adds a note. Runs only when the user asked.',
  readOnly: false,
  destructive: false,
  inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  outputSchema: {},
}

const threadsScope: PaletteScope = {
  _tag: 'PaletteScope',
  plugin: 'threads',
  id: 'threads.threads',
  title: 'Threads',
  prefix: 't',
  rank: 10,
  search: { operation: 'threads.search', input: { query: '{query}' }, list: 'hits', target: 'thread.id', label: ['{thread.title}'] },
  recent: { title: 'Recent threads', operation: 'threads.list', input: {}, list: 'threads', target: 'id', label: ['{title}'] },
  state: ['{facts.state}'],
  open: { command: 'page.thread.open', input: { threadId: '{target}' } },
}

const filesScope: PaletteScope = {
  _tag: 'PaletteScope',
  plugin: 'tools-core',
  id: 'tools-core.files',
  title: 'Files',
  prefix: 'f',
  rank: 30,
  search: { operation: 'fs.mentions', input: { query: '{query}' }, list: 'paths' },
  open: { command: 'page.composer.type', input: { text: ' @file:{target} ', append: true } },
}

/** The scopes' read for a query: the threads tab and one thread row, working. */
const found = (query: string, rows: ReadonlyArray<{ readonly target: string; readonly label: string }> = []) =>
  PaletteMessage.ScopesFound({
    query,
    read: { scopes: [threadsScope], rows: { [threadsScope.id]: rows.map(row => ({ ...row, detail: 'Working · 10m', state: 'working' })) }, error: '' },
  })

/** Two scopes with prefixes, nothing listed: the tabs and prefixes a plugin set contributes. */
const twoScopes = (query: string) => PaletteMessage.ScopesFound({ query, read: { scopes: [threadsScope, filesScope], rows: {}, error: '' } })

const input = Locator.attr('id', 'palette-input')

/** The rows of a palette at rest, as its own view ranks them. */
const restingRows = () =>
  paletteRows(
    {
      prefilled: false,
      query: '',
      active: '',
      scope: '',
      scoped: { scopes: [], rows: {}, error: '' },
      scopedQuery: '',
      pageTitle: '',
      loading: false,
      error: '',
      tools: [notesAdd],
      actionsReady: true,
      asked: [],
      queried: {},
      form: null,
      picks: {},
      result: null,
      running: false,
    },
    context,
  )

/** A scene whose `tools.list` answered and whose query field took the focus: what a person sees after ⌘K. */
const opened = (seed: Partial<PaletteProps> = {}) =>
  Effect.gen(function* () {
    yield* loadShellActions
    yield* loadPaletteTools
    const s = yield* HtmlScene.make(PaletteNoDeps, props(seed))
    s.resolve(LoadTools, PaletteMessage.ToolsLoaded({ tools: [notesAdd] }))
    s.resolve(ReadScopes, found(''))
    return s
  })

describe('the palette lists and runs', () => {
  it.effect('opens on the curated actions with its field focused, and asks tools.list once', () =>
    Effect.gen(function* () {
      yield* loadShellActions
      const s = yield* Story.make(PaletteNoDeps, props())
      s.expectHas(LoadTools)
        .expectHas(HtmlCommand.Focus)
        .resolve(HtmlCommand.Focus, { found: true })
        .resolve(LoadTools, PaletteMessage.ToolsLoaded({ tools: [notesAdd] }))
        .resolve(ReadScopes, found(''))
        .check(current => {
          const rows = paletteRows(current.model, context)
          assert.isAbove(rows.length, 0)
          assert.isTrue(
            rows.every(row => row.key.startsWith('action:')),
            'the resting palette lists actions only',
          )
        })
    }),
  )

  // A phone's row-actions sheet listed its actions under a focused query field, so the keyboard opened over the sheet
  // (dogfood 2026-12-05 d-phone #4): there the rows are the choices, and the field waits for a tap.
  it.effect('a phone sheet opens without focusing its query field', () =>
    Effect.gen(function* () {
      yield* loadShellActions
      const row = { kind: 'thread', id: 't1', label: 'Fix the tests' }
      const s = yield* Story.make(PaletteNoDeps, props({ object: row, objectOnly: true, sheet: true }))
      s.expectHas(LoadTools)
        .check(current =>
          assert.notInclude(
            current.pending.map(pending => pending.command.name),
            HtmlCommand.Focus.name,
          ),
        )
        .resolve(LoadTools, PaletteMessage.ToolsLoaded({ tools: [notesAdd] }))
        .resolve(ReadScopes, found(''))
    }),
  )

  it.effect('ArrowDown then Enter runs the second row as the shell action it stands for', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.resolve(HtmlCommand.Focus, { found: true })
      const rows = restingRows()
      const second = rows[1]
      assert.isDefined(second)
      s.keydown(input, 'ArrowDown').resolve(RevealListRow, undefined)
      s.expect(Locator.attr('data-value', second?.key ?? '')).toHaveAttribute('aria-selected', 'true')
      s.keydown(input, 'Enter').emitted(PaletteEvents.Ran({ command: second?.command ?? { id: 'page.thread.new', input: {} } }))
    }),
  )

  it.effect('ArrowUp from the first row wraps to the last', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.resolve(HtmlCommand.Focus, { found: true })
      const rows = restingRows()
      const last = rows[rows.length - 1]
      s.keydown(input, 'ArrowUp').resolve(RevealListRow, undefined)
      s.expect(Locator.attr('data-value', last?.key ?? '')).toHaveAttribute('aria-selected', 'true')
    }),
  )

  it.effect('a query reads the scopes once it rests, and Enter on a thread row opens it', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.resolve(HtmlCommand.Focus, { found: true })
      s.type(input, 'zzz release')
      s.expectExact(ReadScopes.make({ query: 'zzz release', threadId: 't1' }))
      s.expect(Locator.attr('id', 'palette-empty')).toHaveText('Searching…')
      s.resolve(ReadScopes, found('zzz release', [{ target: 'th-9', label: 'Release notes' }]))
      s.expect(Locator.attr('data-value', 'scope:threads.threads:th-9')).toExist()
      // ⌘Enter opens a thread in a new tab from the thread list; Enter here opens it in place, so the row prints no key.
      s.expect(Locator.inside(Locator.attr('data-value', 'scope:threads.threads:th-9'), Locator.tag('kbd'))).toHaveCount(0)
      s.expect(Locator.inside(Locator.attr('data-value', 'scope:threads.threads:th-9'), Locator.attr('data-state'))).toHaveAttribute('data-state', 'working')
      s.keydown(input, 'Enter').emitted(PaletteEvents.Ran({ command: { id: 'page.thread.open', input: { threadId: 'th-9' } } }))
    }),
  )

  it.effect('opens on the recent threads, which a click on Threads lists alone, and t: opens that tab with the rest typed', () =>
    Effect.gen(function* () {
      yield* loadShellActions
      const s = yield* HtmlScene.make(PaletteNoDeps, props())
      s.resolve(LoadTools, PaletteMessage.ToolsLoaded({ tools: [] })).resolve(HtmlCommand.Focus, { found: true })
      s.resolve(ReadScopes, found('', [{ target: 'th-1', label: 'Lead roadmap' }]))
      s.expect(Locator.attr('data-value', 'scope:threads.threads:th-1')).toExist()
      s.expect(Locator.attr('id', 'palette-tab-threads-threads')).toHaveAttribute('aria-selected', 'false')
      s.click(Locator.attr('id', 'palette-tab-threads-threads')).resolve(HtmlCommand.Focus, { found: true })
      s.expect(Locator.attr('id', 'palette-tab-threads-threads')).toHaveAttribute('aria-selected', 'true')
      s.expect(Locator.attr('data-value', 'action:thread.new')).toBeAbsent()
      // Backspace in the empty field goes back to Everything, as Raycast leaves a nested page.
      s.keydown(input, 'Backspace').resolve(HtmlCommand.Focus, { found: true })
      s.expect(Locator.attr('id', 'palette-tab-everything')).toHaveAttribute('aria-selected', 'true')
      s.type(input, 't')
      s.type(input, 't:')
      s.expect(Locator.attr('id', 'palette-tab-threads-threads')).toHaveAttribute('aria-selected', 'true')
      s.type(input, 'lead')
      s.expect(Locator.attr('id', 'palette-tab-threads-threads')).toHaveAttribute('aria-selected', 'true')
      s.expectExact(ReadScopes.make({ query: 'lead', threadId: 't1' }))
      s.resolve(ReadScopes, found('lead', [{ target: 'th-1', label: 'Lead roadmap' }]))
      s.expect(Locator.attr('data-value', 'scope:threads.threads:th-1')).toExist()
    }),
  )

  it.effect('marks the characters a query matched, and prints a row’s key beside it', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.resolve(HtmlCommand.Focus, { found: true })
      const newThread = Locator.attr('data-value', 'action:thread.new')
      s.expect(Locator.inside(newThread, Locator.attr('aria-label', 'Shortcut G then N'))).toExist()
      s.expect(Locator.inside(newThread, Locator.tag('kbd'))).toHaveCount(2)
      // A query names whole words (palette-rows.ts ranks by them): "new" marks the three characters of the label's own word,
      // where a scattered "nth" no longer lists the row at all.
      s.type(input, 'new')
      s.resolve(ReadScopes, found('new'))
      s.expect(Locator.inside(newThread, Locator.tag('mark'))).toHaveCount(3)
    }),
  )

  it.effect('Tab asks the agent: a new thread with the query in its message box, as DSH’s Ask DSH; the button does the same', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.resolve(HtmlCommand.Focus, { found: true })
      s.type(input, 'plan the palette')
      s.resolve(ReadScopes, found('plan the palette'))
      const asked = PaletteEvents.Ran({ command: { id: 'page.thread.new', input: { draft: 'plan the palette' } } })
      s.keydown(input, 'Tab').emitted(asked)
      s.click(Locator.attr('id', 'palette-ask')).emitted(asked)
    }),
  )

  it.effect('Change theme… opens its page instead of running, Enter runs a row there, and Backspace comes back', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.resolve(HtmlCommand.Focus, { found: true })
      // Two ways in share one page (owner round 41): Change theme… and Appearance.
      s.click(Locator.attr('data-value', 'action:theme.choose:page:pick')).resolve(HtmlCommand.Focus, { found: true })
      s.expect(Locator.attr('id', 'palette-tab-page')).toHaveAttribute('aria-selected', 'true')
      s.expect(Locator.attr('id', 'palette-tab-page')).toHaveText('Change theme…')
      s.expect(Locator.attr('data-value', 'action:thread.new')).toBeAbsent()
      s.type(input, 'dark')
      s.resolve(ReadScopes, found('dark'))
      s.keydown(input, 'Enter').emitted(PaletteEvents.Ran({ command: { id: 'page.theme.choose', input: { mode: 'dark' } } }))
      s.type(input, '')
      s.resolve(ReadScopes, found(''))
      s.keydown(input, 'Backspace').resolve(HtmlCommand.Focus, { found: true })
      s.expect(Locator.attr('id', 'palette-tab-page')).toBeAbsent()
      s.expect(Locator.attr('data-value', 'action:thread.new')).toExist()
    }),
  )

  it.effect('Escape closes it', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.resolve(HtmlCommand.Focus, { found: true })
      s.keydown(input, 'Escape').emitted(PaletteEvents.Closed())
    }),
  )

  it.effect('a refusal the shell seeded shows as an alert until the person types', () =>
    Effect.gen(function* () {
      const s = yield* opened({ error: 'the run is already finished' })
      s.resolve(HtmlCommand.Focus, { found: true })
      s.expect(HtmlLocator.role('alert')).toHaveText('the run is already finished')
      s.type(input, 'new')
      s.expectExact(ReadScopes.make({ query: 'new', threadId: 't1' }))
      s.expect(Locator.attr('id', 'palette-error')).toHaveText('')
      s.resolve(ReadScopes, found('new'))
    }),
  )
})

/** An opened palette whose first scopes read answered `read`. */
const openedOn = (read: PaletteMessage, seed: Partial<PaletteProps> = {}) =>
  Effect.gen(function* () {
    yield* loadShellActions
    const s = yield* HtmlScene.make(PaletteNoDeps, props(seed))
    s.resolve(LoadTools, PaletteMessage.ToolsLoaded({ tools: [] })).resolve(HtmlCommand.Focus, { found: true })
    s.resolve(ReadScopes, read)
    return s
  })

describe("the palette's prefixes, from the scopes plugins contribute", () => {
  it.effect('each tab shows its prefix, and the empty palette names them all on one line', () =>
    Effect.gen(function* () {
      const s = yield* openedOn(twoScopes(''))
      s.expect(Locator.attr('id', 'palette-tab-threads-threads')).toHaveText('Threadst:')
      s.expect(Locator.attr('id', 'palette-tab-tools-core-files')).toHaveText('Filesf:')
      s.expect(Locator.attr('id', 'palette-tab-everything')).toHaveText('Everything')
      s.expect(Locator.attr('id', 'palette-prefix-hint')).toHaveText('t:Threadsf:Files>Commands')
      s.type(input, 'lead')
      s.expect(Locator.attr('id', 'palette-prefix-hint')).toBeAbsent()
      s.resolve(ReadScopes, twoScopes('lead'))
    }),
  )

  it.effect('? lists each prefix as a row, a pick opens its tab, and the Prefixes button lists them too', () =>
    Effect.gen(function* () {
      const s = yield* openedOn(twoScopes(''))
      s.type(input, '?')
      s.expect(Locator.attr('data-value', 'action:thread.new')).toBeAbsent()
      s.expect(Locator.attr('data-value', 'prefix:t')).toHaveText('Threadst:')
      s.expect(Locator.attr('data-value', 'prefix:f')).toHaveText('Filesf:')
      s.expect(Locator.attr('data-value', 'prefix:>')).toHaveText('Commands>')
      s.expect(Locator.attr('id', 'palette-prefixes')).toHaveAttribute('aria-expanded', 'true')
      s.keydown(input, 'ArrowDown').resolve(RevealListRow, undefined)
      s.keydown(input, 'Enter').resolve(HtmlCommand.Focus, { found: true })
      s.expect(Locator.attr('id', 'palette-tab-tools-core-files')).toHaveAttribute('aria-selected', 'true')
      s.expect(input).toHaveValue('')
      s.resolve(ReadScopes, twoScopes(''))
      s.keydown(input, 'Backspace').resolve(HtmlCommand.Focus, { found: true })
      s.click(Locator.attr('id', 'palette-prefixes')).resolve(HtmlCommand.Focus, { found: true })
      s.expect(input).toHaveValue('?')
      s.expect(Locator.attr('data-value', 'prefix:t')).toExist()
    }),
  )

  it.effect('a prefix row runs page.palette.open with its prefix, and a seeded prefix opens its tab once the scopes are read', () =>
    Effect.gen(function* () {
      const rows = paletteRows(
        {
          query: '?',
          active: '',
          scope: '',
          scoped: { scopes: [threadsScope], rows: {}, error: '' },
          scopedQuery: '?',
          pageTitle: '',
          loading: false,
          error: '',
          tools: [],
          actionsReady: true,
          asked: [],
          queried: {},
          form: null,
          prefilled: false,
          picks: {},
          result: null,
          running: false,
        },
        context,
      )
      assert.deepStrictEqual(
        rows.map(row => [row.key, row.command]),
        [
          ['prefix:t', { id: 'page.palette.open', input: { query: 't:' } }],
          ['prefix:>', { id: 'page.palette.open', input: { query: '>' } }],
        ],
      )
      const s = yield* openedOn(found('t:'), { query: 't:' })
      s.expect(Locator.attr('id', 'palette-tab-threads-threads')).toHaveAttribute('aria-selected', 'true')
      s.expect(input).toHaveValue('')
      s.resolve(ReadScopes, found(''))
    }),
  )
})

describe("the palette's generated forms", () => {
  it.effect('a tool row asks the shell for page.palette.tool, whose form is what opens; a required field left empty is refused next to it', () =>
    Effect.gen(function* () {
      const listed = yield* opened()
      listed.resolve(HtmlCommand.Focus, { found: true })
      // Operation forms live under `>` (owner round 28 #14): Everything only points there.
      listed.type(input, '>notes add')
      listed.resolve(ReadScopes, found('notes add'))
      listed
        .click(Locator.attr('data-value', 'tool:notes.add'))
        .emitted(PaletteEvents.Ran({ command: { id: 'page.palette.tool', input: { operation: 'notes.add' } } }))
      // The shell runs that command, seeds the palette on the operation, and the form opens on the seed.
      const s = yield* opened({ tool: 'notes.add' })
      s.expect(Locator.attr('data-operation', 'notes.add')).toExist()
      s.mounted(FocusFirstField)
      s.submit(Locator.attr('id', 'tool-form'))
      s.expect(HtmlLocator.role('alert')).toHaveText('Fill in Text.')
      s.type(Locator.attr('id', 'tool-field-text'), 'hello')
      s.submit(Locator.attr('id', 'tool-form'))
      s.expectExact(RunTool.make({ operation: 'notes.add', input: { text: 'hello' } }))
      s.expect(Locator.attr('id', 'tool-run')).toBeDisabled()
      s.resolve(RunTool, PaletteMessage.ToolAnswered({ result: { operation: 'notes.add', lines: [{ status: false, text: 'n1' }], columns: [], rows: [] } }))
      // The answer hands the focus back to Run, which was disabled while it ran.
      s.resolve(HtmlCommand.Focus, { found: true })
      s.expect(Locator.attr('id', 'tool-result')).toHaveText('n1')
      s.click(Locator.attr('id', 'tool-back'))
      s.resolve(HtmlCommand.Focus, { found: true })
      s.expect(Locator.attr('id', 'palette-list')).toExist()
    }),
  )

  it.effect('a command seeds the form of one operation, and a transport refusal names the command that can run it', () =>
    Effect.gen(function* () {
      const s = yield* opened({ tool: 'notes.add' })
      s.expect(Locator.attr('data-operation', 'notes.add')).toExist()
      s.mounted(FocusFirstField)
      s.type(Locator.attr('id', 'tool-field-text'), 'hello')
      s.submit(Locator.attr('id', 'tool-form'))
      s.expectExact(RunTool.make({ operation: 'notes.add', input: { text: 'hello' } }))
      const { failureOf } = yield* loadPaletteTools
      const refusal = failureOf(new OperationDenied({ operationId: 'notes.add', by: 'transport', reason: 'not exposed' }))
      s.resolve(RunTool, PaletteMessage.ToolFailed({ message: refusal }))
      // The answer hands the focus back to Run, which was disabled while it ran.
      s.resolve(HtmlCommand.Focus, { found: true })
      s.expect(HtmlLocator.role('alert')).toHaveText(
        "notes.add — this browser session may not run it. Run `mao tool notes.add '<json>'` on the host, supplying the tool input.",
      )
      s.expect(Locator.attr('id', 'palette-error')).toHaveText('')
    }),
  )

  // Owner round 22 (r22-img3, r22-img4): Raycast's arguments and VS Code's quick input. A form of three fields or fewer
  // asks one at a time, Enter moving on and Escape coming back; an id is picked from the list that names it, the focused
  // thread first; a description draws its code as code; and the call's answer shows under it.
  it.effect('a short form asks one field at a time: a picked thread, then the text; Enter moves on, Escape comes back', () =>
    Effect.gen(function* () {
      const complete: PaletteTool = {
        operation: 'goals.complete',
        kind: 'mutation',
        title: 'Complete a goal',
        description: 'Marks the goal complete. Runs only when the user asked.',
        readOnly: false,
        destructive: false,
        inputSchema: {
          type: 'object',
          required: ['evidence'],
          properties: {
            threadId: { type: 'string', description: 'Defaults to the calling thread.' },
            evidence: { type: 'string', description: 'Concrete `evidence` that every requirement is met.' },
          },
        },
        outputSchema: {},
      }
      yield* loadShellActions
      yield* loadPaletteTools
      const s = yield* HtmlScene.make(PaletteNoDeps, props({ tool: 'goals.complete' }))
      s.resolve(LoadTools, PaletteMessage.ToolsLoaded({ tools: [notesAdd, complete] }))
      s.resolve(ReadScopes, found(''))
      s.resolve(
        ReadPicks,
        PaletteMessage.PicksRead({
          field: 'threadId',
          options: [
            { value: 't1', label: 'Fix the login' },
            { value: 't2', label: 'Ship the docs' },
          ],
        }),
      )
      const field = (name: string) => Locator.attr('data-tool-field', name)
      // Each step mounts its own field, which takes the focus.
      s.mounted(FocusFirstField)
      s.expect(Locator.attr('id', 'tool-step')).toHaveText('1/2')
      s.expect(field('threadId')).toExist()
      s.expect(field('evidence')).toBeAbsent()
      s.expect(field('threadId')).toHaveText(/^Thread/u)
      s.submit(Locator.attr('id', 'tool-form'))
      s.mounted(FocusFirstField)
      s.expect(Locator.attr('id', 'tool-step')).toHaveText('2/2')
      s.expect(field('evidence')).toHaveText(/Concrete evidence that every requirement is met\./u)
      s.expect(Locator.text('`evidence`')).toBeAbsent()
      s.keydown(Locator.attr('id', 'tool-form'), 'Escape')
      s.mounted(FocusFirstField)
      s.expect(Locator.attr('id', 'tool-step')).toHaveText('1/2')
      s.submit(Locator.attr('id', 'tool-form'))
      s.mounted(FocusFirstField)
      s.type(Locator.attr('id', 'tool-field-evidence'), 'all checks green')
      s.submit(Locator.attr('id', 'tool-form'))
      s.expectExact(RunTool.make({ operation: 'goals.complete', input: { threadId: 't1', evidence: 'all checks green' } }))
      s.resolve(
        RunTool,
        PaletteMessage.ToolAnswered({ result: { operation: 'goals.complete', lines: [{ status: false, text: 'goal done' }], columns: [], rows: [] } }),
      )
      s.resolve(HtmlCommand.Focus, { found: true })
      s.expect(Locator.attr('id', 'tool-result')).toHaveText('goal done')
    }),
  )
})
