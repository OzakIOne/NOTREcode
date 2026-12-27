import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule, IslandParams, PluginUrl } from '@notrecode/web-plugin'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { KernelClient } from '@notrecode/web-plugin/client'
import { classes, inlineError, phoneTargets } from '@notrecode/web-plugin/design'
import { describeError } from '@notrecode/web-plugin/errors'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { markdownNodes } from '@notrecode/web-plugin/markdown'
import { prose } from '@notrecode/web-plugin/markdown-blocks'
import { pageOperations } from '@notrecode/web-plugin/page-sources'
import { panelClasses, PanelParts } from '@notrecode/web-plugin/panel'
import { Refusal } from '@notrecode/web-plugin/refusal'
import { slotItems } from '@notrecode/web-plugin/slot-items'
import { statusDot } from '@notrecode/web-plugin/status-dot'
import { TextKit } from '@notrecode/runtime-contracts/text'
import { Clock, Effect, Option, Schema } from 'effect'
import {
  type PullRequestCheck,
  type PullRequestCheckState,
  type PullRequestFile,
  type PullRequestRow,
  PullRequestCheck as PullRequestCheckSchema,
  PullRequestFile as PullRequestFileSchema,
  PullRequestRow as PullRequestRowSchema,
  vcsPullRequestGet,
} from '../repository-pull-request-contracts.ts'
import { PullRequestUi } from './pull-request-shared.ts'

/**
 * One pull request of a repository (`repository-pull-request`, panel kind, params `root` and `number`): its number,
 * title, head and base branches, author, description, checks with their durations, changed files with added and deleted
 * lines, the link to its forge page, "Open in viewer" when the forge refs operation is served, and the sections other
 * plugins contribute to `pull-request.sections`. `vcs.pullRequest.get` answers every field; a read that refuses shows
 * the operation's message and next step with a copy button, and the last known pull request stays with its age while a
 * read runs or fails. Two panels keep their own pull request.
 */

export const RepositoryPullRequestMessage = UiSchema.TaggedEnum({
  Opened: { root: Schema.String, number: Schema.String },
  Loaded: {
    root: Schema.String,
    number: Schema.Int,
    row: PullRequestRowSchema,
    body: Schema.String,
    files: Schema.Array(PullRequestFileSchema),
    filesCapped: Schema.Boolean,
    checks: Schema.Array(PullRequestCheckSchema),
    now: Schema.Number,
  },
  Refused: { root: Schema.String, number: Schema.Int, message: Schema.String, hint: Schema.String, now: Schema.Number },
  Failed: { root: Schema.String, number: Schema.Int, message: Schema.String, now: Schema.Number },
  ClickedRefresh: {},
  ClickedOpenInViewer: {},
  ClickedBack: {},
  /** What an item of `pull-request.sections` asked the page for (open a panel, run a command). */
  SlotAsked: { event: IslandEvents },
})

type RepositoryPullRequestMessage = typeof RepositoryPullRequestMessage.Type

/** The panel's params: the repository root and the pull request number, as strings the shell carries. */
export const urlParams = PluginUrl.declare({ root: Schema.String, number: Schema.String })

/** Reads the panel's `root` and `number` params once, when it opens. */
export class ReadPullRequestOpening extends Command.Service<ReadPullRequestOpening>()('repository-pull-request/ReadOpening', {
  args: {},
  success: RepositoryPullRequestMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* IslandParams

      return () =>
        Effect.succeed(
          RepositoryPullRequestMessage.Opened({
            root: params['root'] ?? '',
            number: params['number'] ?? '',
          }),
        )
    }),
  )
}

/** One pull request in full, by its repository root and number. */
export class LoadPullRequestDetail extends Command.Service<LoadPullRequestDetail>()('repository-pull-request/LoadDetail', {
  args: { root: Schema.String, number: Schema.Int },
  success: RepositoryPullRequestMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ root, number }: { readonly root: string; readonly number: number }) =>
        Effect.gen(function* () {
          const answer = yield* Effect.result(client.invoke(vcsPullRequestGet, { root, number }))
          const now = yield* Clock.currentTimeMillis

          if (answer._tag === 'Success')
            return RepositoryPullRequestMessage.Loaded({
              root,
              number,
              row: answer.success.row,
              body: answer.success.body,
              files: [...answer.success.files],
              filesCapped: answer.success.filesCapped,
              checks: [...answer.success.checks],
              now,
            })
          return Option.match(PullRequestUi.refusalOf(answer.failure), {
            onSome: refusal => RepositoryPullRequestMessage.Refused({ root, number, message: refusal.message, hint: refusal.hint, now }),
            onNone: () => RepositoryPullRequestMessage.Failed({ root, number, message: describeError(answer.failure), now }),
          })
        })
    }),
  )
}

const styles = {
  panel: css.class({ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }),
  detail: css.class({ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }),
  heading: css.class({ display: 'flex', alignItems: 'baseline', gap: 0.75, flexWrap: 'wrap', minWidth: 0 }),
  number: css.class({ fontFamily: 'mono', fontSize: 'sm', color: 'fg-muted' }),
  title: css.class({ margin: 0, fontSize: 'lg', fontWeight: 'semibold', color: 'fg', overflowWrap: 'anywhere', minWidth: 0 }),
  draft: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    flex: 'none',
    height: '18px',
    paddingInline: 0.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'xs',
    color: 'fg-muted',
    fontSize: '3xs',
    fontFamily: 'mono',
  }),
  meta: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', overflowWrap: 'anywhere' }),
  branch: css.class({ fontFamily: 'mono', fontSize: 'xs', color: 'fg' }),
  body: css.class({ color: 'fg', fontSize: 'md', overflowWrap: 'anywhere', minWidth: 0 }),
  actions: css.class({ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', minWidth: 0 }),
  link: css.class({ color: 'accent', fontSize: 'sm', textUnderlineOffset: '2px' }),
  readAge: css.class({ margin: 0, color: 'fg-subtle', fontSize: 'xs' }),
  section: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, minWidth: 0 }),
  sectionHead: css.class({
    display: 'flex',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 1,
    flexWrap: 'wrap',
    margin: 0,
    minWidth: 0,
  }),
  sectionTitle: css.class({ color: 'fg-muted', fontSize: 'sm', fontWeight: 'medium' }),
  sectionNote: css.class({ color: 'fg-muted', fontSize: 'xs', overflowWrap: 'anywhere' }),
  unknown: css.class({ color: 'fg-subtle' }),
  list: css.class({ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', minWidth: 0 }),
  item: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    paddingBlock: 0.75,
    minWidth: 0,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
    phone: { minHeight: '44px' },
  }),
  itemGrow: css.class({ flex: '1 1 0', minWidth: 0, overflowWrap: 'anywhere' }),
  mono: css.class({ fontFamily: 'mono', fontSize: 'xs' }),
  counts: css.class({ flex: 'none', fontFamily: 'mono', fontSize: 'xs', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }),
  added: css.class({ color: 'success-ink' }),
  removed: css.class({ color: 'danger-ink' }),
  checkName: css.class({ color: 'fg', fontSize: 'sm', overflowWrap: 'anywhere' }),
  checkLink: css.class({ color: 'fg', fontSize: 'sm', textDecorationLine: 'underline', textUnderlineOffset: '2px', overflowWrap: 'anywhere' }),
  checkState: css.class({ color: 'fg-muted', fontSize: 'xs' }),
  checkDuration: css.class({ color: 'fg-muted', fontSize: 'xs', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }),
  notice: css.class({ margin: 0, paddingBlock: 1 }),
  slot: css.class({ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }),
}

const checkTone = (state: PullRequestCheckState) => {
  if (state === 'passing') return statusDot.success
  if (state === 'failing') return statusDot.danger
  if (state === 'pending') return statusDot.warning
  return statusDot.unknown
}

const checkWord = (state: PullRequestCheckState): string => ({ passing: 'passing', failing: 'failing', pending: 'running', unknown: 'unknown' })[state]

const checkDuration = (check: PullRequestCheck): string =>
  check.startedAt !== null && check.completedAt !== null ? TextKit.duration({ millis: check.completedAt - check.startedAt }) : 'duration unknown'

const statusLetter = (status: string): string => {
  const lower = status.toLowerCase()
  if (lower === 'modified' || lower === 'changed') return 'M'
  if (lower === 'added' || lower === 'new') return 'A'
  if (lower === 'removed' || lower === 'deleted') return 'D'
  if (lower === 'renamed') return 'R'
  if (lower === 'copied') return 'C'
  return status === '' ? '?' : status.slice(0, 1).toUpperCase()
}

const linesOf = (file: PullRequestFile): { readonly additions: number; readonly deletions: number } | null =>
  file.additions !== null && file.deletions !== null ? { additions: file.additions, deletions: file.deletions } : null

const totalsOf = (row: PullRequestRow, files: ReadonlyArray<PullRequestFile>): { readonly additions: number; readonly deletions: number } | null => {
  const known = files.map(linesOf)
  if (known.every(lines => lines !== null))
    return {
      additions: known.reduce((sum, lines) => sum + (lines?.additions ?? 0), 0),
      deletions: known.reduce((sum, lines) => sum + (lines?.deletions ?? 0), 0),
    }
  return row.additions !== null && row.deletions !== null ? { additions: row.additions, deletions: row.deletions } : null
}

const countCell = <M>(h: Html.H<M>, marker: string | undefined, lines: { readonly additions: number; readonly deletions: number } | null) => {
  const cell =
    lines === null
      ? h.span.class(classes(styles.counts, styles.unknown)).children('lines unknown')
      : h.span
          .class(styles.counts)
          .children(h.span.class(styles.added).children(`+${lines.additions}`), ' ', h.span.class(styles.removed).children(`−${lines.deletions}`))
  return marker === undefined ? cell : cell.attr(marker, '')
}

const RepositoryPullRequestModel = Schema.Struct({
  root: Schema.String,
  number: Schema.Int,
  opened: Schema.Boolean,
  loading: Schema.Boolean,
  row: Schema.NullOr(PullRequestRowSchema),
  body: Schema.String,
  files: Schema.Array(PullRequestFileSchema),
  filesCapped: Schema.Boolean,
  checks: Schema.Array(PullRequestCheckSchema),
  loadedAt: Schema.NullOr(Schema.Int),
  now: Schema.Number,
  problem: Schema.NullOr(PullRequestUi.Problem),
})

type RepositoryPullRequestModel = typeof RepositoryPullRequestModel.Type

const RepositoryPullRequestDef = Html.component({
  name: 'RepositoryPullRequest',
  model: RepositoryPullRequestModel,
  message: RepositoryPullRequestMessage,
  events: IslandEvents,
})

export const RepositoryPullRequestNoDeps = RepositoryPullRequestDef.make({
  init: $ =>
    $.set({
      root: '',
      number: 0,
      opened: false,
      loading: false,
      row: null,
      body: '',
      files: [],
      filesCapped: false,
      checks: [],
      loadedAt: null,
      now: 0,
      problem: null,
    }).run(ReadPullRequestOpening.make()),
  update: {
    Opened: ($, { root, number }) => {
      const parsed = /^\d+$/u.test(number) ? Number(number) : 0
      const valid = root.trim() !== '' && parsed > 0
      const next = $.evolve({
        root: root.trim(),
        number: parsed,
        opened: true,
        loading: valid,
        row: null,
        body: '',
        files: [],
        filesCapped: false,
        checks: [],
        loadedAt: null,
        problem: null,
      })
      return valid ? next.run(LoadPullRequestDetail.make({ root: root.trim(), number: parsed })) : next.evolve({ loading: false })
    },
    Loaded: ($, { root, number, row, body, files, filesCapped, checks, now }) =>
      root !== $.model.root || number !== $.model.number
        ? $.evolve({})
        : $.evolve({
            loading: false,
            row,
            body,
            files: [...files],
            filesCapped,
            checks: [...checks],
            loadedAt: now,
            now,
            problem: null,
          }),
    Refused: ($, { root, number, message, hint, now }) =>
      root !== $.model.root || number !== $.model.number ? $.evolve({}) : $.evolve({ loading: false, now, problem: { message, hint } }),
    Failed: ($, { root, number, message, now }) =>
      root !== $.model.root || number !== $.model.number ? $.evolve({}) : $.evolve({ loading: false, now, problem: { message, hint: '' } }),
    ClickedRefresh: $ => {
      if ($.model.root === '' || $.model.number <= 0) return $.evolve({})
      return $.evolve({ loading: true, problem: null }).run(LoadPullRequestDetail.make({ root: $.model.root, number: $.model.number }))
    },
    ClickedOpenInViewer: $ => {
      const row = $.model.row
      if (row === null) return $.evolve({})
      return $.evolve({}).emit(
        IslandEvents.RunCommand({
          command: 'codeviewer.open',
          input: { source: { _tag: 'PullRequest', root: $.model.root, number: row.number } },
        }),
      )
    },
    ClickedBack: $ => $.emit(IslandEvents.RunCommand({ command: 'history.back', input: {} })),
    SlotAsked: ($, { event }) => $.emit(event),
  },
  view: (h, model) => {
    const row = model.row
    const valid = model.root !== '' && model.number > 0
    const canOpenViewer = pageOperations.serves(['vcs.pullRequest.refs'])
    const totals = row === null ? null : totalsOf(row, model.files)
    const problem = model.problem
    return h.section
      .attr('id', 'repository-pull-request-panel')
      .attr('data-panel-page', '')
      .attr('data-pull-request-root', model.root)
      .attr('data-pull-request-number', model.number > 0 ? String(model.number) : '')
      .attr('aria-busy', String(model.loading))
      .class(classes(panelClasses.pageLane, phoneTargets))
      .children(
        PanelParts.header(h, {
          leading: [
            Button(h, { props: { type: 'button' }, onPress: RepositoryPullRequestMessage.ClickedBack() })
              .attr('data-pull-request-back', '')
              .attr('aria-label', 'Back')
              .class(buttonClasses.iconHeader)
              .children(h.span.class(iconMasks.arrowLeft).attr('aria-hidden', 'true')),
          ],
          leadingPhoneOnly: true,
          title: 'Pull request',
          subtitle: 'One pull request of a repository: its branches, description, checks and changed files.',
        }),
        (model.loading || !model.opened) && row === null
          ? h.p.attr('role', 'status').attr('data-pull-request-loading', '').class(panelClasses.note).children('Reading the pull request…')
          : [],
        model.opened && !valid
          ? h.p
              .attr('data-pull-request-no-params', '')
              .class(panelClasses.note)
              .children(
                'Open a pull request from a repository’s pull request list: this panel shows one pull request, named by its repository root and number.',
              )
          : [],
        problem === null
          ? []
          : problem.hint === ''
            ? h.p.attr('role', 'alert').attr('data-pull-request-error', '').class(inlineError).children(problem.message)
            : h.div.class(styles.notice).children(Refusal.view(h, problem)),
        valid
          ? h.div
              .attr('data-pull-request-detail', '')
              .class(classes(styles.panel, styles.detail))
              .children(
                row === null
                  ? []
                  : [
                      h.div
                        .class(styles.heading)
                        .children(
                          h.span.attr('data-pull-request-detail-number', '').class(styles.number).children(`#${row.number}`),
                          row.draft && h.span.class(styles.draft).children('Draft'),
                        ),
                      h.h2.attr('data-pull-request-detail-title', '').class(styles.title).children(row.title),
                      h.p
                        .attr('data-pull-request-detail-branches', '')
                        .class(styles.meta)
                        .children(h.span.class(styles.branch).children(row.head), ' into ', h.span.class(styles.branch).children(row.base)),
                      h.p
                        .attr('data-pull-request-detail-author', '')
                        .class(styles.meta)
                        .children(row.author === null ? 'author unknown' : `by ${row.author}`),
                      h.div
                        .attr('data-pull-request-detail-body', '')
                        .class(classes(prose, styles.body))
                        .children(model.body.trim() === '' ? h.p.children('No description') : markdownNodes(h, model.body)),
                    ],
                h.div.class(styles.actions).children(
                  row === null
                    ? []
                    : h.a
                        .attr('data-pull-request-link', '')
                        .attr('href', row.url)
                        .attr('target', '_blank')
                        .attr('rel', 'noopener noreferrer')
                        .class(styles.link)
                        .children(PullRequestUi.forgeLinkLabel(row.url)),
                  row !== null &&
                    canOpenViewer &&
                    Button(h, { props: { type: 'button' }, onPress: RepositoryPullRequestMessage.ClickedOpenInViewer() })
                      .attr('data-pull-request-open-viewer', '')
                      .class(buttonClasses.secondarySm)
                      .children('Open in viewer'),
                  Button(h, { props: { type: 'button', disabled: model.loading }, onPress: RepositoryPullRequestMessage.ClickedRefresh() })
                    .attr('data-pr-refresh', '')
                    .class(buttonClasses.secondarySm)
                    .children('Refresh'),
                ),
                model.loadedAt === null
                  ? []
                  : h.p
                      .attr('data-pull-request-read-age', '')
                      .class(styles.readAge)
                      .children(`Read ${TextKit.age({ now: model.now, at: model.loadedAt, style: 'detail' })}`),
                row === null
                  ? []
                  : [
                      h.div.class(styles.section).children(
                        h.p
                          .class(styles.sectionHead)
                          .children(
                            h.span.class(styles.sectionTitle).children('Checks'),
                            h.span
                              .attr('data-pull-request-checks', '')
                              .attr('data-state', row.checks)
                              .class(styles.sectionNote)
                              .children(PullRequestUi.checksText(row)),
                          ),
                        model.checks.length === 0
                          ? []
                          : h.ul.class(styles.list).children(
                              ...model.checks.map((check, index) =>
                                h.li
                                  .key(`${check.name}:${index}`)
                                  .attr('data-pull-request-check', check.name)
                                  .class(styles.item)
                                  .children(
                                    h.span.attr('aria-hidden', 'true').class(checkTone(check.state)),
                                    h.span.class(styles.itemGrow).children(
                                      check.url === null
                                        ? h.span.class(styles.checkName).children(check.name === '' ? '(unnamed check)' : check.name)
                                        : h.a
                                            .attr('href', check.url)
                                            .attr('target', '_blank')
                                            .attr('rel', 'noopener noreferrer')
                                            .class(styles.checkLink)
                                            .children(check.name === '' ? '(unnamed check)' : check.name),
                                      ' ',
                                      h.span.class(styles.checkState).children(checkWord(check.state)),
                                    ),
                                    h.span.class(styles.checkDuration).children(checkDuration(check)),
                                  ),
                              ),
                            ),
                      ),
                      h.div.class(styles.section).children(
                        h.p
                          .class(styles.sectionHead)
                          .children(
                            h.span
                              .class(styles.sectionTitle)
                              .children(
                                model.files.length === 0
                                  ? model.filesCapped
                                    ? 'Changed files'
                                    : 'No files changed'
                                  : `${model.files.length} file${model.files.length === 1 ? '' : 's'}`,
                              ),
                            countCell(h, 'data-pull-request-detail-lines', totals),
                          ),
                        model.filesCapped
                          ? h.p.attr('data-pull-request-files-capped', '').class(styles.sectionNote).children('The first 100 files; more exist.')
                          : [],
                        model.files.length === 0
                          ? []
                          : h.ul.class(styles.list).children(
                              ...model.files.map((file, index) => {
                                const lines = linesOf(file)
                                return h.li
                                  .key(`${file.path}:${index}`)
                                  .attr('data-pull-request-file', file.path)
                                  .class(styles.item)
                                  .children(
                                    h.span.attr('aria-hidden', 'true').class(classes(styles.mono, styles.unknown)).children(statusLetter(file.status)),
                                    h.span.class(classes(styles.itemGrow, styles.mono)).children(file.path),
                                    countCell(h, undefined, lines),
                                  )
                              }),
                            ),
                      ),
                    ],
                row === null
                  ? []
                  : h.div.class(styles.slot).children(
                      ...slotItems(h, {
                        slot: 'pull-request.sections',
                        params: { root: model.root, number: String(row.number) },
                        key: `pull-request-sections:${model.root}:${row.number}`,
                        onEmit: event => RepositoryPullRequestMessage.SlotAsked({ event }),
                      }),
                    ),
              )
          : [],
      )
  },
})

export const RepositoryPullRequestEvents = IslandEvents

export const RepositoryPullRequest = RepositoryPullRequestNoDeps.pipe(
  Component.provide([ReadPullRequestOpening.layer, LoadPullRequestDetail.layer], { local: true }),
)

export default {
  component: RepositoryPullRequest,
  events: RepositoryPullRequestEvents,
  urlParams,
} satisfies IslandModule
