import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { copyText } from '@notrecode/web-plugin/clipboard'
import { KernelClient } from '@notrecode/web-plugin/client'
import { classes, inlineError } from '@notrecode/web-plugin/design'
import { describeError } from '@notrecode/web-plugin/errors'
import { Effect, Layer, Schema } from 'effect'
import { askPerson } from '@notrecode/web-plugin/ask-person'
import { PageDialog } from '@notrecode/web-plugin/dialog'
import { foldLine } from '@notrecode/web-plugin/fold-line'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { fileLocation, pagePathOpeners } from '@notrecode/web-plugin/path-openers'
import { crossGlyph, tickGlyph } from '@notrecode/web-plugin/status-glyph'
import { testRun, type TestRunFailure } from '@notrecode/web-plugin/test-run'
import { type CheckResult, CheckRun, type TestFailure, checksGet, checksRun } from '../contracts.ts'

/**
 * The check results card under a `checks.run` tool row (`timeline.card:checks.run`), reimplementing the Vitest results
 * card of `@dshfiles/test-runs` (MIT, React): the summary, one row per check with its status, exit code, test tally and
 * duration, and the check that did not pass open first — its report drawn by the shared `testRun` drawing (its filters,
 * its per-file rows with their tests, each failure's diff, excerpt, frames and location), its trimmed output tail
 * folded under an Output summary.
 *
 * It replaces `ui/results-card.js`, a v1 module the deprecation host evaluated from the plugin's `ui/` folder. The slot
 * passes the tool call (`threadId` + `callId` through `IslandParams`), the receipt comes from `checks.get` — one read at
 * mount, and again only when a person asks for it — and every write is a person's press:
 *
 * - **Run again** asks first. The checks are the project's own commands, so a press that runs them states what it will
 *   run and waits for a second press; nothing runs on the first.
 * - **Ask to fix** posts the failure (its message, diff and excerpt) to the thread with `messages.send` and starts a turn
 *   with `agent.run`, once: it reads Asking…, then Sent, disabled, and a refused post shows its message.
 * - **Copy** puts a failure's text on the page's clipboard, and a page without a clipboard says so rather than claiming
 *   it copied.
 *
 * A failed check names the one command a person can run to have it again — `notre checks run --checks <id>`, on the run's
 * own thread — because a page that folded the output away must not be the end of the road.
 */

const styles = {
  card: css.class({
    marginBlock: 0.5,
    paddingBlock: 1,
    paddingInline: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    color: 'fg',
    maxWidth: '100%',
    overflow: 'hidden',
  }),
  // One line: the summary takes the rest, and Run again keeps the right end at every width.
  bar: css.class({ display: 'flex', flexWrap: 'nowrap', alignItems: 'center', gap: 1, paddingInline: 0.5 }),
  summary: css.class({ flex: '1 1 0', minWidth: 0, fontSize: 'sm', fontWeight: 'medium', overflowWrap: 'anywhere' }),
  // On a phone the button is a 44 px square with the refresh icon alone; on the desktop it keeps its words.
  rerun: css.class({
    flex: 'none',
    phone: { width: '44px', minWidth: '44px', height: '44px', minHeight: '44px', paddingInline: 0, justifyContent: 'center' },
  }),
  rerunIcon: css.class({
    display: 'none',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    phone: { display: 'inline-flex' },
  }),
  rerunLabel: css.class({ phone: { display: 'none' } }),
  /** A status mark's box: a 16 px flex box, so the glyph centres on the text line instead of hanging on its baseline. */
  mark: css.class({ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '16px', flex: 'none' }),
  quiet: css.class({ color: 'fg-muted' }),
  list: css.class({ margin: 0, padding: 0, listStyle: 'none' }),
  check: css.class({ '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' } }),
  // The row a person presses to fold a check: 44 px on a phone (DESIGN.md, Phone 2), the whole row wide.
  row: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    width: '100%',
    minHeight: '32px',
    paddingInline: 0.5,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'fg',
    fontFamily: 'sans',
    fontSize: 'sm',
    textAlign: 'left',
    cursor: 'pointer',
    phone: { minHeight: '44px' },
    _hover: { backgroundColor: 'bg-hover' },
  }),
  label: css.class({ flex: '1 1 0px', minWidth: 0, overflowWrap: 'anywhere' }),
  duration: css.class({ flex: '0 0 auto', fontFamily: 'mono', fontSize: '2xs', color: 'fg-muted', fontVariantNumeric: 'tabular-nums' }),
  // The total line's time keeps its dot and the word before it (a no-break space): when the line wraps, "(exit 1) · 4.2s"
  // moves to the next line as one piece, so the time never stands alone on a phone.
  durationTime: css.class({ whiteSpace: 'nowrap' }),
  body: css.class({ display: 'flex', flexDirection: 'column', gap: 1, paddingBlock: 0.5, paddingInline: 0.5 }),
  /** The report's own output tail, folded: the summary is the target a person presses to read it. */
  outputFold: css.class({ minWidth: 0 }),
  pre: css.class({
    marginBlock: 0.5,
    marginInline: 0,
    paddingBlock: 1,
    paddingInline: 1,
    maxHeight: '240px',
    overflow: 'auto',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
    fontFamily: 'mono',
    fontSize: '2xs',
    backgroundColor: 'bg-code',
    borderRadius: 'sm',
  }),
  /** A folded output keeps its own line breaks: a re-wrapped report is unreadable. */
  fixed: css.class({ whiteSpace: 'pre' }),
  recovery: css.class({ margin: 0, fontSize: '2xs', color: 'fg-muted', overflowWrap: 'anywhere' }),
  recoveryCommand: css.class({ fontFamily: 'mono', color: 'fg' }),
}

/** The mark of the two check statuses the shared drawing has no glyph for; the other two are a cross and a tick. */
const glyph = { 'timed-out': '⏱', error: '!' } as const

/** How long something took, in the words the CLI prints: `999ms` below a second, `1.2s` above it. */
const seconds = (ms: number): string => (ms < 1000 ? `${String(ms)}ms` : `${(ms / 1000).toFixed(1)}s`)

/** The command a person can run to have one check again, on the run's own thread when it named one. */
const recoveryCommand = (input: { readonly threadId: string; readonly checkId: string }): string =>
  `notre checks run --checks ${input.checkId}${input.threadId === '' ? '' : ` --thread ${input.threadId}`}`

/** The check a person has to read first: the first one that did not pass, or none when every check passed. */
const firstFailing = (receipt: CheckRun): string | null => receipt.results.find(result => result.status !== 'passed')?.checkId ?? null

const failureIn = (receipt: CheckRun | null, checkId: string, index: number): { readonly result: CheckResult; readonly failure: TestFailure } | null => {
  const result = receipt?.results.find(candidate => candidate.checkId === checkId)
  const failure = result?.tests?.failures[index]
  return result === undefined || failure === undefined ? null : { result, failure }
}

/** What the agent reads: the failing test, its message, the diff and the excerpt, then how to prove the fix. */
const fixText = (receipt: CheckRun, result: CheckResult, failure: TestFailure): string => {
  const lines = [
    `Fix the failing test \`${failure.name}\` in \`${failure.file}\`${failure.location === null ? '' : ` (${failure.location})`}.`,
    failure.message,
  ]
  if (failure.diff.length > 0)
    lines.push('', '```diff', ...failure.diff.map(line => `${line.kind === 'expected' ? '-' : line.kind === 'actual' ? '+' : ' '} ${line.text}`), '```')
  if (failure.excerpt.length > 0) lines.push('', '```', ...failure.excerpt.map(line => `${line.failing ? '❯' : ' '} ${String(line.line)}| ${line.text}`), '```')
  lines.push('', `Then run checks_run { "checks": ["${result.checkId}"] } and confirm it passes. Receipt ${receipt.id}.`)
  return lines.join('\n')
}

/** The card's words and commands, the decisions that need no I/O: what a duration reads like, the one recovery command a
 * failed check names, and the text Ask to fix posts. */
export class ChecksCardCopy {
  static readonly seconds = seconds
  static readonly recoveryCommand = recoveryCommand
  static readonly fixText = fixText
}

export const ChecksCardMessage = UiSchema.TaggedEnum({
  /** What `checks.get` (or a rerun) answered. */
  Loaded: { receipt: CheckRun },
  /** A read or a run this page may not make, or a receipt of a shape this card does not know. */
  Failed: { message: Schema.String },
  Toggled: { checkId: Schema.String },
  /** Run again pressed: the confirm, not the run. */
  RerunAsked: {},
  RerunCancelled: {},
  RerunConfirmed: {},
  FixAsked: { checkId: Schema.String, index: Schema.Number },
  Fixed: { key: Schema.String },
  FixFailed: { key: Schema.String, message: Schema.String },
  /** A test filter, a folded file or the folded frames, keyed by the check that owns them: the shared drawing's state. */
  SetUi: { key: Schema.String, value: Schema.String },
  /** Copy pressed on a failure: the text to put on the page's clipboard. */
  CopyRequested: { text: Schema.String },
  /** The clipboard answered: `false` when this page has none the card can write to. */
  Copied: { ok: Schema.Boolean },
  /** A failure's location pressed: the page runs the opener a plugin declares for its file (`PathOpener`), at its line. */
  OpenedLocation: { command: Schema.String, input: Schema.Record(Schema.String, Schema.Json) },
})

/** One receipt for the tool call this card was mounted under: `checks.get` by the slot's `threadId` and `callId`. */
export class LoadCard extends Command.Service<LoadCard>()('checks-card/Load', { args: {}, success: ChecksCardMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const params = yield* IslandParams

      const threadId = params['threadId'] ?? ''
      const callId = params['callId'] ?? ''
      return () =>
        client.invoke(checksGet, { ...(threadId === '' ? {} : { threadId }), ...(callId === '' ? {} : { callId }) }).pipe(
          Effect.match({
            onSuccess: receipt => ChecksCardMessage.Loaded({ receipt }),
            onFailure: error => ChecksCardMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** The project's own checks, run again: a person's second press on the confirm, so nothing runs on a stray click. */
/** Run again runs the project's own commands, so a person is asked first, in the page dialog. */
export class AskRerun extends Command.Service<AskRerun>()('checks-card/AskRerun', { args: {}, success: ChecksCardMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const dialogs = yield* PageDialog

      return () =>
        askPerson<typeof ChecksCardMessage.Type>(dialogs, {
          plugin: 'project-checks',
          title: 'Run the checks again?',
          body: 'Run again runs this project’s own commands, the ones it declares as its checks.',
          confirmLabel: 'Run the checks',
          tone: 'primary',
          yes: ChecksCardMessage.RerunConfirmed(),
          no: ChecksCardMessage.RerunCancelled(),
          busy: message => ChecksCardMessage.Failed({ message }),
        })
    }),
  )
}

export class RerunChecks extends Command.Service<RerunChecks>()('checks-card/Rerun', { args: {}, success: ChecksCardMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const params = yield* IslandParams

      const threadId = params['threadId'] ?? ''
      return () =>
        client.invoke(checksRun, threadId === '' ? {} : { threadId }).pipe(
          Effect.match({
            onSuccess: receipt => ChecksCardMessage.Loaded({ receipt }),
            onFailure: error => ChecksCardMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** Posts the failure to the thread and starts a turn: `{ key }` once sent, `{ key, message }` when it was not. */
export class AskToFix extends Command.Service<AskToFix>()('checks-card/AskToFix', {
  args: { key: Schema.String, text: Schema.String },
  success: ChecksCardMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const params = yield* IslandParams

      const threadId = params['threadId'] ?? ''
      return ({ key, text }: { readonly key: string; readonly text: string }) =>
        Effect.andThen(
          client.invokeById('messages.send', { thread: threadId, parts: [{ _tag: 'Text', text }] }),
          client.invokeById('agent.run', { threadId }),
        ).pipe(
          Effect.match({
            onSuccess: () => ChecksCardMessage.Fixed({ key }),
            onFailure: error => ChecksCardMessage.FixFailed({ key, message: describeError(error) }),
          }),
        )
    }),
  )
}

/** A failure's text onto the page's clipboard, through the same path the rest of the app copies with. */
export class CopyText extends Command.Service<CopyText>()('checks-card/Copy', { args: { text: Schema.String }, success: ChecksCardMessage }) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ text }: { readonly text: string }) => Effect.map(copyText(text), ok => ChecksCardMessage.Copied({ ok }))),
  )
}

const ChecksCardModel = Schema.Struct({
  receipt: Schema.NullOr(CheckRun),
  /** The check whose body is unfolded; one at a time, so two long outputs never fight for the column. */
  open: Schema.NullOr(Schema.String),
  busy: Schema.Boolean,
  /** No read has answered yet: the card says `Checks…` rather than claiming a run it has not seen. */
  loading: Schema.Boolean,
  /** Run again has been pressed once: the confirm is open and nothing has run. */
  confirming: Schema.Boolean,
  error: Schema.String,
  asking: Schema.NullOr(Schema.String),
  asked: Schema.Array(Schema.String),
  /**
   * The shared test drawing's own state, one key per filter, folded file and folded frames, prefixed with the check that
   * owns them (`test/file:src/a.test.ts`), so two checks on one receipt never share a filter or an open file.
   */
  ui: Schema.Record(Schema.String, Schema.String),
})

const initial = {
  receipt: null,
  open: null,
  busy: false,
  loading: true,
  confirming: false,
  error: '',
  asking: null,
  asked: [],
  ui: {},
} as const

/**
 * What the header says: the summary and how long the run took, or that there is no receipt to show. An exit code keeps
 * its word (a no-break space), so a phone never breaks "(exit 1)" across two lines.
 */
const summaryText = (model: typeof ChecksCardModel.Type): string => {
  if (model.receipt === null) return model.loading ? 'Checks…' : 'Checks unavailable'
  return model.receipt.summary.replace(/\(exit (-?\d+)\)/gu, '(exit\u00a0$1)')
}

const ChecksCardDef = Html.component({ name: 'ChecksCard', model: ChecksCardModel, message: ChecksCardMessage, events: IslandEvents })

/** One check: the row a person unfolds, and — unfolded — its report, its folded output and its recovery command. */
const checkView = ChecksCardDef.fragment((h, model: typeof ChecksCardModel.Type, receipt: CheckRun, result: CheckResult) => {
  const open = model.open === result.checkId
  const report = result.tests
  const tests = report === null ? '' : ` · ${String(report.tests.passed)}/${String(report.tests.total)}`
  const exitCode = result.exitCode === null || result.exitCode === 0 ? '' : ` (exit ${String(result.exitCode)})`
  // The row names its exit code only when the summary line does not already name that one.
  const exit = receipt.summary.includes(exitCode) ? '' : exitCode
  const threadId = receipt.threadId ?? ''
  const output = result.output.trim()
  // The shared drawing reads and writes its state through this card, one namespace per check.
  const state = {
    ui: (key: string) => model.ui[`${result.checkId}/${key}`],
    set: (key: string, value: string) => ChecksCardMessage.SetUi({ key: `${result.checkId}/${key}`, value }),
  }
  // dshfiles' `LocationLink`: where a test failed is a press that opens the file at that line, when a plugin opens it.
  const openLocation = (location: string) => {
    const parts = fileLocation(location)
    const opening = parts === null ? undefined : pagePathOpeners.opening({ path: parts.path, line: parts.line, threadId })
    if (opening === undefined) return null
    return {
      title: opening.title,
      message: ChecksCardMessage.OpenedLocation({ command: opening.command.replace(/^page\./u, ''), input: opening.input }),
    }
  }
  // The one press a failure offers besides Copy: ask the thread to fix it, once per failure of this receipt.
  const actions = (_failure: TestRunFailure, index: number) => {
    const key = `${receipt.id}:${result.checkId}:${String(index)}`
    const asking = model.asking === key
    const asked = model.asked.includes(key)
    return [
      Button(h, { props: { type: 'button', disabled: asking || asked }, onPress: ChecksCardMessage.FixAsked({ checkId: result.checkId, index }) })
        .attr('data-failure-action', 'ask')
        .class(buttonClasses.secondarySm)
        .children(asking ? 'Asking…' : asked ? 'Sent' : 'Ask to fix'),
    ]
  }
  const outputNode = output === '' ? [] : h.pre.attr('data-checks-output', result.checkId).class(styles.pre, styles.fixed).children(output)
  return h.li
    .attr('data-check', result.checkId)
    .attr('data-status', result.status)
    .class(styles.check)
    .children(
      Button(h, { props: { type: 'button' }, onPress: ChecksCardMessage.Toggled({ checkId: result.checkId }) })
        .attr('data-check-toggle', '')
        .attr('data-check-head', '')
        .attr('aria-expanded', open ? 'true' : 'false')
        .class(styles.row)
        .children(
          h.span
            .attr('aria-label', result.status)
            .attr('role', 'img')
            .class(styles.mark)
            .children(
              result.status === 'failed'
                ? crossGlyph(h)
                : result.status === 'passed'
                  ? tickGlyph(h)
                  : h.span.class(styles.quiet).children(glyph[result.status]),
            ),
          h.span.class(styles.label).children(`${result.label}${exit}${tests}`),
          h.span.class(styles.duration).children(` ${seconds(result.durationMs)}`),
        ),
      open
        ? h.div.class(styles.body).children(
            report === null
              ? []
              : testRun(h, {
                  id: `checks-${receipt.id}-${result.checkId}`,
                  data: { files: report.files, tests: report.tests, failures: report.failures, byFile: report.byFile, duration: null },
                  state,
                  headline: false,
                  openLocation,
                  actions,
                  copy: text => ChecksCardMessage.CopyRequested({ text }),
                }),
            // A check can fail with no failing test (a crash outside one, a coverage limit): its output is then the only
            // explanation, so only a pass or a report that names a failure folds it away.
            report !== null && output !== '' && (result.status === 'passed' || report.failures.length > 0)
              ? h.details.class(styles.outputFold).children(foldLine(h, 'Output'), outputNode)
              : outputNode,
            result.status === 'passed'
              ? []
              : h.p
                  .attr('data-checks-recovery', result.checkId)
                  .class(styles.recovery)
                  .children(
                    'Run it again from a terminal: ',
                    h.code.class(styles.recoveryCommand).children(recoveryCommand({ threadId, checkId: result.checkId })),
                  ),
          )
        : [],
    )
})

export const ChecksCardNoDeps = ChecksCardDef.make({
  init: $ => $.set(initial).run(LoadCard.make()),
  update: {
    OpenedLocation: ($, { command, input }) => $.evolve({}).emit(IslandEvents.RunCommand({ command, input })),
    // The check that did not pass is the one a person came to read: it opens itself, and every other row stays folded.
    Loaded: ($, { receipt }) =>
      $.evolve({
        receipt,
        open: firstFailing(receipt),
        busy: false,
        loading: false,
        confirming: false,
        error: '',
        // A new receipt's failures are new questions: a press still in flight was about the receipt it replaced.
        asking: $.model.receipt?.id === receipt.id ? $.model.asking : null,
        // Its tests are new rows too: a filter or a folded file was about the receipt that replaced them.
        ui: $.model.receipt?.id === receipt.id ? $.model.ui : {},
      }),
    Failed: ($, { message }) => $.evolve({ busy: false, loading: false, confirming: false, error: message }),
    Toggled: ($, { checkId }) => $.evolve({ open: $.model.open === checkId ? null : checkId }),
    // A question, not a queue: the press states what a run means in the page dialog, and only a yes runs it.
    RerunAsked: $ => $.evolve({ confirming: true }).run(AskRerun.make()),
    RerunCancelled: $ => $.evolve({ confirming: false }),
    RerunConfirmed: $ => $.evolve({ confirming: false, busy: true, error: '' }).run(RerunChecks.make()),
    FixAsked: ($, { checkId, index }) => {
      const key = `${$.model.receipt?.id ?? ''}:${checkId}:${String(index)}`
      // A press already in flight, or one that already posted, sends nothing: the button says which it is.
      if ($.model.asking !== null || $.model.asked.includes(key)) return $.evolve({})
      const receipt = $.model.receipt
      const found = receipt === null ? null : failureIn(receipt, checkId, index)
      if (receipt === null || found === null) return $.evolve({ error: 'That failure is not in the loaded receipt; run the checks again.' })
      return $.evolve({ asking: key, error: '' }).run(AskToFix.make({ key, text: fixText(receipt, found.result, found.failure) }))
    },
    // A settlement belongs to the receipt its key names: a late answer about a replaced receipt leaves this card alone.
    Fixed: ($, { key }) =>
      $.evolve({
        asked: [...$.model.asked, key],
        asking: key === $.model.asking ? null : $.model.asking,
        error: key === $.model.asking ? '' : $.model.error,
      }),
    FixFailed: ($, { key, message }) => (key === $.model.asking ? $.evolve({ asking: null, error: message }) : $.evolve({})),
    // The shared drawing's own state: one key per filter, folded file and folded frames, already namespaced by its check.
    SetUi: ($, { key, value }) => $.evolve({ ui: { ...$.model.ui, [key]: value } }),
    CopyRequested: ($, { text }) => $.evolve({ error: '' }).run(CopyText.make({ text })),
    Copied: ($, { ok }) => $.evolve({ error: ok ? '' : 'The clipboard is not available on this page.' }),
  },
  view: (h, model) => {
    const receipt = model.receipt
    return h.section
      .attr('data-project-checks', 'card')
      .attr('aria-label', 'Check results')
      .attr('aria-busy', String(model.busy))
      .class(styles.card)
      .children(
        h.div.class(styles.bar).children(
          // Only what failed is red: the mark is the colour, and the summary line stays in the normal ink.
          receipt === null
            ? []
            : h.span
                .attr('aria-label', receipt.status)
                .attr('role', 'img')
                .class(styles.mark)
                .children(receipt.status === 'passed' ? tickGlyph(h) : crossGlyph(h)),
          h.strong
            .attr('data-checks-summary', '')
            .class(styles.summary)
            .children(
              summaryText(model),
              receipt === null
                ? []
                : [
                    '\u00a0',
                    h.span
                      .attr('data-checks-duration', '')
                      .class(classes(styles.duration, styles.durationTime))
                      .children(`· ${seconds(receipt.durationMs)}`),
                  ],
            ),
          Button(h, { props: { type: 'button', disabled: model.busy }, onPress: ChecksCardMessage.RerunAsked() })
            .attr('data-checks-action', 'rerun')
            .attr('aria-label', model.busy ? 'Running…' : 'Run again')
            .class(classes(buttonClasses.secondarySm, styles.rerun))
            .children(
              h.span.attr('data-checks-rerun-icon', '').attr('aria-hidden', 'true').class(styles.rerunIcon).children(h.span.class(iconMasks.refresh)),
              h.span
                .attr('data-checks-rerun-label', '')
                .class(styles.rerunLabel)
                .children(model.busy ? 'Running…' : 'Run again'),
            ),
        ),
        model.error === '' ? [] : h.p.attr('data-checks-error', '').attr('role', 'alert').class(inlineError).children(model.error),
        receipt === null ? [] : h.ul.class(styles.list).children(...receipt.results.map(result => checkView(h, model, receipt, result))),
      )
  },
})

/** What the card tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const ChecksCardEvents = IslandEvents

/** The card on Effect UI: its one read and its two writes run through the page's own connection. */
// Per instance: each card reads its own tool call's params (a shared layer would read the first card's for all).
export const ChecksCard = ChecksCardNoDeps.pipe(
  Component.provide([LoadCard.layer, RerunChecks.layer, AskToFix.layer, CopyText.layer, AskRerun.layer.pipe(Layer.provide(PageDialog.layer))], {
    local: true,
  }),
)

export default { component: ChecksCard, events: ChecksCardEvents } satisfies IslandModule
