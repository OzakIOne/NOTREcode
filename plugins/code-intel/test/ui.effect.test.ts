import * as NodeServices from '@effect/platform-node/NodeServices'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import type { Diagnostic } from '@notrecode/tools-core/contracts'
import { Effect, Schema } from 'effect'
import { codeIntelPlugin } from '../src/plugin.ts'
import { problemsPanel } from '../src/ui-metadata.ts'
import problemsIsland, { CheckFiles, ListFiles, ProblemsEvents, ProblemsMessage, ProblemsNoDeps, ProblemRows, problemsUrl } from '../src/ui/problems.ts'
import { IslandEvents } from '@notrecode/web-plugin'
import { pagePathOpeners } from '@notrecode/web-plugin/path-openers'

/**
 * The Problems panel (work order N6): the code-intel plugin's own Effect UI island, so the diagnostics the plugin already
 * reads after an edit are something a person can look at — the diagnostics of the files a thread changed, grouped by
 * file, each with its line, its column, the shared severity word and its message, and a Refresh that reads them again.
 *
 * The panel reads two operations it does not own, by id: `runs.list` for the thread's last run and `reviews.changes` for
 * the files that run changed. Those are the app's own calls; the scenes below drive the component, and the browser test
 * (`apps/web/test/problems-panel.system.test.ts`) drives the whole path on the running app.
 */

/** A kernel with the plugin and the layout's `ui.contributions` seam, which the plugin selects by id. */
const uiContributions = defineOperation({
  id: 'ui.contributions',
  kind: 'query',
  input: Schema.Struct({ slot: Schema.optionalKey(Schema.String) }),
  output: Schema.Array(Schema.Unknown),
})

const uiSeam = definePlugin({
  id: 'ui-seam-fixture',
  version: '1.0.0',
  operations: [uiContributions],
  setup: Effect.succeed([contribute(uiContributions).impl({ name: 'empty', strength: 'default', run: () => Effect.succeed([]) })]),
})

/** A contribution entry as the shell reads it: a panel kind naming the island module it draws. */
const PanelKind = Schema.Struct({
  _tag: Schema.Literal('PanelKind'),
  plugin: Schema.String,
  id: Schema.String,
  title: Schema.String,
  multiple: Schema.optionalKey(Schema.Boolean),
  params: Schema.optionalKey(Schema.Array(Schema.String)),
  source: Schema.Struct({ _tag: Schema.String, module: Schema.optionalKey(Schema.String) }),
})

/** A caller known to no thread: the panel is a page, and a page reads as the installation. */
const root = { participant: { id: 'root', kind: 'human' }, scope: {}, correlationId: 'proof-problems-panel' } as const

describe('Problems panel', () => {
  it.effect('the code-intel plugin contributes one panel kind, drawn by its own Effect UI island', () =>
    Effect.gen(function* () {
      // `fileMutations: false`: this kernel holds no file-mutation tool to decorate, so the panel is all it adds.
      const kernel = yield* makeKernel([codeIntelPlugin({ fileMutations: false }), uiSeam]).pipe(Effect.provide(NodeServices.layer))
      const entries = yield* kernel.invoke(uiContributions, {}).pipe(withInvocation(root))
      const panels = entries.flatMap(entry => {
        const decoded = Schema.decodeUnknownOption(PanelKind)(entry)
        return decoded._tag === 'Some' && decoded.value.plugin === 'code-intel' ? [decoded.value] : []
      })
      assert.deepStrictEqual(
        panels.map(panel => [
          panel.id,
          panel.title,
          panel.multiple ?? true,
          panel.params ?? [],
          panel.source._tag,
          panel.source._tag === 'Island' ? panel.source.module : panel.source._tag,
        ]),
        [['problems', 'Problems', true, ['threadId'], 'Island', '@notrecode/code-intel/ui/problems']],
      )
    }),
  )
})

/** One error in `src/a.ts` and one warning in `src/b.ts`: the two files a thread changed, each with its own problem. */
const boom: Diagnostic = { file: 'src/a.ts', line: 2, col: 1, severity: 'error', message: 'boom here' }
const warn: Diagnostic = { file: 'src/b.ts', line: 1, col: 3, severity: 'warning', message: 'warning here' }

const listedBoth = (over: Partial<Parameters<typeof ProblemsMessage.Listed>[0]> = {}) =>
  ProblemsMessage.Listed({ threadId: 'thread-1', pinned: true, files: ['src/a.ts', 'src/b.ts'], ...over })

const checked = (diagnostics: ReadonlyArray<Diagnostic>, over: Partial<Parameters<typeof ProblemsMessage.Checked>[0]> = {}) =>
  ProblemsMessage.Checked({ diagnostics: [...diagnostics], checked: ['src/a.ts', 'src/b.ts'], unchecked: [], truncated: false, ...over })

/**
 * The panel as it opens: its first read answered with the two files, and `code.diagnostics` answering the two problems.
 * Resolving both here leaves each scene on a settled panel, driving only the interaction it is about.
 */
const opened = (answer: ReturnType<typeof checked> = checked([boom, warn]), listed = listedBoth()) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(ProblemsNoDeps, {})

    return s.resolve(problemsUrl.reading, problemsUrl.defaults).resolve(ListFiles, listed).resolve(CheckFiles, answer)
  })

const inFile = (file: string, locator: Parameters<typeof Locator.inside>[1]) => Locator.inside(Locator.attr('data-problems-file', file), locator)

describe('Problems panel', () => {
  it.effect('the module the layout loads is the component with its two reads provided, and its events schema', () =>
    Effect.sync(() => {
      assert.strictEqual(problemsIsland.events, ProblemsEvents)
      assert.deepStrictEqual(problemsIsland.urlParams?.fields['threadId'] === undefined ? [] : ['threadId'], ['threadId'])
      assert.deepStrictEqual(problemsPanel.source, { _tag: 'Island', module: '@notrecode/code-intel/ui/problems' })
    }),
  )

  it.effect('the kind shows one thread, so the palette, the launcher and the rail offer it only bound to the focused thread', () =>
    Effect.sync(() => {
      assert.deepStrictEqual(problemsPanel.params, ['threadId'])
    }),
  )

  it.effect('the files a thread wrote are the paths its writing tool calls named, each one once, reads left out', () =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        ProblemRows.filesOf([
          { parts: [{ _tag: 'Text' }, { _tag: 'ToolCall', tool: 'fs.write', input: { path: 'src/a.ts', content: 'x' } }] },
          // A read names a path too: it changed nothing, so it is not checked.
          { parts: [{ _tag: 'ToolCall', tool: 'fs.read', input: { path: 'src/read.ts' } }] },
          // A patch names its files in its headers, and a file written twice is one file.
          {
            parts: [
              {
                _tag: 'ToolCall',
                tool: 'fs.applyPatch',
                input: { patch: '*** Begin Patch\n*** Add File: src/b.ts\n+x\n*** Update File: src/a.ts\n*** End Patch' },
              },
            ],
          },
          { parts: [{ _tag: 'ToolCall', tool: 'fs.write', input: { path: 'src/a.ts', content: 'y' } }] },
        ]),
        ['src/a.ts', 'src/b.ts'],
      )
    }),
  )

  it.effect('diagnostics group by file, errors first; the filters keep a shown severity and the query in message or path', () =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        ProblemRows.byFile([boom, warn, { ...warn, line: 4 }]).map(group => [group.file, group.rows.length]),
        [
          ['src/a.ts', 1],
          ['src/b.ts', 2],
        ],
      )
      const all = [boom, warn, { ...warn, severity: 'hint' as const, message: 'a hint' }]
      assert.deepStrictEqual(
        ProblemRows.visible({ diagnostics: all, hidden: ['warning'], query: '' }).map(row => row.message),
        ['boom here', 'a hint'],
      )
      assert.deepStrictEqual(ProblemRows.visible({ diagnostics: all, hidden: ['info'], query: '' }).length, 2, 'a hint counts as info')
      assert.deepStrictEqual(ProblemRows.visible({ diagnostics: all, hidden: [], query: 'B.TS' }).length, 2, 'the query matches the path, case-insensitively')
    }),
  )

  it.effect('scene: one error and one warning in two files draw as two groups, each a folding file line over its problems', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.expect(Locator.attr('id', 'problems-list'))
        .toExist()
        .expect(Locator.attr('data-problems-file-path', 'src/a.ts'))
        .toHaveAttribute('aria-expanded', 'true')
        .expect(Locator.attr('data-problems-file-count', '1'))
        .toExist()
        .expect(inFile('src/a.ts', Locator.attr('data-problem-severity', 'error')))
        .toHaveText(/boom here.*Ln 2, Col 1/u)
        .expect(inFile('src/b.ts', Locator.attr('data-problem-severity', 'warning')))
        .toHaveText(/warning here.*Ln 1, Col 3/u)
        .expect(Locator.attr('data-panel-count', '2'))
        .toExist()
        .expect(Locator.attr('data-problems-empty'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a file line folds its problems away and back, and the severity counts filter the rows', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.click(Locator.attr('data-problems-file-path', 'src/a.ts'))
        .expect(Locator.attr('data-problems-file-path', 'src/a.ts'))
        .toHaveAttribute('aria-expanded', 'false')
        .expect(inFile('src/a.ts', Locator.attr('data-problem-severity', 'error')))
        .toBeAbsent()
        .click(Locator.attr('data-problems-file-path', 'src/a.ts'))
        .expect(inFile('src/a.ts', Locator.attr('data-problem-severity', 'error')))
        .toExist()
        .click(Locator.attr('data-problems-level', 'error'))
        .expect(Locator.attr('data-problems-level', 'error'))
        .toHaveAttribute('aria-pressed', 'false')
        .expect(Locator.attr('data-problems-file', 'src/a.ts'))
        .toBeAbsent()
        .expect(Locator.attr('data-problems-file', 'src/b.ts'))
        .toExist()
      s.fire(Locator.attr('data-problems-search'), 'input', { value: 'nothing like this' })
        .resolve(problemsUrl.writing, undefined)
        .expect(Locator.attr('data-problems-filtered'))
        .toExist()
    }),
  )

  // VS Code's Problems row opens its file at its line; the opener is the one a linked path in an answer runs (`PathOpener`).
  it.effect('scene: pressing a problem opens its file at its line through the opener a plugin declares; without one the row only reads', () =>
    Effect.gen(function* () {
      const reading = yield* opened()
      reading.expect(Locator.inside(inFile('src/a.ts', Locator.attr('data-problem-severity', 'error')), Locator.tag('button'))).toHaveAttribute('disabled', '')
      pagePathOpeners.provide(() => [
        {
          _tag: 'PathOpener',
          plugin: 'host-open',
          id: 'editor',
          title: 'Open in editor',
          command: 'page.hostopen.path',
          input: { thread: '{threadId}', path: '{path}', line: '{line}' },
        },
      ])
      yield* Effect.addFinalizer(() => Effect.sync(() => pagePathOpeners.provide(() => [])))
      const s = yield* opened()
      s.expect(Locator.inside(inFile('src/b.ts', Locator.attr('data-problem-severity', 'warning')), Locator.tag('button')))
        .toHaveAttribute('data-tip', 'Open in editor: src/b.ts:1')
        .click(Locator.inside(inFile('src/b.ts', Locator.attr('data-problem-severity', 'warning')), Locator.tag('button')))
        .emitted(IslandEvents.RunCommand({ command: 'hostopen.path', input: { thread: 'thread-1', path: 'src/b.ts', line: 1 } }))
    }).pipe(Effect.scoped),
  )

  it.effect('scene: Refresh reads the thread again, once, and the rows it answers replace the ones before', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.click(Locator.attr('data-problems-action', 'refresh'))
        .expectExact(ListFiles.make({ threadId: 'thread-1', follow: false }))
        .resolve(ListFiles, listedBoth({ files: ['src/a.ts'] }))
        .expectExact(CheckFiles.make({ paths: ['src/a.ts'] }))
        .resolve(CheckFiles, checked([boom], { checked: ['src/a.ts'] }))
        .expect(Locator.attr('data-problems-file-path', 'src/b.ts'))
        .toBeAbsent()
        .expect(inFile('src/a.ts', Locator.attr('data-problem-severity', 'error')))
        .toHaveText(/boom here/u)
    }),
  )

  it.effect('story: a panel with no thread of its own follows the focused thread; a pinned one stays on its thread', () =>
    Effect.gen(function* () {
      const following = yield* Story.make(ProblemsNoDeps, {})
      following
        .resolve(problemsUrl.reading, problemsUrl.defaults)
        .resolve(ListFiles, listedBoth({ pinned: false }))
        .resolve(CheckFiles, checked([boom]))
      following
        .send(ProblemsMessage.FollowedThread({ threadId: 'thread-2' }))
        .expectHas(ListFiles.make({ threadId: 'thread-2', follow: true }))
        .resolve(ListFiles, listedBoth({ threadId: 'thread-2', pinned: false, files: ['src/c.ts'] }))
        .expectHas(CheckFiles.make({ paths: ['src/c.ts'] }))
        .resolve(CheckFiles, checked([], { checked: ['src/c.ts'] }))
      assert.strictEqual(following.model.threadId, 'thread-2')
      const pinned = yield* Story.make(ProblemsNoDeps, {})
      pinned
        .resolve(problemsUrl.reading, problemsUrl.defaults)
        .resolve(ListFiles, listedBoth())
        .resolve(CheckFiles, checked([boom]))
      pinned.send(ProblemsMessage.FollowedThread({ threadId: 'thread-2' }))
      assert.strictEqual(pinned.model.threadId, 'thread-1')
      assert.isFalse(pinned.model.busy, 'a pinned panel reads nothing when the focus moves')
    }),
  )

  it.effect('scene: no thread in view says so, with no list, no filters and no Refresh', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProblemsNoDeps, {})
      s.resolve(problemsUrl.reading, problemsUrl.defaults)
        .expect(Locator.attr('data-problems-loading'))
        .toExist()
        .resolve(ListFiles, listedBoth({ threadId: '', pinned: false, files: [] }))
        .expect(Locator.attr('data-problems-no-thread'))
        .toExist()
        .expect(Locator.attr('data-problems-action', 'refresh'))
        .toBeAbsent()
        .expect(Locator.attr('id', 'problems-list'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a thread that wrote no file says so instead of an empty list', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProblemsNoDeps, {})
      s.resolve(problemsUrl.reading, problemsUrl.defaults)
        .resolve(ListFiles, listedBoth({ files: [] }))
        .expect(Locator.attr('data-problems-no-files'))
        .toExist()
    }),
  )

  it.effect('scene: a read in flight claims nothing: no empty state and no count while it runs', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProblemsNoDeps, {})
      s.resolve(problemsUrl.reading, problemsUrl.defaults)
        .resolve(ListFiles, listedBoth())
        .expect(Locator.attr('data-problems-empty'))
        .toBeAbsent()
        .expect(Locator.attr('data-panel-count'))
        .toBeAbsent()
        .resolve(CheckFiles, checked([]))
        .expect(Locator.attr('data-problems-empty'))
        .toHaveText(/No problems.*2 of 2 changed files checked/u)
    }),
  )

  it.effect('scene: a file no server answered for is listed with its reason, never dropped as clean', () =>
    Effect.gen(function* () {
      const s = yield* opened(checked([boom], { checked: ['src/a.ts'], unchecked: [{ file: 'src/b.ts', reason: 'no language server covers this file' }] }))
      s.expect(Locator.attr('data-problems-unchecked', 'src/b.ts')).toHaveText('src/b.ts — no language server covers this file')
      s.expect(Locator.attr('data-problems-empty')).toBeAbsent()
    }),
  )

  it.effect('scene: a failed read says why, offers Retry, and draws no empty state that claims the files are clean', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.click(Locator.attr('data-problems-action', 'refresh'))
        .resolve(ListFiles, listedBoth())
        .resolve(CheckFiles, ProblemsMessage.Failed({ message: 'code.diagnostics failed: no typescript language server is configured' }))
        .expect(Locator.attr('id', 'problems-error'))
        .toHaveAttribute('role', 'alert')
        .expect(Locator.attr('id', 'problems-error'))
        .toHaveText(/code.diagnostics failed: no typescript language server is configured/u)
        .expect(Locator.attr('data-problems-empty'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: the search filter is in the URL, so a link opens the panel on the same rows (writing plugins, rule 8)', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.fire(Locator.attr('data-problems-search'), 'input', { value: 'boom' })
        .expectExact(problemsUrl.save({ q: 'boom' }))
        .resolve(problemsUrl.writing, undefined)
        .expect(Locator.attr('data-problems-file', 'src/b.ts'))
        .toBeAbsent()
      const linked = yield* HtmlScene.make(ProblemsNoDeps, {})
      linked
        .resolve(problemsUrl.reading, { q: 'warning' })
        .resolve(ListFiles, listedBoth())
        .resolve(CheckFiles, checked([boom, warn]))
        .expect(Locator.attr('data-problems-search'))
        .toHaveValue('warning')
        .expect(Locator.attr('data-problems-file', 'src/a.ts'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: two panels keep their own files and filters, so one does not move the other (writing plugins, rule 7)', () =>
    Effect.gen(function* () {
      const one = yield* opened()
      const two = yield* opened(checked([warn], { checked: ['src/b.ts'] }))
      one.click(Locator.attr('data-problems-level', 'warning'))
      two.expect(Locator.attr('data-problems-level', 'warning')).toHaveAttribute('aria-pressed', 'true')
      two.expect(inFile('src/a.ts', Locator.attr('data-problem-severity', 'error'))).toBeAbsent()
      one
        .click(Locator.attr('data-problems-action', 'refresh'))
        .expectExact(ListFiles.make({ threadId: 'thread-1', follow: false }))
        .resolve(ListFiles, listedBoth({ files: ['src/b.ts'] }))
        .expectExact(CheckFiles.make({ paths: ['src/b.ts'] }))
        .resolve(CheckFiles, checked([warn], { checked: ['src/b.ts'] }))
      two.expect(Locator.attr('data-problems-file-path', 'src/a.ts')).toBeAbsent()
    }),
  )
})
