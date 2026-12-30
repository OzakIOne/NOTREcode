// @vitest-environment happy-dom
import { UiSchema, type View } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { css } from '@notrecode/design/css'
import { Effect, Schema } from 'effect'
import { cardTabsChild } from '../src/card-tabs.ts'
import { testFailureText, testRun, type TestRunData, type TestRunFailure, type TestRunFile } from '../src/test-run.ts'

/** One test run drawn flat: the run summary, its filters and files, each case, and the failure detail under it. */

const Message = UiSchema.TaggedEnum({
  Set: { key: Schema.String, value: Schema.String },
  Copied: { text: Schema.String },
  Opened: { location: Schema.String },
  Acted: { label: Schema.String },
})

const Model = Schema.Struct({
  ui: Schema.Record(Schema.String, Schema.String),
  copied: Schema.String,
  opened: Schema.String,
  acted: Schema.String,
})

const sample = (input: {
  readonly data: TestRunData
  readonly id?: string | undefined
  readonly headline?: boolean | undefined
  readonly openLocation?: ((location: string) => { readonly title: string; readonly message: typeof Message.Type } | null) | undefined
  readonly actions?: ((failure: TestRunFailure, index: number) => View.Children<typeof Message.Type, never>) | undefined
  readonly action?: string | undefined
  readonly copy?: boolean | undefined
}) => {
  const id = input.id ?? 'run'
  return Html.component({ name: 'TestRunSample', model: Model, message: Message }).make({
    init: () => ({ ui: {}, copied: '', opened: '', acted: '' }),
    update: {
      Set: ($, { key, value }) => $.evolve({ ui: { ...$.model.ui, [key]: value } }),
      Copied: ($, { text }) => $.evolve({ copied: text }),
      Opened: ($, { location }) => $.evolve({ opened: location }),
      Acted: ($, { label }) => $.evolve({ acted: label }),
    },
    view: (h, model) => {
      const action = input.action
      const actions =
        action === undefined
          ? input.actions
          : () => [
              h.button
                .attr('type', 'button')
                .attr('data-test-action', '')
                .on('click', () => Message.Acted({ label: action }))
                .children(action),
            ]
      return h.div.children(
        h.span.attr('data-copied', '').children(model.copied),
        h.span.attr('data-opened', '').children(model.opened),
        h.span.attr('data-acted', '').children(model.acted),
        testRun(h, {
          id,
          data: input.data,
          state: { ui: key => model.ui[key], set: (key, value) => Message.Set({ key, value }) },
          ...(input.headline === undefined ? {} : { headline: input.headline }),
          openLocation: input.openLocation ?? (() => null),
          ...(actions === undefined ? {} : { actions }),
          ...(input.copy === false ? {} : { copy: (text: string) => Message.Copied({ text }) }),
        }),
      )
    },
  })
}

const failure: TestRunFailure = {
  file: 'src/foo.test.ts',
  name: 'math > adds',
  message: 'AssertionError: expected 3 to be 4',
  hint: 'Check the sum',
  location: 'src/foo.test.ts:12:3',
  diff: [
    { kind: 'expected', text: '3' },
    { kind: 'actual', text: '4' },
    { kind: 'context', text: 'sum' },
  ],
  excerpt: [
    { line: 11, text: 'const a = 1', failing: false },
    { line: 12, text: 'expect(a + b).toBe(4)', failing: true },
  ],
  frames: ['at src/foo.test.ts:12:3', 'at src/bar.ts:7:1'],
}

const failingFile: TestRunFile = {
  file: 'src/foo.test.ts',
  status: 'failed',
  tests: 4,
  failed: 1,
  skipped: 1,
  durationMs: 450,
  cases: [
    { name: 'adds', suites: ['math'], status: 'failed', durationMs: 100 },
    { name: 'passes', suites: ['math'], status: 'passed', durationMs: 12 },
    { name: 'later', suites: ['math', 'inner'], status: 'skipped', durationMs: null },
    { name: 'slow', suites: ['math', 'inner'], status: 'passed', durationMs: 500 },
  ],
}

const passingFile: TestRunFile = {
  file: 'src/passing.test.ts',
  status: 'passed',
  tests: 1,
  failed: 0,
  skipped: 0,
  durationMs: 12,
  cases: [{ name: 'works', suites: ['pass'], status: 'passed', durationMs: 12 }],
}

const failingData: TestRunData = {
  files: { passed: 1, failed: 1, skipped: 0, total: 2 },
  tests: { passed: 63, failed: 1, skipped: 2, total: 66 },
  duration: '1.2s',
  failures: [failure],
  byFile: [passingFile, failingFile],
}

const greenData: TestRunData = {
  files: { passed: 1, failed: 0, skipped: 0, total: 1 },
  tests: { passed: 2, failed: 0, skipped: 0, total: 2 },
  duration: '30ms',
  failures: [],
  byFile: [
    {
      file: 'src/green.test.ts',
      status: 'passed',
      tests: 2,
      failed: 0,
      skipped: 0,
      durationMs: 30,
      cases: [
        { name: 'works', suites: ['green'], status: 'passed', durationMs: 12 },
        { name: 'also works', suites: ['green'], status: 'passed', durationMs: 18 },
      ],
    },
  ],
}

const emptyData: TestRunData = {
  files: null,
  tests: { passed: 0, failed: 0, skipped: 0, total: 0 },
  duration: null,
  failures: [],
  byFile: [],
}

describe('the shared test run drawing', () => {
  it.effect('draws the headline parts with only the failed part in danger ink, and counts failed files when no test failed', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(sample({ data: failingData }), {})
      const toggle = Locator.attr('data-test-run-toggle')
      s.expect(toggle).toHaveAttribute('aria-expanded', 'true')
      s.expect(toggle).toHaveText(/1 failed · 63 passed · 2 skipped/u)
      const danger = css.class({ color: 'danger-ink' })
      const failedPart = s.get(Locator.text('1 failed'))
      assert.include(failedPart.attrs?.class ?? '', danger)
      assert.notInclude(s.get(Locator.text('63 passed')).attrs?.class ?? '', danger)
      assert.notInclude(s.get(Locator.text('2 skipped')).attrs?.class ?? '', danger)

      const fileFailedData: TestRunData = {
        files: { passed: 0, failed: 2, skipped: 0, total: 2 },
        tests: { passed: 5, failed: 0, skipped: 0, total: 5 },
        duration: '1s',
        failures: [],
        byFile: [],
      }
      const files = yield* HtmlScene.make(sample({ id: 'files', data: fileFailedData }), {})
      files.expect(Locator.text('2 test files failed')).toExist()
    }),
  )

  it.effect('is closed by default for a green run and open for a failing run, and the headline toggles the body', () =>
    Effect.gen(function* () {
      const green = yield* HtmlScene.make(sample({ data: greenData }), {})
      const toggle = Locator.attr('data-test-run-toggle')
      green.expect(toggle).toHaveAttribute('aria-expanded', 'false')
      green.expect(Locator.attr('data-test-run-bar')).toExist()
      green.expect(Locator.attr('data-test-file')).toBeAbsent()
      green.click(toggle)
      green.expect(toggle).toHaveAttribute('aria-expanded', 'true')
      green.expect(Locator.attr('data-test-file', 'src/green.test.ts')).toExist()

      const failing = yield* HtmlScene.make(sample({ data: failingData }), {})
      failing.expect(toggle).toHaveAttribute('aria-expanded', 'true')
      failing.expect(Locator.attr('data-test-file', 'src/foo.test.ts')).toExist()
      failing.expect(Locator.attr('data-test-file', 'src/passing.test.ts')).toExist()
      failing
        .expect(Locator.inside(Locator.attr('data-test-file', 'src/foo.test.ts'), Locator.attr('data-test-file-toggle')))
        .toHaveAttribute('aria-expanded', 'true')
      failing
        .expect(Locator.inside(Locator.attr('data-test-file', 'src/passing.test.ts'), Locator.attr('data-test-file-toggle')))
        .toHaveAttribute('aria-expanded', 'false')
    }),
  )

  it.effect('unfolds a file through state.set, keeping the record in the small sample component', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(sample({ data: greenData }), {})
      s.click(Locator.attr('data-test-run-toggle'))
      s.expect(Locator.attr('data-test-case')).toBeAbsent()
      const fileButton = Locator.inside(Locator.attr('data-test-file', 'src/green.test.ts'), Locator.attr('data-test-file-toggle'))
      s.expect(fileButton).toHaveAttribute('aria-expanded', 'false')
      s.click(fileButton)
      s.expect(fileButton).toHaveAttribute('aria-expanded', 'true')
      s.expect(Locator.attr('data-test-case')).toHaveCount(2)
      s.click(fileButton)
      s.expect(fileButton).toHaveAttribute('aria-expanded', 'false')
      s.expect(Locator.attr('data-test-case')).toBeAbsent()
    }),
  )

  it.effect('offers filters only when they match, labels them Tests and hides cases that do not match', () =>
    Effect.gen(function* () {
      const onlyPassed: TestRunData = {
        files: { passed: 1, failed: 0, skipped: 0, total: 1 },
        tests: { passed: 1, failed: 0, skipped: 0, total: 1 },
        duration: '12ms',
        failures: [],
        byFile: [
          {
            file: 'src/only.test.ts',
            status: 'passed',
            tests: 1,
            failed: 0,
            skipped: 0,
            durationMs: 12,
            cases: [{ name: 'one', suites: [], status: 'passed', durationMs: 12 }],
          },
        ],
      }
      const plain = yield* HtmlScene.make(sample({ id: 'plain', data: onlyPassed }), {})
      plain.click(Locator.attr('data-test-run-toggle'))
      plain.expect(Locator.attr('aria-label', 'Tests')).toExist()
      plain.expect(Locator.attr('data-card-tab', 'all')).toHaveText('All1')
      plain.expect(Locator.attr('data-card-tab', 'failed')).toBeAbsent()
      plain.expect(Locator.attr('data-card-tab', 'skipped')).toBeAbsent()
      plain.expect(Locator.attr('data-card-tab', 'slow')).toBeAbsent()

      const s = yield* HtmlScene.make(sample({ data: failingData }), {})
      s.expect(Locator.attr('data-card-tab', 'all')).toHaveText('All66')
      s.expect(Locator.attr('data-card-tab', 'failed')).toHaveText('Failed1')
      s.expect(Locator.attr('data-card-tab', 'skipped')).toHaveText('Skipped2')
      s.expect(Locator.attr('data-card-tab', 'slow')).toHaveText('Slow1')
      s.childEmit(cardTabsChild.component, 'run-tests', cardTabsChild.selected('failed'))
      s.expect(Locator.attr('data-card-tab', 'failed')).toHaveAttribute('aria-selected', 'true')
      s.expect(Locator.attr('data-test-case')).toHaveCount(1)
      s.expect(Locator.attr('data-test-case')).toHaveAttribute('data-status', 'failed')
      s.expect(Locator.attr('data-test-file', 'src/passing.test.ts')).toBeAbsent()
      s.childEmit(cardTabsChild.component, 'run-tests', cardTabsChild.selected('skipped'))
      s.expect(Locator.attr('data-test-case')).toHaveCount(1)
      s.expect(Locator.attr('data-test-case')).toHaveAttribute('data-status', 'skipped')
      s.childEmit(cardTabsChild.component, 'run-tests', cardTabsChild.selected('slow'))
      s.expect(Locator.attr('data-test-case')).toHaveCount(1)
      s.expect(Locator.attr('data-test-case')).toHaveAttribute('data-status', 'passed')
      s.childEmit(cardTabsChild.component, 'run-tests', cardTabsChild.selected('all'))
      s.expect(Locator.attr('data-test-case')).toHaveCount(4)
      s.expect(Locator.attr('data-test-file')).toHaveCount(2)
    }),
  )

  it.effect('puts a failure under its case, with its diff legend and tinted lines, folded frames and the copied text', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(sample({ data: failingData }), {})
      const article = Locator.attr('data-failure', '0')
      s.expect(Locator.inside(Locator.attr('data-test-case'), article)).toExist()
      s.expect(Locator.inside(Locator.attr('data-test-file', 'src/foo.test.ts'), Locator.text('1/4 failed', { exact: true }))).toExist()
      s.expect(Locator.text('AssertionError')).toExist()
      assert.include(s.get(Locator.text('AssertionError')).attrs?.class ?? '', css.class({ color: 'danger-ink' }))
      s.expect(Locator.text('expected 3 to be 4')).toExist()
      s.expect(Locator.text('Check the sum')).toExist()
      s.expect(Locator.text('- Expected')).toExist()
      s.expect(Locator.text('+ Received')).toExist()
      const expected = s.get(Locator.attr('data-diff', 'expected'))
      const actual = s.get(Locator.attr('data-diff', 'actual'))
      assert.include(expected.attrs?.class ?? '', css.class({ backgroundColor: 'success-subtle' }))
      assert.include(actual.attrs?.class ?? '', css.class({ backgroundColor: 'danger-subtle' }))
      s.expect(Locator.attr('data-diff', 'expected')).toHaveText('- 3')
      s.expect(Locator.attr('data-diff', 'actual')).toHaveText('+ 4')
      assert.include(Locator.textOf(s.get(Locator.attr('data-excerpt'))), '❯ 12| expect(a + b).toBe(4)')
      s.expect(Locator.attr('data-failure-open')).toBeAbsent()
      s.expect(Locator.text('src/foo.test.ts:12:3')).toExist()

      assert.notInclude(Locator.textOf(s.root), 'at src/bar.ts:7:1')
      const framesButton = Locator.text('2 more frames')
      s.expect(framesButton).toExist()
      s.click(framesButton)
      assert.include(Locator.textOf(s.root), 'at src/bar.ts:7:1')
      s.click(framesButton)
      assert.notInclude(Locator.textOf(s.root), 'at src/bar.ts:7:1')

      const copied = testFailureText(failure)
      assert.include(copied, 'math > adds')
      assert.include(copied, 'src/foo.test.ts')
      assert.include(copied, 'src/foo.test.ts:12:3')
      assert.include(copied, 'AssertionError: expected 3 to be 4')
      assert.include(copied, 'Check the sum')
      assert.include(copied, '- 3')
      assert.include(copied, '+ 4')
      assert.include(copied, '❯ 12| expect(a + b).toBe(4)')
      s.click(Locator.attr('data-failure-copy'))
      assert.strictEqual(Locator.textOf(s.get(Locator.attr('data-copied'))), copied)
    }),
  )

  it.effect('puts a failure’s location and its actions in one row, plugin action before Copy, also without a location', () =>
    Effect.gen(function* () {
      const where = 'src/foo.test.ts:12:3'
      const withAction = (location: string | null) =>
        sample({
          id: 'actions-row',
          data: { ...failingData, failures: [{ ...failure, location }] },
          openLocation: location => ({ title: 'Open in editor', message: Message.Opened({ location }) }),
          action: 'Ask to fix',
        })
      const located = yield* HtmlScene.make(withAction(where), {})
      const row = Locator.attr('data-failure-row')
      located.expect(row).toExist()
      located.expect(Locator.inside(row, Locator.attr('data-failure-open', where))).toExist()
      located.expect(Locator.inside(row, Locator.attr('data-test-action'))).toExist()
      located.expect(Locator.inside(row, Locator.attr('data-failure-copy'))).toExist()
      const actions = located.get(Locator.attr('data-failure-actions')).children?.map(child => child.attrs ?? {}) ?? []
      assert.strictEqual(actions[0]?.['data-test-action'], '', 'the plugin action comes before Copy')
      assert.strictEqual(actions.at(-1)?.['data-failure-copy'], '', 'Copy is last in the actions')
      const rowChildren = located.get(row).children?.map(child => child.attrs ?? {}) ?? []
      const locationAt = rowChildren.findIndex(attrs => 'data-failure-location' in attrs)
      const actionsAt = rowChildren.findIndex(attrs => 'data-failure-actions' in attrs)
      assert.isAtLeast(locationAt, 0, 'the location is in the row')
      assert.isAbove(actionsAt, locationAt, 'the actions sit after the location in the same row')

      const bare = yield* HtmlScene.make(withAction(null), {})
      bare.expect(row).toExist()
      bare.expect(Locator.attr('data-failure-open')).toBeAbsent()
      bare.expect(Locator.inside(row, Locator.attr('data-failure-actions'))).toExist()
      bare.expect(Locator.inside(row, Locator.attr('data-failure-copy'))).toExist()
    }),
  )

  it.effect('draws a location as plain text while openLocation answers nothing, and as a titled button when it opens', () =>
    Effect.gen(function* () {
      const plain = yield* HtmlScene.make(sample({ data: failingData }), {})
      plain.expect(Locator.attr('data-failure-open')).toBeAbsent()
      plain.expect(Locator.text('src/foo.test.ts:12:3')).toExist()

      const opened = yield* HtmlScene.make(
        sample({
          data: failingData,
          openLocation: location => (location === failure.location ? { title: 'Open in editor', message: Message.Opened({ location }) } : null),
        }),
        {},
      )
      opened.expect(Locator.attr('data-failure-open')).toHaveAttribute('data-tip', 'Open in editor')
      opened.expect(Locator.attr('data-failure-open')).toHaveAttribute('aria-label', /Open in editor/u)
      opened.click(Locator.attr('data-failure-open'))
      assert.strictEqual(Locator.textOf(opened.get(Locator.attr('data-opened'))), 'src/foo.test.ts:12:3')
    }),
  )

  it.effect('still shows a failure whose file is not in byFile, under a synthesized failing file row', () =>
    Effect.gen(function* () {
      const unlisted = {
        ...failure,
        file: 'src/missing.test.ts',
        name: 'suite > missing test',
        location: 'src/missing.test.ts:4:1',
        frames: [],
      }
      const data: TestRunData = {
        files: { passed: 1, failed: 1, skipped: 0, total: 2 },
        tests: { passed: 1, failed: 1, skipped: 0, total: 2 },
        duration: '1s',
        failures: [unlisted],
        byFile: [passingFile],
      }
      const s = yield* HtmlScene.make(sample({ id: 'unlisted', data }), {})
      const rows = s.all(Locator.attr('data-test-file'))
      assert.strictEqual(rows[0]?.attrs?.['data-test-file'], 'src/missing.test.ts')
      s.expect(Locator.attr('data-test-file', 'src/missing.test.ts')).toExist()
      s.expect(Locator.inside(Locator.attr('data-test-file', 'src/missing.test.ts'), Locator.text('1 failed', { exact: true }))).toExist()
      s.expect(Locator.text('1/1 failed', { exact: true })).toBeAbsent()
      s.expect(Locator.inside(Locator.attr('data-test-file', 'src/missing.test.ts'), Locator.attr('data-failure', '0'))).toExist()
      s.childEmit(cardTabsChild.component, 'unlisted-tests', cardTabsChild.selected('failed'))
      s.expect(Locator.attr('data-test-file', 'src/missing.test.ts')).toExist()
      s.expect(Locator.attr('data-test-file', 'src/passing.test.ts')).toBeAbsent()
    }),
  )

  it.effect('collapses more than eight file rows to the failing ones and four others, then shows every file on the more button', () =>
    Effect.gen(function* () {
      const passingFiles = Array.from({ length: 8 }, (_, index): TestRunFile => ({
        file: `src/p${String(index + 1)}.test.ts`,
        status: 'passed',
        tests: 1,
        failed: 0,
        skipped: 0,
        durationMs: 5,
      }))
      const failFile: TestRunFile = {
        file: 'src/fail.test.ts',
        status: 'failed',
        tests: 1,
        failed: 1,
        skipped: 0,
        durationMs: 10,
        cases: [{ name: 'boom', suites: ['fail'], status: 'failed', durationMs: 10 }],
      }
      const boom = { ...failure, file: 'src/fail.test.ts', name: 'fail > boom', frames: [] }
      const data: TestRunData = {
        files: { passed: 11, failed: 1, skipped: 0, total: 12 },
        tests: { passed: 8, failed: 1, skipped: 0, total: 9 },
        duration: '1s',
        failures: [boom],
        byFile: [...passingFiles, failFile],
      }
      const s = yield* HtmlScene.make(sample({ id: 'more', data }), {})
      s.expect(Locator.attr('data-test-file')).toHaveCount(5)
      s.expect(Locator.attr('data-test-run-more')).toHaveText('4 more files passed')
      s.expect(Locator.text('3 more files passed')).toExist()
      s.click(Locator.attr('data-test-run-more'))
      s.expect(Locator.attr('data-test-file')).toHaveCount(9)
      s.expect(Locator.attr('data-test-run-more')).toBeAbsent()

      const notListed = yield* HtmlScene.make(sample({ id: 'not-listed', data: { ...data, files: { passed: 10, failed: 2, skipped: 0, total: 12 } } }), {})
      notListed.expect(Locator.text('3 more files not listed')).toExist()
    }),
  )

  it.effect('reads No tests ran as plain text with no glyph when there is nothing to unfold', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(sample({ data: emptyData }), {})
      s.expect(Locator.attr('data-test-run-toggle')).toBeAbsent()
      s.expect(Locator.text('No tests ran')).toExist()
      s.expect(Locator.attr('aria-hidden', 'true')).toHaveCount(0)
      s.expect(Locator.attr('data-test-run-bar')).toBeAbsent()
      s.expect(Locator.attr('data-card-tab', 'all')).toBeAbsent()
    }),
  )
})
