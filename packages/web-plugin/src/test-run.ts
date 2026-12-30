/**
 * One test run drawn flat: headline summary, tally bar, filters, per-file rows with their cases, and failure detail
 * (message, hint, diff, excerpt, location, folded frames, actions). Stateless: every open, closed and filter choice is
 * read with state.ui(key) and changed with state.set(key, value).
 * Adapted from @dshfiles/test-runs (MIT, astahmer/dshfiles).
 */
import type { View } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { buttonClasses } from './button-classes.ts'
import { cardTabs, type CardTab } from './card-tabs.ts'
import { classes, srOnly, truncate } from './design.ts'
import { iconMasks } from './icons.ts'
import { crossGlyph, tickGlyph } from './status-glyph.ts'

export interface TestCaseRow {
  readonly name: string
  readonly suites: ReadonlyArray<string>
  readonly status: 'passed' | 'failed' | 'skipped' | 'timeout'
  readonly durationMs: number | null
}

export interface TestRunFile {
  readonly file: string
  readonly status: 'passed' | 'failed' | 'skipped'
  readonly tests: number
  readonly failed: number
  readonly skipped: number
  readonly durationMs: number | null
  readonly cases?: ReadonlyArray<TestCaseRow> | undefined
}

export interface TestRunFailure {
  readonly file: string
  readonly name: string
  readonly message: string
  readonly hint?: string | undefined
  readonly location: string | null
  readonly diff: ReadonlyArray<{ readonly kind: 'expected' | 'actual' | 'context'; readonly text: string }>
  readonly excerpt: ReadonlyArray<{ readonly line: number; readonly text: string; readonly failing: boolean }>
  readonly frames?: ReadonlyArray<string> | undefined
}

interface TestTally {
  readonly passed: number
  readonly failed: number
  readonly skipped: number
  readonly total: number
}

export interface TestRunData {
  readonly files: TestTally | null
  readonly tests: TestTally
  readonly duration: string | null
  readonly failures: ReadonlyArray<TestRunFailure>
  readonly byFile: ReadonlyArray<TestRunFile>
}

type Filter = 'all' | 'failed' | 'skipped' | 'slow'

type FileRow = Omit<TestRunFile, 'tests'> & { readonly tests: number | null }

interface FailureEntry {
  readonly failure: TestRunFailure
  readonly index: number
}

interface CaseEntry {
  readonly test: TestCaseRow
  readonly failureIndex: number | null
}

const slowThresholdMs = 300

const styles = {
  root: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.75,
    minWidth: 0,
    color: 'fg',
    '& ul[data-test-list]': { margin: 0, padding: 0, listStyleType: 'none' },
    '& ul[data-test-list] > li': { margin: 0 },
  }),
  head: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    width: '100%',
    minWidth: 0,
    minHeight: 'control-sm',
    padding: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'fg',
    fontFamily: 'sans',
    fontSize: 'sm',
    textAlign: 'start',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '2px' },
    phone: { minHeight: 'tap' },
    touch: { minHeight: 'tap' },
  }),
  headPlain: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    width: '100%',
    minWidth: 0,
    minHeight: 'control-sm',
    padding: 0,
    color: 'fg',
    fontFamily: 'sans',
    fontSize: 'sm',
    phone: { minHeight: 'tap' },
    touch: { minHeight: 'tap' },
  }),
  parts: css.class({ flex: '1 1 auto', minWidth: 0, overflowWrap: 'anywhere' }),
  partText: css.class({ color: 'fg' }),
  failedText: css.class({ color: 'danger-ink' }),
  headDuration: css.class({
    marginLeft: 'auto',
    flex: 'none',
    fontFamily: 'mono',
    fontSize: '2xs',
    color: 'fg-muted',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  }),
  body: css.class({ display: 'flex', flexDirection: 'column', gap: 0.75, minWidth: 0 }),
  bar: css.class({
    display: 'flex',
    width: '100%',
    height: '4px',
    overflow: 'hidden',
    borderRadius: 'xs',
    backgroundColor: 'bg-muted',
  }),
  barPart: css.class({ display: 'block', height: '100%' }),
  barFailed: css.class({ backgroundColor: 'danger', minWidth: '4px' }),
  barPassed: css.class({ backgroundColor: 'success' }),
  barSkipped: css.class({ backgroundColor: 'border' }),
  files: css.class({ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 0.25, minWidth: 0 }),
  file: css.class({ display: 'flex', flexDirection: 'column', minWidth: 0 }),
  fileRow: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    width: '100%',
    minWidth: 0,
    minHeight: 'control-sm',
    paddingInline: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'fg',
    fontFamily: 'sans',
    fontSize: 'sm',
    textAlign: 'start',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '2px' },
    phone: { minHeight: 'tap' },
    touch: { minHeight: 'tap' },
  }),
  fileRowPlain: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    minWidth: 0,
    minHeight: 'control-sm',
    paddingInline: 0,
    color: 'fg',
    fontFamily: 'sans',
    fontSize: 'sm',
    phone: { minHeight: 'tap' },
    touch: { minHeight: 'tap' },
  }),
  path: css.class({ flex: '1 1 0', minWidth: 0, display: 'flex', alignItems: 'baseline', gap: 0.5, overflow: 'hidden' }),
  fileName: css.class({ flex: '0 1 auto', minWidth: 0, fontWeight: 'medium' }),
  folder: css.class({ flex: '1 1 auto', minWidth: 0, color: 'fg-subtle' }),
  metaFailed: css.class({ flex: 'none', color: 'danger-ink', fontSize: '2xs', whiteSpace: 'nowrap' }),
  metaQuiet: css.class({ flex: 'none', color: 'fg-muted', fontSize: '2xs', whiteSpace: 'nowrap' }),
  time: css.class({
    flex: 'none',
    fontFamily: 'mono',
    fontSize: '2xs',
    color: 'fg-muted',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  }),
  fileBody: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, paddingLeft: 1.5, minWidth: 0 }),
  suite: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, minWidth: 0 }),
  suiteHeading: css.class({ color: 'fg-muted', fontSize: '2xs', fontWeight: 'medium', paddingBlock: 0.25 }),
  cases: css.class({ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 0.25, minWidth: 0 }),
  caseItem: css.class({ display: 'flex', flexDirection: 'column', minWidth: 0 }),
  caseRow: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 0.75,
    minHeight: 'control-sm',
    minWidth: 0,
    phone: { minHeight: 'tap' },
    touch: { minHeight: 'tap' },
  }),
  caseName: css.class({ flex: '1 1 0', minWidth: 0, fontSize: 'sm' }),
  quietText: css.class({ color: 'fg-muted' }),
  timedOut: css.class({ flex: 'none', color: 'warning-ink', fontSize: '2xs', fontWeight: 'medium', whiteSpace: 'nowrap' }),
  glyphBox: css.class({ display: 'inline-grid', placeItems: 'center', width: '16px', height: '16px', flex: 'none' }),
  glyphMuted: css.class({ color: 'fg-muted' }),
  glyphWarning: css.class({ color: 'warning-ink' }),
  dash: css.class({ display: 'block', width: '8px', height: '2px', backgroundColor: 'currentColor', borderRadius: 'xs' }),
  moreNotListed: css.class({ color: 'fg-muted', fontSize: '2xs', paddingBlock: 0.25 }),
  moreButton: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    minHeight: 'control-sm',
    paddingInline: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'fg-muted',
    fontFamily: 'sans',
    fontSize: '2xs',
    textAlign: 'start',
    cursor: 'pointer',
    _hover: { color: 'fg' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '2px' },
    phone: { minHeight: 'tap' },
    touch: { minHeight: 'tap' },
  }),
  failureBlock: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, minWidth: 0 }),
  failureHeading: css.class({ fontSize: 'sm', fontWeight: 'medium', color: 'fg', overflowWrap: 'anywhere', paddingLeft: 1.5 }),
  mutedText: css.class({ color: 'fg-muted' }),
  failure: css.class({ display: 'flex', flexDirection: 'column', gap: 0.75, paddingBlock: 0.5, paddingLeft: 1.5, minWidth: 0 }),
  errorName: css.class({ color: 'danger-ink', fontWeight: 'medium', fontFamily: 'mono', fontSize: 'xs' }),
  message: css.class({
    fontFamily: 'mono',
    fontSize: 'xs',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    color: 'fg',
  }),
  hint: css.class({
    fontFamily: 'mono',
    fontSize: '2xs',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    color: 'fg-muted',
  }),
  codeBox: css.class({ display: 'flex', flexDirection: 'column', minWidth: 0, borderRadius: 'sm', backgroundColor: 'bg-code', overflow: 'hidden' }),
  codeScroll: css.class({ overflowX: 'auto', minWidth: 0, paddingBlock: 0.5 }),
  legend: css.class({ display: 'flex', alignItems: 'center', gap: 1.5, paddingInline: 0.75, paddingBlock: 0.5, fontSize: '2xs' }),
  legendExpected: css.class({ color: 'success-ink' }),
  legendActual: css.class({ color: 'danger-ink' }),
  diffLine: css.class({
    display: 'block',
    width: 'max-content',
    minWidth: '100%',
    boxSizing: 'border-box',
    paddingInline: 0.75,
    fontFamily: 'mono',
    fontSize: '2xs',
    whiteSpace: 'pre',
  }),
  diffExpected: css.class({ backgroundColor: 'success-subtle' }),
  diffActual: css.class({ backgroundColor: 'danger-subtle' }),
  diffContext: css.class({ color: 'fg-muted' }),
  excerptLine: css.class({
    display: 'block',
    width: 'max-content',
    minWidth: '100%',
    boxSizing: 'border-box',
    paddingInline: 0.75,
    fontFamily: 'mono',
    fontSize: '2xs',
    whiteSpace: 'pre',
  }),
  excerptFailing: css.class({ fontWeight: 'medium', color: 'fg' }),
  locationButton: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    minHeight: 'control-sm',
    padding: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'accent-ink',
    fontFamily: 'mono',
    fontSize: '2xs',
    lineHeight: 'inherit',
    textAlign: 'start',
    overflowWrap: 'anywhere',
    cursor: 'pointer',
    textUnderlineOffset: '2px',
    _hover: { textDecoration: 'underline' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '1px' },
    phone: { minHeight: 'tap' },
    touch: { minHeight: 'tap' },
  }),
  locationText: css.class({ fontFamily: 'mono', fontSize: '2xs', color: 'fg-muted', overflowWrap: 'anywhere' }),
  frames: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, minWidth: 0 }),
  frame: css.class({ fontFamily: 'mono', fontSize: '2xs', color: 'fg-muted', overflowWrap: 'anywhere' }),
  // One row while the location fits whole beside the actions; otherwise the row wraps, the location keeps its line and the actions go below it, at the right end. Only a location longer than the whole card breaks inside its text.
  failureRow: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.5, minWidth: 0 }),
  failureLocation: css.class({ display: 'flex', flex: '1 1 auto', minWidth: 0, '& > *': { minWidth: 0, maxWidth: '100%' } }),
  actions: css.class({ display: 'flex', flexWrap: 'nowrap', alignItems: 'center', gap: 0.5, flex: 'none', marginInlineStart: 'auto' }),
}

const isFailingStatus = (status: TestCaseRow['status']): boolean => status === 'failed' || status === 'timeout'

const matchesFilter = (test: TestCaseRow, filter: Filter): boolean => {
  if (filter === 'failed') return isFailingStatus(test.status)
  if (filter === 'skipped') return test.status === 'skipped'
  if (filter === 'slow') return test.durationMs !== null && test.durationMs >= slowThresholdMs
  return true
}

const formatDuration = (durationMs: number | null): string => {
  if (durationMs === null) return ''
  return durationMs < 1000 ? `${String(durationMs)}ms` : `${(durationMs / 1000).toFixed(1)}s`
}

const splitError = (message: string) => {
  const match = /^(\w*(?:Error|Exception)): ([\s\S]*)$/u.exec(message)
  if (match === null) return { errorName: null, message }
  return { errorName: match[1] ?? null, message: match[2] ?? '' }
}

const matchesFailure = (test: TestCaseRow, failure: TestRunFailure): boolean =>
  [...test.suites, test.name].join(' > ') === failure.name || (test.suites.length === 0 && test.name === failure.name)

/** What Copy copies for one failure: name, file and location, message, hint, diff with -/+ marks, excerpt. */
export const testFailureText = (failure: TestRunFailure): string => {
  const lines: Array<string> = [failure.name, failure.location === null ? failure.file : `${failure.file}: ${failure.location}`]
  if (failure.message !== '') lines.push('', failure.message)
  if (failure.hint !== undefined && failure.hint !== '') lines.push('', failure.hint)
  if (failure.diff.length > 0) {
    lines.push('', ...failure.diff.map(line => `${line.kind === 'expected' ? '-' : line.kind === 'actual' ? '+' : ' '} ${line.text}`))
  }
  if (failure.excerpt.length > 0) {
    lines.push('', ...failure.excerpt.map(line => `${line.failing ? '❯' : ' '} ${String(line.line)}| ${line.text}`))
  }
  return lines.join('\n')
}

export const testRun = <Msg>(
  h: Html.H<Msg>,
  input: {
    readonly id: string
    readonly data: TestRunData
    readonly state: { readonly ui: (key: string) => string | undefined; readonly set: (key: string, value: string) => Msg }
    readonly headline?: boolean
    readonly openLocation: (location: string) => { readonly title: string; readonly message: Msg } | null
    readonly actions?: (failure: TestRunFailure, index: number) => View.Children<Msg, never>
    readonly copy?: (text: string) => Msg
  },
) => {
  const { data } = input
  const ui = (key: string): string | undefined => input.state.ui(key)
  const set = (key: string, value: string): Msg => input.state.set(key, value)

  const allFailures: ReadonlyArray<FailureEntry> = data.failures.map((failure, index) => ({ failure, index }))
  const failuresFor = (file: string): ReadonlyArray<FailureEntry> => allFailures.filter(entry => entry.failure.file === file)
  const isFailingFile = (file: FileRow): boolean => file.status === 'failed' || allFailures.some(entry => entry.failure.file === file.file)

  const rawFilter = ui('filter')
  const filter: Filter = rawFilter === 'failed' || rawFilter === 'skipped' || rawFilter === 'slow' ? rawFilter : 'all'
  const hasFailure = data.tests.failed > 0 || (data.files !== null && data.files.failed > 0) || data.failures.length > 0
  const headline = input.headline !== false
  const openRaw = ui('open')
  const open = headline ? (openRaw === undefined ? hasFailure : openRaw === '1') : true

  const total = data.tests.total
  const noTests = total === 0 && !hasFailure
  const parts: Array<{ readonly text: string; readonly failed: boolean }> = []
  if (data.tests.failed > 0) parts.push({ text: `${String(data.tests.failed)} failed`, failed: true })
  else if (data.files !== null && data.files.failed > 0) {
    const failedFiles = data.files.failed
    parts.push({ text: `${String(failedFiles)} test file${failedFiles === 1 ? '' : 's'} failed`, failed: true })
  }
  if (!noTests) {
    parts.push({ text: `${String(data.tests.passed)} passed`, failed: false })
    if (data.tests.skipped > 0) parts.push({ text: `${String(data.tests.skipped)} skipped`, failed: false })
  }

  const glyph = noTests ? [] : hasFailure ? crossGlyph(h) : tickGlyph(h)
  const summary = noTests
    ? h.span.class(styles.partText).children('No tests ran')
    : h.span
        .class(styles.parts)
        .children(
          ...parts.map((part, index) =>
            h.span.children(index === 0 ? [] : ' · ', h.span.class(part.failed ? styles.failedText : styles.partText).children(part.text)),
          ),
        )
  const headDuration = data.duration === null ? [] : h.span.class(styles.headDuration).children(data.duration)
  const plainHeadline = data.byFile.length === 0 && data.failures.length === 0

  const headNode = !headline
    ? []
    : plainHeadline
      ? h.div.attr('id', `${input.id}-headline`).class(styles.headPlain).children(glyph, summary, headDuration)
      : h.button
          .attr('type', 'button')
          .attr('id', `${input.id}-headline`)
          .attr('data-test-run-toggle', '')
          .attr('aria-expanded', open ? 'true' : 'false')
          .attr('aria-controls', `${input.id}-body`)
          .class(styles.head)
          .on('click', () => set('open', open ? '0' : '1'))
          .children(glyph, summary, headDuration)

  const bar =
    total === 0
      ? []
      : (() => {
          const percent = (value: number): string => `${total === 0 ? 0 : (value / total) * 100}%`
          return h.div
            .attr('data-test-run-bar', '')
            .attr('aria-hidden', 'true')
            .class(styles.bar)
            .children(
              data.tests.failed > 0 ? h.span.class(classes(styles.barPart, styles.barFailed)).style({ width: percent(data.tests.failed) }) : [],
              data.tests.passed > 0 ? h.span.class(classes(styles.barPart, styles.barPassed)).style({ width: percent(data.tests.passed) }) : [],
              data.tests.skipped > 0 ? h.span.class(classes(styles.barPart, styles.barSkipped)).style({ width: percent(data.tests.skipped) }) : [],
            )
        })()

  const mutedCheckGlyph = () => h.span.class(classes(styles.glyphBox, styles.glyphMuted)).attr('aria-hidden', 'true').children(h.span.class(iconMasks.check))
  const dashGlyph = () => h.span.class(classes(styles.glyphBox, styles.glyphMuted)).attr('aria-hidden', 'true').children(h.span.class(styles.dash))
  const warningGlyph = () => h.span.class(classes(styles.glyphBox, styles.glyphWarning)).attr('aria-hidden', 'true').children(h.span.class(iconMasks.clock))
  const fileGlyph = (status: TestRunFile['status']) => (status === 'failed' ? crossGlyph(h) : status === 'passed' ? mutedCheckGlyph() : dashGlyph())
  const caseGlyph = (status: TestCaseRow['status']) => {
    if (status === 'failed') return crossGlyph(h)
    if (status === 'timeout') return warningGlyph()
    if (status === 'skipped') return dashGlyph()
    return mutedCheckGlyph()
  }

  const failureHeading = (failure: TestRunFailure) => {
    const names = failure.name.split(' > ')
    return h.div
      .class(styles.failureHeading)
      .children(
        ...names.map((part, index) =>
          h.span.children(
            index === 0 ? [] : h.span.class(styles.mutedText).children(' > '),
            h.span.class(index === names.length - 1 ? false : styles.mutedText).children(part),
          ),
        ),
      )
  }

  const renderLocation = (location: string) => {
    const opening = input.openLocation(location)
    if (opening === null) return h.span.class(styles.locationText).children(location)
    return h.button
      .attr('type', 'button')
      .attr('data-failure-open', location)
      .attr('data-tip', opening.title)
      .attr('aria-label', `${opening.title}: ${location}`)
      .class(styles.locationButton)
      .on('click', () => opening.message)
      .children(location)
  }

  const failureView = (failure: TestRunFailure, index: number) => {
    const error = splitError(failure.message)
    const frames = failure.frames ?? []
    const framesOpen = ui(`frames:${String(index)}`) === '1'
    const copy = input.copy
    const actionNodes = input.actions === undefined ? [] : input.actions(failure, index)
    const copyButton =
      copy === undefined
        ? []
        : h.button
            .attr('type', 'button')
            .attr('data-failure-copy', '')
            .class(buttonClasses.ghostSm)
            .on('click', () => copy(testFailureText(failure)))
            .children('Copy')
    return h.article
      .attr('data-failure', String(index))
      .class(styles.failure)
      .children(
        error.errorName === null ? [] : h.div.class(styles.errorName).children(error.errorName),
        error.message === '' ? [] : h.div.class(styles.message).children(error.message),
        failure.hint === undefined || failure.hint === '' ? [] : h.div.class(styles.hint).children(failure.hint),
        failure.diff.length === 0
          ? []
          : h.div.class(styles.codeBox).children(
              h.div
                .class(styles.legend)
                .children(h.span.class(styles.legendExpected).children('- Expected'), h.span.class(styles.legendActual).children('+ Received')),
              h.div.class(styles.codeScroll).children(
                ...failure.diff.map(line =>
                  h.div
                    .attr('data-diff', line.kind)
                    .class(
                      classes(
                        styles.diffLine,
                        line.kind === 'expected' ? styles.diffExpected : line.kind === 'actual' ? styles.diffActual : styles.diffContext,
                      ),
                    )
                    .children(`${line.kind === 'expected' ? '-' : line.kind === 'actual' ? '+' : ' '} ${line.text}`),
                ),
              ),
            ),
        failure.excerpt.length === 0
          ? []
          : h.div
              .attr('data-excerpt', '')
              .class(styles.codeBox)
              .children(
                h.div.class(styles.codeScroll).children(
                  ...failure.excerpt.map(line =>
                    h.div
                      .attr('data-excerpt-line', String(line.line))
                      .class(classes(styles.excerptLine, line.failing ? styles.excerptFailing : styles.mutedText))
                      .children(`${line.failing ? '❯' : ' '} ${String(line.line)}| ${line.text}`),
                  ),
                ),
              ),
        failure.location === null && actionNodes.length === 0 && copy === undefined
          ? []
          : h.div
              .attr('data-failure-row', '')
              .class(styles.failureRow)
              .children(
                failure.location === null
                  ? []
                  : h.div.attr('data-failure-location', '').class(styles.failureLocation).children(renderLocation(failure.location)),
                actionNodes.length === 0 && copy === undefined
                  ? []
                  : h.div
                      .attr('data-failure-actions', '')
                      .class(styles.actions)
                      .children(...actionNodes, copyButton),
              ),
        frames.length === 0
          ? []
          : h.button
              .attr('type', 'button')
              .attr('data-frames-toggle', '')
              .attr('aria-expanded', framesOpen ? 'true' : 'false')
              .class(styles.moreButton)
              .on('click', () => set(`frames:${String(index)}`, framesOpen ? '0' : '1'))
              .children(`${String(frames.length)} more frame${frames.length === 1 ? '' : 's'}`),
        frames.length > 0 && framesOpen ? h.div.class(styles.frames).children(...frames.map(frame => h.div.class(styles.frame).children(frame))) : [],
      )
  }

  const renderCase = (test: TestCaseRow, failureIndex: number | null) => {
    const failure = failureIndex === null ? null : (data.failures[failureIndex] ?? null)
    return h.li
      .attr('data-test-case', '')
      .attr('data-status', test.status)
      .class(styles.caseItem)
      .children(
        h.div
          .class(styles.caseRow)
          .children(
            caseGlyph(test.status),
            h.span
              .class(classes(truncate, styles.caseName, test.status === 'passed' || test.status === 'skipped' ? styles.quietText : false))
              .children(test.name),
            test.status === 'timeout' ? h.span.class(styles.timedOut).children('timed out') : h.span.class(srOnly).children(test.status),
            h.span.class(styles.time).children(formatDuration(test.durationMs)),
          ),
        failure === null || failureIndex === null ? [] : failureView(failure, failureIndex),
      )
  }

  const renderFile = (file: FileRow) => {
    const fileFailures = failuresFor(file.file)
    const allCases = file.cases ?? []
    const failing = isFailingFile(file)
    const unfoldable = allCases.length > 0 || fileFailures.length > 0
    const fileKey = `file:${file.file}`
    const fileOpenRaw = ui(fileKey)
    const fileOpen = unfoldable && (fileOpenRaw === undefined ? failing : fileOpenRaw === '1')
    const shownCases = allCases.filter(test => matchesFilter(test, filter))
    const attached: Array<number | null> = shownCases.map(() => null)
    const unattached: Array<FailureEntry> = []
    for (const entry of fileFailures) {
      const at = shownCases.findIndex((test, testIndex) => attached[testIndex] === null && matchesFailure(test, entry.failure))
      if (at === -1) unattached.push(entry)
      else attached[at] = entry.index
    }
    const groups: Array<{ readonly suite: string; readonly cases: Array<CaseEntry> }> = []
    for (const [index, test] of shownCases.entries()) {
      const suite = test.suites.join(' > ')
      const last = groups.at(-1)
      const entry: CaseEntry = { test, failureIndex: attached[index] ?? null }
      if (last !== undefined && last.suite === suite) last.cases.push(entry)
      else groups.push({ suite, cases: [entry] })
    }
    const slash = file.file.lastIndexOf('/')
    const fileName = slash === -1 ? file.file : file.file.slice(slash + 1)
    const folder = slash === -1 ? '' : file.file.slice(0, slash)
    const meta =
      file.failed > 0
        ? h.span
            .class(styles.metaFailed)
            .children(file.tests === null ? `${String(file.failed)} failed` : `${String(file.failed)}/${String(file.tests)} failed`)
        : h.span.class(styles.metaQuiet).children(`${String(file.tests ?? 0)} test${file.tests === 1 ? '' : 's'}`)
    const rowChildren = [
      fileGlyph(file.status),
      h.span.class(srOnly).children(file.status),
      h.span
        .class(styles.path)
        .children(
          h.span.class(classes(truncate, styles.fileName)).children(fileName),
          folder === '' ? [] : h.span.class(classes(truncate, styles.folder)).children(folder),
        ),
      meta,
      h.span.class(styles.time).children(formatDuration(file.durationMs)),
    ]
    const row = unfoldable
      ? h.button
          .attr('type', 'button')
          .attr('data-test-file-toggle', '')
          .attr('aria-expanded', fileOpen ? 'true' : 'false')
          .class(styles.fileRow)
          .on('click', () => set(fileKey, fileOpen ? '0' : '1'))
          .children(...rowChildren)
      : h.div.class(styles.fileRowPlain).children(...rowChildren)
    const missingCases = allCases.length > 0 && file.tests !== null && file.tests > allCases.length ? file.tests - allCases.length : 0
    const notListedCases =
      missingCases > 0 ? h.div.class(styles.moreNotListed).children(`${String(missingCases)} more test${missingCases === 1 ? '' : 's'} not listed`) : []
    const body = fileOpen
      ? h.div.class(styles.fileBody).children(
          ...unattached.map(entry => h.div.class(styles.failureBlock).children(failureHeading(entry.failure), failureView(entry.failure, entry.index))),
          ...groups.map(group =>
            h.div.class(styles.suite).children(
              group.suite === '' ? [] : h.div.class(styles.suiteHeading).children(group.suite),
              h.ul
                .attr('data-test-list', '')
                .class(styles.cases)
                .children(...group.cases.map(entry => renderCase(entry.test, entry.failureIndex))),
            ),
          ),
          notListedCases,
        )
      : []
    return h.li.attr('data-test-file', file.file).class(styles.file).children(row, body)
  }

  const byFilePaths = new Set<string>()
  for (const file of data.byFile) byFilePaths.add(file.file)
  const missingCounts = new Map<string, number>()
  for (const failure of data.failures) {
    if (!byFilePaths.has(failure.file)) missingCounts.set(failure.file, (missingCounts.get(failure.file) ?? 0) + 1)
  }
  const synthesized: ReadonlyArray<FileRow> = [...missingCounts].map(([file, count]): FileRow => ({
    file,
    status: 'failed',
    tests: null,
    failed: count,
    skipped: 0,
    durationMs: null,
  }))
  const rows: ReadonlyArray<FileRow> = [...data.byFile, ...synthesized]
  const orderedRows = [...rows.filter(isFailingFile), ...rows.filter(file => !isFailingFile(file))]
  const rowMatches = (file: FileRow): boolean => {
    if (filter === 'all') return true
    const cases = file.cases ?? []
    if (cases.some(test => matchesFilter(test, filter))) return true
    return filter === 'failed' && allFailures.some(entry => entry.failure.file === file.file)
  }
  const filteredRows = orderedRows.filter(rowMatches)
  const filesOpenAll = ui('files') === '1'
  const passingRows = filteredRows.filter(file => !isFailingFile(file))
  const failingRows = filteredRows.filter(file => isFailingFile(file))
  const collapse = filter === 'all' && !filesOpenAll && filteredRows.length > 8
  const shownRows = collapse ? [...failingRows, ...passingRows.slice(0, 4)] : filteredRows
  const hiddenPassing = collapse ? Math.max(0, passingRows.length - 4) : 0
  const knownFailedRows = orderedRows.filter(isFailingFile).length
  const unlistedCount = filter === 'all' && data.files !== null ? data.files.total - orderedRows.length : 0
  const hiddenFailed = data.files !== null && data.files.failed > knownFailedRows

  const allCases = data.byFile.flatMap(file => file.cases ?? [])
  const hasCases = data.byFile.some(file => (file.cases?.length ?? 0) > 0)
  const counts = {
    all: data.tests.total,
    failed: data.tests.failed,
    skipped: data.tests.skipped,
    slow: allCases.filter(test => test.durationMs !== null && test.durationMs >= slowThresholdMs).length,
  }
  const candidates: ReadonlyArray<CardTab & { readonly value: Filter }> = [
    { value: 'all', label: 'All', count: counts.all },
    { value: 'failed', label: 'Failed', count: counts.failed },
    { value: 'skipped', label: 'Skipped', count: counts.skipped },
    { value: 'slow', label: 'Slow', count: counts.slow },
  ]
  const tabs = candidates.filter((tab, index) => index === 0 || tab.value === filter || (tab.count ?? 0) > 0)

  const fileList: View.Children<Msg, never> = [
    shownRows.length === 0
      ? false
      : h.ul
          .attr('data-test-list', '')
          .class(styles.files)
          .children(...shownRows.map(renderFile)),
    hiddenPassing > 0
      ? h.button
          .attr('type', 'button')
          .attr('data-test-run-more', '')
          .class(styles.moreButton)
          .on('click', () => set('files', '1'))
          .children(`${String(hiddenPassing)} more file${hiddenPassing === 1 ? '' : 's'} passed`)
      : false,
    unlistedCount > 0
      ? h.div
          .class(styles.moreNotListed)
          .children(`${String(unlistedCount)} more file${unlistedCount === 1 ? '' : 's'} ${hiddenFailed ? 'not listed' : 'passed'}`)
      : false,
  ]

  const bodyNode = open
    ? h.div
        .attr('id', `${input.id}-body`)
        .class(styles.body)
        .children(
          hasCases
            ? cardTabs(h, {
                key: `${input.id}-tests`,
                label: 'Tests',
                value: filter,
                tabs,
                onSelect: value => set('filter', value),
                body: fileList,
              })
            : fileList,
        )
    : []

  return h.div.class(styles.root).children(headNode, bar, bodyNode)
}
