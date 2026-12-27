import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { IslandEvents, IslandParams, type IslandModule } from '@notrecode/web-plugin'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { KernelClient } from '@notrecode/web-plugin/client'
import { changeEvents } from '@notrecode/web-plugin/change-signals'
import { CommandLines } from '@notrecode/web-plugin/command-line'
import { explainError } from '@notrecode/web-plugin/errors'
import { islandParams } from '@notrecode/web-plugin/island-params'
import { LiveRead } from '@notrecode/web-plugin/live-read'
import { statusDot } from '@notrecode/web-plugin/status-dot'
import { TextKit } from '@notrecode/runtime-contracts/text'
import { vcsPullRequestOverview } from '@notrecode/workspace/repository-pull-request-contracts'
import { Clock, Effect, Schema } from 'effect'
import { prStewardCheck, prStewardList, prStewardStatus, prStewardWatch, StewardConfig, StewardPhase, StewardStatus } from '../contracts.ts'

/**
 * The PR steward section under a pull request in its detail panel (`pull-request.sections`). It reads what
 * `prSteward.status` knows of the pull request: phase, summary, when it was last checked and its recent actions.
 * `Check now` runs `prSteward.check`; `Watch` resumes a stopped steward with its recorded config (its thread included).
 *
 * The slot passes a repository root and a pull request number as strings. The steward is keyed `owner/name#number`, so
 * the section reads the repository's slug through `vcs.pullRequest.overview` (the read the pull request detail already
 * makes possible) and matches the steward on repository and number, never on the number alone. Starting a watch needs a
 * thread, which the slot does not carry: an unwatched pull request shows the command to start one from a thread instead
 * of guessing one.
 *
 * The section follows plugin reloads and pr-steward setting changes (`changeEvents`, paced by `LiveRead.follow`), never
 * a timer. A failed read says what happened and the one next step; the last known status stays with its age.
 */

const Params = Schema.Struct({ root: Schema.NonEmptyString, number: Schema.NonEmptyString })

/** How old a cached repository slug answer may be, so the section does not list the forge again for every open. */
const slugMaxAge = 60_000

const numberOf = (text: string): number | null => {
  const trimmed = text.trim()
  if (!/^\d+$/u.test(trimmed)) return null
  const value = Number(trimmed)
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

export const PullRequestSectionMessage = UiSchema.TaggedEnum({
  /** The slot's parameters were readable: the repository root and the pull request number. */
  Opened: { root: Schema.String, number: Schema.Int },
  /** The slot named no valid repository root or pull request number: the section draws nothing. */
  Hidden: {},
  Loaded: { root: Schema.String, number: Schema.Int, slug: Schema.String, status: StewardStatus, readAt: Schema.Number, now: Schema.Number },
  NotWatched: { root: Schema.String, number: Schema.Int, slug: Schema.String, readAt: Schema.Number, now: Schema.Number },
  /** A read or an action failed: what happened and the one next step, in the page's words. */
  Failed: { message: Schema.String },
  ClickedRetry: {},
  ClickedCheck: { id: Schema.NonEmptyString },
  ClickedWatch: { config: StewardConfig },
  Checked: { status: StewardStatus, now: Schema.Number },
  Watched: { status: StewardStatus, now: Schema.Number },
  ActionFailed: { message: Schema.String },
})

/** Reads the panel's `root` and `number` slot params once; an absent or invalid pair hides the section. */
export class ReadOpening extends Command.Service<ReadOpening>()('pr-steward-section/ReadOpening', {
  args: {},
  success: PullRequestSectionMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* IslandParams
      const opening = yield* islandParams(Params).pipe(
        Effect.provideService(IslandParams, params),
        Effect.map(({ root, number }) => {
          const parsed = numberOf(number)
          const trimmed = root.trim()
          return parsed === null || trimmed === '' ? PullRequestSectionMessage.Hidden() : PullRequestSectionMessage.Opened({ root: trimmed, number: parsed })
        }),
        Effect.catchTag('notrecode/web/IslandParamsInvalid', () => Effect.succeed(PullRequestSectionMessage.Hidden())),
      )

      return () => Effect.succeed(opening)
    }),
  )
}

/** `prSteward.check`: reads the PR now and answers the fresh steward status. */
export class CheckNow extends Command.Service<CheckNow>()('pr-steward-section/CheckNow', {
  args: { id: Schema.NonEmptyString },
  success: PullRequestSectionMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ id }: { readonly id: string }) =>
        client.invoke(prStewardCheck, { id }).pipe(
          Effect.flatMap(status => Effect.map(Clock.currentTimeMillis, now => PullRequestSectionMessage.Checked({ status, now }))),
          Effect.catch(error => Effect.succeed(PullRequestSectionMessage.ActionFailed({ message: explainError(error).text }))),
        )
    }),
  )
}

/** `prSteward.watch`: resumes a stopped steward with its recorded config, thread included. */
export class WatchNow extends Command.Service<WatchNow>()('pr-steward-section/WatchNow', {
  args: { config: StewardConfig },
  success: PullRequestSectionMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ config }: { readonly config: StewardConfig }) =>
        client.invoke(prStewardWatch, { ...config }).pipe(
          Effect.flatMap(status => Effect.map(Clock.currentTimeMillis, now => PullRequestSectionMessage.Watched({ status, now }))),
          Effect.catch(error => Effect.succeed(PullRequestSectionMessage.ActionFailed({ message: explainError(error).text }))),
        )
    }),
  )
}

/** The steward of <slug>#<number>, matched on repository and number: another repository's steward is never this one. */
const matches = (status: StewardStatus, slug: string, number: number) =>
  status.config.number === number && status.config.repo.toLowerCase() === slug.toLowerCase()

/**
 * Reads the section: the repository's slug, every steward, then the matching steward's status. A steward no longer
 * found by id is unwatched; any other failure is left as the operation's error so `LiveRead` paces it and the view says
 * what happened with its one next step.
 */
export const readSection = Effect.fn('pr steward section read')(function* (root: string, number: number) {
  const client = yield* KernelClient
  const listed = yield* client.invoke(vcsPullRequestOverview, { root, state: 'open', maxAge: slugMaxAge })
  const slug = listed.slug
  const stewards = yield* client.invoke(prStewardList, {})
  const found = stewards.find(status => matches(status, slug, number))
  if (found === undefined) {
    const at = yield* Clock.currentTimeMillis

    return PullRequestSectionMessage.NotWatched({ root, number, slug, readAt: at, now: at })
  }
  const status = yield* client.invoke(prStewardStatus, { id: found.id }).pipe(Effect.catchTag('StewardNotFound', () => Effect.succeed(null)))
  const at = yield* Clock.currentTimeMillis

  return status === null
    ? PullRequestSectionMessage.NotWatched({ root, number, slug, readAt: at, now: at })
    : PullRequestSectionMessage.Loaded({ root, number, slug, status, readAt: at, now: at })
})

/** The live read: once at mount, then after a plugin reload, a reconnect or a pr-steward setting change. */
export const liveSection = (root: string, number: number) =>
  LiveRead.follow({
    changes: changeEvents({ reloads: true, settings: key => key.startsWith('plugins.builtin.pr-steward') }),
    read: readSection(root, number),
    failed: error => PullRequestSectionMessage.Failed({ message: explainError(error).text }),
  })

const phaseWord = {
  watching: 'Watching',
  stopped: 'Stopped',
  merged: 'Merged',
  closed: 'Closed',
} satisfies Record<typeof StewardPhase.Type, string>

const phaseDot = (phase: typeof StewardPhase.Type): string => {
  if (phase === 'watching') return statusDot.accent
  if (phase === 'merged') return statusDot.success

  return statusDot.neutral
}

const styles = {
  section: css.class({ display: 'flex', flexDirection: 'column', gap: 0.75, minWidth: 0 }),
  head: css.class({ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap', margin: 0, minWidth: 0 }),
  title: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', fontWeight: 'medium' }),
  phase: css.class({ display: 'inline-flex', alignItems: 'center', gap: 0.5, color: 'fg-muted', fontSize: 'xs' }),
  summary: css.class({ margin: 0, color: 'fg', fontSize: 'sm', overflowWrap: 'anywhere', minWidth: 0 }),
  meta: css.class({ margin: 0, color: 'fg-muted', fontSize: 'xs', overflowWrap: 'anywhere' }),
  note: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', overflowWrap: 'anywhere' }),
  error: css.class({ margin: 0, color: 'danger-ink', fontSize: 'sm', overflowWrap: 'anywhere' }),
  block: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, minWidth: 0 }),
  actions: css.class({ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', minWidth: 0 }),
  command: css.class({ display: 'flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap', minWidth: 0 }),
  code: css.class({ fontFamily: 'mono', fontSize: 'xs', color: 'fg-muted', overflowWrap: 'anywhere', minWidth: 0 }),
  copy: css.class({
    display: 'inline-flex',
    flex: 'none',
    phone: { '& button': { minWidth: '44px', minHeight: '44px' } },
    touch: { '& button': { minWidth: '44px', minHeight: '44px' } },
  }),
  actionList: css.class({ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 0.25, minWidth: 0 }),
  action: css.class({ display: 'flex', alignItems: 'baseline', gap: 0.75, minWidth: 0 }),
  actionAge: css.class({ flex: 'none', color: 'fg-subtle', fontSize: 'xs', fontVariantNumeric: 'tabular-nums' }),
  actionDetail: css.class({ flex: '1 1 0', minWidth: 0, color: 'fg-muted', fontSize: 'xs', overflowWrap: 'anywhere' }),
}

const Model = Schema.Struct({
  root: Schema.String,
  number: Schema.Int,
  opened: Schema.Boolean,
  slug: Schema.String,
  status: Schema.NullOr(StewardStatus),
  readAt: Schema.NullOr(Schema.Number),
  now: Schema.Number,
  problem: Schema.String,
  busy: Schema.Literals(['', 'check', 'watch']),
  retry: Schema.Int,
})
type Model = typeof Model.Type

const stateOf = (model: Model): 'watched' | 'failed' | 'loading' | 'not-watched' => {
  if (model.status !== null) return 'watched'
  if (model.problem !== '') return 'failed'
  if (model.readAt === null) return 'loading'

  return 'not-watched'
}

const Def = Html.component({ name: 'PullRequestSection', model: Model, message: PullRequestSectionMessage, events: IslandEvents })

const watchCommand = (slug: string, number: number) => `notre pr-steward watch ${slug} ${number} --thread <thread>`

export const PullRequestSectionNoDeps = Def.make({
  init: $ =>
    $.set({ root: '', number: 0, opened: false, slug: '', status: null, readAt: null, now: 0, problem: '', busy: '', retry: 0 }).run(ReadOpening.make()),
  update: {
    Opened: ($, { root, number }) => $.evolve({ opened: true, root, number, slug: '', status: null, readAt: null, now: 0, problem: '', busy: '', retry: 0 }),
    Hidden: $ => $.evolve({ opened: true, root: '', number: 0, slug: '', status: null, readAt: null, problem: '', busy: '' }),
    Loaded: ($, { root, number, slug, status, readAt, now }) =>
      root !== $.model.root || number !== $.model.number ? $ : $.evolve({ slug, status, readAt, now, problem: '', opened: true }),
    NotWatched: ($, { root, number, slug, readAt, now }) =>
      root !== $.model.root || number !== $.model.number ? $ : $.evolve({ slug, status: null, readAt, now, problem: '', opened: true }),
    Failed: ($, { message }) => $.evolve({ problem: message }),
    ClickedRetry: $ => $.evolve({ retry: $.model.retry + 1, problem: '' }),
    ClickedCheck: $ => {
      const status = $.model.status
      return status === null ? $ : $.evolve({ busy: 'check', problem: '' }).run(CheckNow.make({ id: status.id }))
    },
    ClickedWatch: $ => {
      const status = $.model.status
      return status === null ? $ : $.evolve({ busy: 'watch', problem: '' }).run(WatchNow.make({ config: status.config }))
    },
    Checked: ($, { status, now }) => $.evolve({ busy: '', status, readAt: now, now, problem: '' }),
    Watched: ($, { status, now }) => $.evolve({ busy: '', status, readAt: now, now, problem: '' }),
    ActionFailed: ($, { message }) => $.evolve({ busy: '', problem: message }),
  },
  subscriptions: ({ model }) =>
    model.root === '' || model.number <= 0
      ? []
      : [Subscription.make('steward', [model.root, model.number, model.retry] as const, ([root, number]) => liveSection(root, number))],
  view: (h, model) => {
    if (!model.opened || model.root === '' || model.number <= 0) return h.span.attr('hidden', '').attr('data-pr-steward-section', 'hidden')
    const status = model.status
    const state = stateOf(model)
    const busy = model.busy !== ''
    const phase = status?.phase
    const head = h.div.class(styles.head).children(
      h.h3.class(styles.title).children('PR steward'),
      phase !== undefined
        ? h.span
            .attr('data-pr-steward-phase', phase)
            .class(styles.phase)
            .children(h.span.attr('aria-hidden', 'true').class(phaseDot(phase)), phaseWord[phase])
        : state === 'not-watched'
          ? h.span
              .attr('data-pr-steward-phase', 'none')
              .class(styles.phase)
              .children(h.span.attr('aria-hidden', 'true').class(statusDot.neutral), 'Not watched')
          : false,
    )
    const problem =
      model.problem === ''
        ? []
        : [
            h.div.class(styles.block).children(
              h.p.attr('role', 'alert').attr('data-pr-steward-error', '').class(styles.error).children(model.problem),
              h.div.class(styles.actions).children(
                h.button
                  .attr('type', 'button')
                  .attr('disabled', busy ? '' : undefined)
                  .class(buttonClasses.secondarySm)
                  .on('click', PullRequestSectionMessage.ClickedRetry())
                  .children('Retry'),
              ),
            ),
          ]
    const empty = (() => {
      if (status !== null) return []
      if (state === 'loading') return [h.p.attr('role', 'status').attr('data-pr-steward-loading', '').class(styles.note).children('Checking the PR steward…')]
      if (state !== 'not-watched') return []
      const command = watchCommand(model.slug, model.number)

      return [
        h.p.class(styles.note).children('No steward watches this pull request. Start one from the thread that should fix its checks:'),
        h.div
          .class(styles.command)
          .children(
            h.code.attr('data-pr-steward-watch-command', '').class(styles.code).children(command),
            h.span.class(styles.copy).children(CommandLines.copyButton(h, command)),
          ),
      ]
    })()
    const known =
      status === null
        ? []
        : [
            h.p.attr('data-pr-steward-summary', '').class(styles.summary).children(status.summary),
            h.p
              .attr('data-pr-steward-checked', '')
              .class(styles.meta)
              .children(
                status.lastCheckedAt === null ? 'Never checked' : `Checked ${TextKit.age({ now: model.now, at: status.lastCheckedAt, style: 'detail' })}`,
              ),
            ...(status.actions.length === 0
              ? []
              : [
                  h.ul.class(styles.actionList).children(
                    ...status.actions.slice(0, 3).map((action, index) =>
                      h.li
                        .key(`${action.at}:${index}`)
                        .attr('data-pr-steward-action-item', '')
                        .attr('data-pr-steward-action-kind', action.kind)
                        .class(styles.action)
                        .children(
                          h.span
                            .attr('data-tip', TextKit.timestamp({ at: action.at }))
                            .class(styles.actionAge)
                            .children(TextKit.age({ now: model.now, at: action.at, style: 'row' })),
                          h.span.class(styles.actionDetail).children(action.detail),
                        ),
                    ),
                  ),
                ]),
            ...(status.phase === 'watching'
              ? [
                  h.div.class(styles.actions).children(
                    h.button
                      .attr('type', 'button')
                      .attr('data-pr-steward-action', 'check')
                      .attr('disabled', busy ? '' : undefined)
                      .class(buttonClasses.secondarySm)
                      .on('click', PullRequestSectionMessage.ClickedCheck({ id: status.id }))
                      .children(busy && model.busy === 'check' ? 'Checking…' : 'Check now'),
                  ),
                ]
              : status.phase === 'stopped'
                ? [
                    h.div.class(styles.actions).children(
                      h.button
                        .attr('type', 'button')
                        .attr('data-pr-steward-action', 'watch')
                        .attr('disabled', busy ? '' : undefined)
                        .class(buttonClasses.primarySm)
                        .on('click', PullRequestSectionMessage.ClickedWatch({ config: status.config }))
                        .children(busy && model.busy === 'watch' ? 'Starting…' : 'Watch'),
                    ),
                  ]
                : []),
          ]
    return h.section
      .attr('data-pr-steward-section', state)
      .attr('aria-label', 'PR steward')
      .class(styles.section)
      .children(head, ...problem, ...empty, ...known)
  },
})

/** The section on Effect UI: its reads and its actions go through the page's connection, with this instance's params. */
export const PullRequestSection = PullRequestSectionNoDeps.pipe(Component.provide([ReadOpening.layer, CheckNow.layer, WatchNow.layer], { local: true }))

export default { component: PullRequestSection, events: IslandEvents } satisfies IslandModule
