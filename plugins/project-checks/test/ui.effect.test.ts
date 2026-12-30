import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { css } from '@notrecode/design/css'
import { IslandEvents } from '@notrecode/web-plugin'
import { cardTabsChild } from '@notrecode/web-plugin/card-tabs'
import { pagePathOpeners } from '@notrecode/web-plugin/path-openers'
import { Effect, Schema } from 'effect'
import type { CheckResult, CheckRun, TestFailure, TestSummary } from '../src/contracts.ts'
import resultsCardIsland, {
  AskRerun,
  AskToFix,
  ChecksCardCopy,
  ChecksCardEvents,
  ChecksCardMessage,
  ChecksCardNoDeps,
  CopyText,
  LoadCard,
  RerunChecks,
} from '../src/ui/results-card.ts'
import { checksResultsCard } from '../src/ui-metadata.ts'

/**
 * The check results card under a `checks.run` tool row (`timeline.card:checks.run`), as an Effect UI island: the
 * receipt's summary, one row per check with its status, exit code and duration, the check that failed open first with
 * the trimmed output folded inside it, the one command a person can run for that failure, Run again behind a confirm
 * (it runs the project's own commands) and Ask to fix, which posts the failure to the thread and starts a turn.
 *
 * The scenes below drive the component itself; `project-checks.test.ts` proves the plugin declares this slot item, and
 * `apps/web/test/checks-card.system.test.ts` draws it on the running app at 1280 and 390 px.
 */

const declared = {
  _tag: 'SlotItem',
  plugin: 'project-checks',
  slot: 'timeline.card:checks.run',
  id: 'project-checks.results-card',
  title: 'Check results',
  source: { _tag: 'Island', module: '@notrecode/project-checks/ui/results-card' },
} as const

/** One failing test, with the diff and the excerpt the reporter printed around it. */
const failure: TestFailure = {
  file: 'src/add.test.ts',
  name: 'adds',
  message: 'expected 3 to be 4',
  location: 'src/add.test.ts:7',
  diff: [
    { kind: 'expected', text: '4' },
    { kind: 'actual', text: '3' },
  ],
  excerpt: [{ line: 7, text: 'expect(add(1, 2)).toBe(4)', failing: true }],
}

const passed = (over: Partial<CheckResult> = {}): CheckResult => ({
  checkId: 'lint',
  label: 'Lint',
  status: 'passed',
  required: true,
  exitCode: 0,
  startedAt: 1_767_225_600_000,
  durationMs: 900,
  output: 'no findings\n',
  tests: null,
  ...over,
})

const failed = (over: Partial<CheckResult> = {}): CheckResult => ({
  checkId: 'test',
  label: 'Tests',
  status: 'failed',
  required: true,
  exitCode: 1,
  startedAt: 1_767_225_600_900,
  durationMs: 3_300,
  output: '\n  one line\n  two lines\n\n',
  tests: {
    reporter: 'vitest',
    files: { passed: 0, failed: 1, skipped: 0, total: 1 },
    tests: { passed: 4, failed: 1, skipped: 0, total: 5 },
    failures: [failure],
    byFile: [{ file: 'src/add.test.ts', status: 'failed', tests: 5, failed: 1, skipped: 0, durationMs: 120 }],
  },
  ...over,
})

/** A receipt: one passing check and one failing one, which is the shape the card is for. */
const receipt = (over: Partial<CheckRun> = {}): CheckRun => ({
  id: 'rc-1',
  threadId: 't-1',
  root: '/repo',
  revision: 'abc123',
  trigger: 'manual',
  by: 'root',
  startedAt: 1_767_225_600_000,
  durationMs: 4_200,
  status: 'failed',
  skipped: [],
  summary: '1/2 passed · Tests failed (exit 1)',
  results: [passed(), failed()],
  ...over,
})

const loaded = (over: Partial<CheckRun> = {}) => ChecksCardMessage.Loaded({ receipt: receipt(over) })

/** A report with one failing file, its failing test and a passing one beside it: what a filter and a file row act on. */
const listedReport = (file: string, name: string): TestSummary => ({
  reporter: 'vitest',
  files: { passed: 0, failed: 1, skipped: 0, total: 1 },
  tests: { passed: 1, failed: 1, skipped: 0, total: 2 },
  failures: [{ ...failure, file, name, location: `${file}:7` }],
  byFile: [
    {
      file,
      status: 'failed',
      tests: 2,
      failed: 1,
      skipped: 0,
      durationMs: 20,
      cases: [
        { name, suites: [], status: 'failed', durationMs: 12 },
        { name: 'holds', suites: [], status: 'passed', durationMs: 8 },
      ],
    },
  ],
})

/** A check that reports a failing file with its tests. */
const tested = (checkId: string, label: string, file: string, name: string): CheckResult => ({
  ...failed({ checkId, label }),
  tests: listedReport(file, name),
})

/** A check that reports a passing file with its tests: a file row a person unfolds themselves. */
const greenReport: TestSummary = {
  reporter: 'vitest',
  files: { passed: 1, failed: 0, skipped: 0, total: 1 },
  tests: { passed: 2, failed: 0, skipped: 0, total: 2 },
  failures: [],
  byFile: [
    {
      file: 'src/green.test.ts',
      status: 'passed',
      tests: 2,
      failed: 0,
      skipped: 0,
      durationMs: 12,
      cases: [
        { name: 'one', suites: ['green'], status: 'passed', durationMs: 6 },
        { name: 'two', suites: ['green'], status: 'passed', durationMs: 6 },
      ],
    },
  ],
}

/** The card as the timeline mounts it: its one read at mount answered with the receipt. */
const opened = (message: typeof ChecksCardMessage.Type = loaded()) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(ChecksCardNoDeps, {})

    return s.resolve(LoadCard, message)
  })

const inCheck = (checkId: string, locator: Parameters<typeof Locator.inside>[1]) => Locator.inside(Locator.attr('data-check', checkId), locator)
const inFile = (file: string, locator: Parameters<typeof Locator.inside>[1]) => Locator.inside(Locator.attr('data-test-file', file), locator)

describe('the checks card on Effect UI', () => {
  it.effect('the card the timeline draws is this package’s own island, exporting a component and its events', () =>
    Effect.sync(() => {
      assert.deepStrictEqual(checksResultsCard, declared)
      assert.strictEqual(resultsCardIsland.events, ChecksCardEvents)
      // Below a second the card keeps milliseconds; above it, one decimal of seconds: the same words the CLI renders.
      assert.deepStrictEqual([999, 1_200, 42_000].map(ChecksCardCopy.seconds), ['999ms', '1.2s', '42.0s'])
    }),
  )

  it.effect('a failure names the command that runs its check again, and a card with no thread still names the check', () =>
    Effect.sync(() => {
      assert.strictEqual(ChecksCardCopy.recoveryCommand({ threadId: 't-1', checkId: 'test' }), 'notre checks run --checks test --thread t-1')
      assert.strictEqual(ChecksCardCopy.recoveryCommand({ threadId: '', checkId: 'test' }), 'notre checks run --checks test')
    }),
  )

  it.effect('scene: one row per check, and the one that failed is drawn open with its files, diff and excerpt', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.expect(Locator.attr('data-project-checks', 'card'))
        .toExist()
        .expect(Locator.attr('data-project-checks', 'card'))
        .toHaveAccessibleName('Check results')
        .expect(Locator.attr('data-checks-summary', ''))
        .toHaveText('1/2 passed · Tests failed (exit 1) · 4.2s')
        .expect(Locator.attr('data-check'))
        .toHaveCount(2)
        // The failing check opens itself; the passing one above it stays shut.
        .expect(inCheck('test', Locator.attr('aria-expanded', 'true')))
        .toExist()
        .expect(inCheck('lint', Locator.attr('aria-expanded', 'false')))
        .toExist()
        .expect(inCheck('lint', Locator.attr('data-check-head', '')))
        .toHaveText(/^Lint\s*900ms$/u)
        .expect(inCheck('test', Locator.attr('data-check-head', '')))
        .toHaveText(/^Tests · 4\/5\s*3\.3s$/u)
        // The shared drawing's own file row: the file, its tally and how long it took.
        .expect(Locator.attr('data-test-file', 'src/add.test.ts'))
        .toExist()
        .expect(inFile('src/add.test.ts', Locator.text('add.test.ts')))
        .toExist()
        .expect(inFile('src/add.test.ts', Locator.text('1/5 failed')))
        .toExist()
        .expect(inFile('src/add.test.ts', Locator.text('120ms')))
        .toExist()
        .expect(Locator.attr('data-failure', '0'))
        .toExist()
        .expect(inCheck('test', Locator.text('adds')))
        .toExist()
        .expect(inCheck('test', Locator.text('expected 3 to be 4')))
        .toExist()
        .expect(Locator.attr('data-diff', 'expected'))
        .toHaveText('- 4')
        .expect(Locator.attr('data-diff', 'actual'))
        .toHaveText('+ 3')
        .expect(Locator.attr('data-excerpt-line', '7'))
        .toHaveText(/❯ 7\| expect\(add\(1, 2\)\)\.toBe\(4\)/u)
    }),
  )

  it.effect('scene: a row names its exit code only when the summary does not, while the head keeps its words', () =>
    Effect.gen(function* () {
      const s = yield* opened(
        loaded({
          summary: '1/3 passed · Tests failed (exit 1)',
          results: [
            passed({ checkId: 'types', label: 'Types' }),
            failed({ exitCode: 1 }),
            failed({ checkId: 'lint', label: 'Lint', exitCode: 2, durationMs: 900, tests: null }),
          ],
        }),
      )
      s.expect(Locator.attr('data-checks-summary', '')).toHaveText('1/3 passed · Tests failed (exit 1) · 4.2s')
      // The exit code stays with its word: the summary is one line on a desktop and wraps on a phone.
      assert.include(Locator.textOf(s.get(Locator.attr('data-checks-summary', ''))) ?? '', 'Tests failed (exit\u00a01)')
      s.expect(inCheck('test', Locator.attr('data-check-head', ''))).toHaveText(/^Tests · 4\/5\s*3\.3s$/u)
      s.expect(inCheck('lint', Locator.attr('data-check-head', ''))).toHaveText(/^Lint \(exit 2\)\s*900ms$/u)
    }),
  )

  it.effect('scene: the output is folded inside the check that is open, trimmed, and only that check’s is drawn', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.expect(Locator.attr('data-checks-output', 'test'))
        .toExist()
        .expect(Locator.attr('data-checks-output', 'test'))
        // Trailing blank lines are the shell's, not a person's: the card trims what it folds.
        .toHaveText('one line two lines')
        .expect(Locator.attr('data-checks-output', 'lint'))
        .toBeAbsent()
      // Opening the passing check folds the failing one away, with its output and its command.
      s.click(inCheck('lint', Locator.attr('data-check-toggle', '')))
        .expect(inCheck('lint', Locator.attr('aria-expanded', 'true')))
        .toExist()
        .expect(Locator.attr('data-checks-output', 'lint'))
        .toHaveText('no findings')
        .expect(Locator.attr('data-checks-output', 'test'))
        .toBeAbsent()
        .expect(Locator.attr('data-checks-recovery', 'test'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a failed check names one recovery command, and the one that passed names none', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.expect(Locator.attr('data-checks-recovery', 'test'))
        .toExist()
        .expect(Locator.attr('data-checks-recovery', 'test'))
        .toHaveText(/Run it again from a terminal: notre checks run --checks test --thread t-1/u)
        .expect(Locator.attr('data-checks-recovery', 'lint'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a missing receipt says what to do, and names the error rather than an empty card', () =>
    Effect.gen(function* () {
      const s = yield* opened(ChecksCardMessage.Failed({ message: 'CheckRunNotFound: no check receipt for that call — run `notre checks run`.' }))
      s.expect(Locator.attr('data-checks-summary', ''))
        .toHaveText('Checks unavailable')
        .expect(Locator.attr('data-checks-error', ''))
        .toHaveAttribute('role', 'alert')
        .expect(Locator.attr('data-checks-error', ''))
        .toHaveText('CheckRunNotFound: no check receipt for that call — run `notre checks run`.')
        .expect(Locator.attr('data-check'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: Run again asks first, runs the checks once on the confirm, and a cancel runs nothing', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.click(Locator.attr('data-checks-action', 'rerun'))
        // Nothing has run yet: the page dialog asks, a question, not a queue, and a no runs nothing.
        .expectExact(AskRerun.make({}))
        .resolve(AskRerun, ChecksCardMessage.RerunCancelled())
        .expectNone()
        .click(Locator.attr('data-checks-action', 'rerun'))
        .resolve(AskRerun, ChecksCardMessage.RerunConfirmed())
        .expectExact(RerunChecks.make({}))
        .expect(Locator.attr('data-checks-action', 'rerun'))
        .toHaveText('Running…')
        .resolve(RerunChecks, loaded({ id: 'rc-2', status: 'passed', summary: '2/2 passed', results: [passed(), passed({ checkId: 'test', label: 'Tests' })] }))
        .expect(Locator.attr('data-checks-summary', ''))
        .toHaveText('2/2 passed · 4.2s')
        .expect(Locator.attr('data-checks-action', 'rerun'))
        .toHaveText('Run again')
    }),
  )

  it.effect('scene: a rerun that failed says why and keeps the receipt it already had', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.click(Locator.attr('data-checks-action', 'rerun'))
        .resolve(AskRerun, ChecksCardMessage.RerunConfirmed())
        .resolve(RerunChecks, ChecksCardMessage.Failed({ message: 'NoChecksDeclared: this project declares no checks — declare them.' }))
        .expect(Locator.attr('data-checks-error', ''))
        .toHaveText('NoChecksDeclared: this project declares no checks — declare them.')
        .expect(Locator.attr('data-checks-summary', ''))
        .toHaveText('1/2 passed · Tests failed (exit 1) · 4.2s')
        .expect(Locator.attr('data-checks-action', 'rerun'))
        .toHaveText('Run again')
    }),
  )

  it.effect('scene: Ask to fix posts the failure once and reads Sent, disabled', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.click(Locator.attr('data-failure-action', 'ask'))
        .expectExact(AskToFix.make({ key: 'rc-1:test:0', text: ChecksCardCopy.fixText(receipt(), failed(), failure) }))
        .expect(Locator.attr('data-failure-action', 'ask'))
        .toHaveText('Asking…')
        .resolve(AskToFix, ChecksCardMessage.Fixed({ key: 'rc-1:test:0' }))
        .expect(Locator.attr('data-failure-action', 'ask'))
        .toHaveText('Sent')
        .expect(Locator.attr('data-failure-action', 'ask'))
        .toBeDisabled()
    }),
  )

  it.effect('scene: an Ask to fix the thread refused says why, and leaves the button pressable again', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.click(Locator.attr('data-failure-action', 'ask'))
        .resolve(AskToFix, ChecksCardMessage.FixFailed({ key: 'rc-1:test:0', message: 'PolicyRefused: a viewer may not post to this thread.' }))
        .expect(Locator.attr('data-checks-error', ''))
        .toHaveText('PolicyRefused: a viewer may not post to this thread.')
        .expect(Locator.attr('data-failure-action', 'ask'))
        .toHaveText('Ask to fix')
        .expect(Locator.attr('data-failure-action', 'ask'))
        .toBeDisabled(false)
    }),
  )

  it.effect('scene: two cards on one page keep their own open check (writing plugins, rule 7)', () =>
    Effect.gen(function* () {
      const one = yield* opened()
      const two = yield* opened(loaded({ id: 'rc-3' }))
      one
        .click(inCheck('lint', Locator.attr('data-check-toggle', '')))
        .expect(inCheck('lint', Locator.attr('aria-expanded', 'true')))
        .toExist()
      two.expect(inCheck('lint', Locator.attr('aria-expanded', 'false'))).toExist()
      two.expect(inCheck('test', Locator.attr('aria-expanded', 'true'))).toExist()
    }),
  )

  // The shared drawing keeps its filters and folds under the keys a card hands it: each check hands its own.
  it.effect('scene: a test filter pressed in one check leaves the other check’s filter alone', () =>
    Effect.gen(function* () {
      const s = yield* opened(
        loaded({
          results: [tested('unit', 'Unit tests', 'src/add.test.ts', 'adds'), tested('web', 'Web tests', 'src/web.test.ts', 'renders')],
        }),
      )
      // The check that failed is the one open first, its failing file unfolded: both of its tests show.
      s.expect(inCheck('unit', Locator.attr('data-test-case'))).toHaveCount(2)
      s.childEmit(cardTabsChild.component, 'checks-rc-1-unit-tests', cardTabsChild.selected('failed'))
        .expect(inCheck('unit', Locator.attr('data-card-tab', 'failed')))
        .toHaveAttribute('aria-selected', 'true')
        .expect(inCheck('unit', Locator.attr('data-test-case')))
        .toHaveCount(1)
      // One check is open at a time, never one filter: the next check starts on All.
      s.click(inCheck('web', Locator.attr('data-check-toggle', '')))
        .expect(inCheck('web', Locator.attr('data-card-tab', 'all')))
        .toHaveAttribute('aria-selected', 'true')
        .expect(inCheck('web', Locator.attr('data-test-case')))
        .toHaveCount(2)
      // Back on the first check, the filter it was left on is still its own.
      s.click(inCheck('unit', Locator.attr('data-check-toggle', '')))
        .expect(inCheck('unit', Locator.attr('data-card-tab', 'failed')))
        .toHaveAttribute('aria-selected', 'true')
        .expect(inCheck('unit', Locator.attr('data-test-case')))
        .toHaveCount(1)
    }),
  )

  it.effect('scene: a passing file row unfolds its own tests on a press, and folds them on the next', () =>
    Effect.gen(function* () {
      const s = yield* opened(loaded({ results: [{ ...failed(), tests: greenReport }] }))
      const row = inCheck('test', Locator.attr('data-test-file-toggle'))
      s.expect(inCheck('test', Locator.attr('data-test-case'))).toBeAbsent()
      s.click(row)
        .expect(inCheck('test', Locator.attr('data-test-case')))
        .toHaveCount(2)
      s.click(row)
        .expect(inCheck('test', Locator.attr('data-test-case')))
        .toBeAbsent()
    }),
  )

  // A check can fail with no failing test — a crash outside one, a coverage limit — and its output is then the only
  // explanation a person has: folding it away would hide the reason.
  it.effect('scene: a failed check whose report names no failure keeps its output unfolded', () =>
    Effect.gen(function* () {
      const crashed = failed({
        tests: {
          reporter: 'vitest',
          files: { passed: 1, failed: 0, skipped: 0, total: 1 },
          tests: { passed: 3, failed: 0, skipped: 0, total: 3 },
          failures: [],
          byFile: [],
        },
      })
      const unfolded = yield* opened(loaded({ results: [crashed] }))
      unfolded
        .expect(inCheck('test', Locator.attr('data-checks-output', 'test')))
        .toExist()
        .expect(Locator.inside(Locator.tag('details'), Locator.attr('data-checks-output', 'test')))
        .toBeAbsent()
        .expect(Locator.tag('details'))
        .toBeAbsent()
      // One named failure is a report a person folds: there, the output is the tail and not the explanation.
      const folded = yield* opened()
      folded.expect(Locator.inside(Locator.tag('details'), Locator.attr('data-checks-output', 'test'))).toExist()
    }),
  )

  it.effect('scene: a check with tests folds its output in a details, and one without tests draws it as before', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.expect(Locator.inside(Locator.tag('details'), Locator.attr('data-checks-output', 'test'))).toExist()
      s.expect(Locator.inside(Locator.tag('details'), Locator.text('Output'))).toExist()
      s.expect(Locator.inside(Locator.tag('details'), Locator.attr('aria-hidden', 'true'))).toExist()
      // Opening the check that has no report: its output is not a fold, because there is nothing to fold it under.
      s.click(inCheck('lint', Locator.attr('data-check-toggle', '')))
        .expect(inCheck('lint', Locator.attr('data-checks-output', 'lint')))
        .toHaveText('no findings')
      s.expect(Locator.inside(Locator.tag('details'), Locator.attr('data-checks-output', 'lint'))).toBeAbsent()
    }),
  )

  it.effect('scene: only what failed is red, so the summary line keeps the normal ink', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      const summary = s.get(Locator.attr('data-checks-summary', '')).attrs?.['class'] ?? ''
      assert.notInclude(summary, css.class({ color: 'danger-ink' }))
      assert.notInclude(summary, css.class({ color: 'success-ink' }))
      // The red is the failing row's own mark.
      const mark = s.get(Locator.inside(inCheck('test', Locator.attr('aria-label', 'failed')), Locator.attr('aria-hidden', 'true')))
      assert.include(mark.attrs?.['class'] ?? '', css.class({ color: 'danger-ink' }))
      // A span's label is only read out when it says it is an image: the header's mark and each row's.
      assert.strictEqual(s.all(Locator.attr('role', 'img')).length, 3, 'the header mark and the mark of each of the two checks')
    }),
  )

  it.effect('scene: Copy on a failure copies the test and what it said, and a page without a clipboard says so', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.click(Locator.attr('data-failure-copy'))
      const [pending] = s.current.pending
      if (pending === undefined) throw new Error('Copy pressed issued no command')
      const args = pending.command.args
      const text = Schema.is(Schema.Struct({ text: Schema.String }))(args) ? args.text : ''
      assert.include(text, 'adds', 'the copied text names the test')
      assert.include(text, 'expected 3 to be 4', 'and what it said')
      s.resolve(CopyText, ChecksCardMessage.Copied({ ok: true }))
        .expect(Locator.attr('data-checks-error', ''))
        .toBeAbsent()
      // A page whose clipboard refuses says so, rather than pretending it copied.
      s.click(Locator.attr('data-failure-copy'))
      const [refused] = s.current.pending
      if (refused === undefined) throw new Error('Copy pressed issued no command')
      s.resolve(CopyText, ChecksCardMessage.Copied({ ok: false }))
        .expect(Locator.attr('data-checks-error', ''))
        .toHaveText('The clipboard is not available on this page.')
    }),
  )

  // dshfiles' test-runs `LocationLink`: where a test failed is a press that opens the file at that line.
  it.effect('scene: a failure\u2019s location opens the file at its line through the opener a plugin declares, else stays text', () =>
    Effect.gen(function* () {
      const plain = yield* opened()
      plain.expect(Locator.attr('data-failure-open')).toBeAbsent()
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
      const tests = {
        reporter: 'vitest',
        files: { passed: 0, failed: 1, skipped: 0, total: 1 },
        tests: { passed: 4, failed: 1, skipped: 0, total: 5 },
        failures: [{ ...failure, location: 'src/add.ts:12:5' }],
        byFile: [],
      } as const
      const s = yield* opened(loaded({ results: [passed(), failed({ tests })] }))
      s.expect(Locator.attr('data-failure-open'))
        .toHaveAttribute('aria-label', 'Open in editor: src/add.ts:12:5')
        .expect(Locator.attr('data-failure-open'))
        .toHaveText('src/add.ts:12:5')
        .click(Locator.attr('data-failure-open'))
        .emitted(IslandEvents.RunCommand({ command: 'hostopen.path', input: { thread: 't-1', path: 'src/add.ts', line: 12 } }))
    }).pipe(Effect.scoped),
  )

  it.effect('the text Ask to fix posts names the test, its diff, its excerpt and the command that proves the fix', () =>
    Effect.sync(() => {
      const text = ChecksCardCopy.fixText(receipt(), failed(), failure)
      for (const line of [
        'Fix the failing test `adds` in `src/add.test.ts` (src/add.test.ts:7).',
        'expected 3 to be 4',
        '- 4',
        '+ 3',
        '❯ 7| expect(add(1, 2)).toBe(4)',
        'checks_run { "checks": ["test"] }',
        'Receipt rc-1.',
      ])
        assert.include(text, line)
    }),
  )
})
