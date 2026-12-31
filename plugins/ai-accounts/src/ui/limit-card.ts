import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { runsWatch } from '@notrecode/runs/contracts'
import { type MessagesEvent, messagesWatch } from '@notrecode/threads/contracts'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { changeEvents } from '@notrecode/web-plugin/change-signals'
import { KernelClient } from '@notrecode/web-plugin/client'
import { classes, inlineError } from '@notrecode/web-plugin/design'
import { describeError } from '@notrecode/web-plugin/errors'
import { watchOf } from '@notrecode/web-plugin/followed-watch'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { LiveRead } from '@notrecode/web-plugin/live-read'
import { pageOperations } from '@notrecode/web-plugin/page-sources'
import { readSettings } from '@notrecode/web-plugin/setting-reads'
import { stackCard } from '@notrecode/web-plugin/stack-card'
import { QuotaWait } from '@notrecode/runtime-contracts/quota-wait'
import { Clock, Effect, Option, Schema } from 'effect'
import { AccountKind, accountsNext, accountsThread, NextPick } from '../contracts.ts'
import { defaultAgents } from '../default-agents.ts'
import { QuotaSummary } from '../quota-summary.ts'
import { accountWatch } from './account-changes.ts'

/**
 * The usage-limit card above the composer (`thread.composer.dock`), set by `ai-accounts.limitCard` (off by default; off
 * keeps today's one-line note in the queue). It shows while a message waits in the thread's queue behind a spent limit
 * or the thread's newest turn is parked on a quota reset: which account has no quota left, when it resets, that the
 * message is kept, and the other account with its room left.
 *
 * `Continue with <name>` hands the thread off to that account in one press (`threads.handoff` in `continue` mode, which
 * pins the account, ends the parked wait, runs its own turn and then lets the queue send the held message once on it).
 * `Wait until HH:MM` closes the card for that hold only (keyed by the run; a later hold shows it again) since the
 * resume is automatic. With no other account with room, or without the handoff plugin, Wait and Pick a model
 * (`page.picker.open`) are the way out. It reads once per change of the thread's runs, messages and accounts, never on
 * a timer, and never switches an account by itself.
 */

export const limitCardKey = 'ai-accounts.limitCard'
const agentsKey = 'ai-accounts.agents'
/** Both settings of the card, declared as this module loads: the page reads them with every other view's keys. */
const cardSettings = readSettings([limitCardKey, agentsKey])

/** The account the handoff `to` names: the account of the same kind, with the agent of another kind. */
export const ContinueTarget = Schema.Struct({
  account: Schema.optionalKey(Schema.String),
  agent: Schema.optionalKey(Schema.String),
})
export type ContinueTarget = typeof ContinueTarget.Type

/** Everything the card draws, already resolved from recorded readings: no quota of the other account is invented. */
export const LimitCardContent = Schema.Struct({
  runId: Schema.String,
  title: Schema.String,
  reset: Schema.String,
  keep: Schema.String,
  waitLabel: Schema.String,
  resume: Schema.NullOr(Schema.Struct({ label: Schema.String, to: ContinueTarget })),
})
export type LimitCardContent = typeof LimitCardContent.Type

export const LimitCardMessage = UiSchema.TaggedEnum({
  /** The slot's thread, read from the island's params when it mounts. */
  Started: { threadId: Schema.String },
  Loaded: { card: LimitCardContent },
  Hidden: {},
  PressedContinue: { to: ContinueTarget },
  Continued: {},
  ContinueFailed: { message: Schema.String },
  Dismissed: { runId: Schema.String },
  PressedPick: {},
})
export type LimitCardMessage = typeof LimitCardMessage.Type

/** What this plugin needs of `agent.queue.list` without depending on the agent loop's package. */
const QueueListed = Schema.Struct({
  messages: Schema.Array(Schema.Struct({ state: Schema.String })),
  paused: Schema.Boolean,
  held: Schema.NullOr(
    Schema.Struct({
      runId: Schema.String,
      reason: Schema.String,
      limit: Schema.Boolean,
      continuesAt: Schema.NullOr(Schema.Number),
      sendWaitsUntil: Schema.NullOr(Schema.Number),
    }),
  ),
})

/** What this plugin reads of the thread's newest run (`runs.list`): its state and the wait it is parked on. */
const ListedRun = Schema.Struct({
  runId: Schema.String,
  state: Schema.String,
  pendingWait: Schema.NullOr(Schema.Struct({ key: Schema.String, until: Schema.NullOr(Schema.Number) })),
})
const ListedRuns = Schema.Array(ListedRun)
type ListedRun = typeof ListedRun.Type

/** What this plugin needs of `threads.handoff`'s answer, decoded from the by-id call. */
const HandoffAnswer = Schema.Struct({ started: Schema.Boolean })

/** What this plugin reads of the held run (`runs.get`): its agent and the account the turn ran on, when known. */
const HeldRun = Schema.Struct({
  agent: Schema.optionalKey(Schema.Struct({ id: Schema.String, account: Schema.optionalKey(Schema.String) })),
})

const Agents = Schema.Record(Schema.String, AccountKind)
const decodeAgents = Schema.decodeUnknownOption(Agents)

const agentsOf = (value: Schema.Json | undefined): Readonly<Record<string, AccountKind>> => {
  const decoded = value === undefined ? Option.none() : decodeAgents(value)
  return Option.getOrElse(decoded, () => defaultAgents)
}

const leftPercent = (usedPercent: number) => Math.max(0, Math.min(100, 100 - Math.round(usedPercent)))

/** The one account with room that can take over, besides the spent one: the next turn's, else the next in routing order. */
const otherAccount = (answer: { readonly next: NextPick | null; readonly others: ReadonlyArray<NextPick> }, spent: string | undefined) =>
  [answer.next, ...answer.others].find((pick): pick is NextPick => pick !== null && pick.account !== spent)

/**
 * The card's read: the setting, the thread's queue (`agent.queue.list`) and its newest run (`runs.list`), then only
 * while a message waits behind a spent limit or a turn is parked on a quota reset the accounts (`accounts.next
 * { thread }`), the run's account (`runs.get`, `accounts.thread`) and the clock. A setting that is off, neither hold
 * and a refused read all draw nothing.
 */
export const readLimitCard = (threadId: string) =>
  Effect.gen(function* () {
    const client = yield* KernelClient
    const [on, startable] = yield* cardSettings
    if (on !== true) return LimitCardMessage.Hidden()
    const listed = yield* client.invokeById('agent.queue.list', { threadId }, { readOnly: true }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(QueueListed)))
    const newest = yield* client.invokeById('runs.list', { threadId, limit: 1 }, { readOnly: true }).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(ListedRuns)),
      Effect.orElseSucceed((): ReadonlyArray<ListedRun> => []),
    )
    const parked = newest[0]
    const parkedUntil = parked === undefined ? null : QuotaWait.until(parked)
    const queuedHold =
      listed.held !== null && (listed.held.limit || listed.held.continuesAt !== null) && listed.messages.some(message => message.state === 'queued')
        ? listed.held
        : null
    const hold =
      parked !== undefined && parkedUntil !== null
        ? { runId: parked.runId, continuesAt: parkedUntil }
        : queuedHold === null
          ? null
          : { runId: queuedHold.runId, continuesAt: queuedHold.continuesAt }
    if (hold === null) return LimitCardMessage.Hidden()
    const agents = agentsOf(startable)
    const [answer, run, routed, now] = yield* Effect.all([
      client.invoke(accountsNext, { thread: threadId }),
      client.invokeById('runs.get', { runId: hold.runId }, { readOnly: true }).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(HeldRun)),
        Effect.orElseSucceed(() => null),
      ),
      client.invoke(accountsThread, { thread: threadId }).pipe(Effect.orElseSucceed(() => ({ accounts: [] }))),
      Clock.currentTimeMillis,
    ])
    const spent = new Set(answer.spent.map(entry => entry.account))
    const runAccount = run?.agent?.account
    const routedSpent = [...new Set(routed.accounts.filter(entry => spent.has(entry.account)).map(entry => entry.account))]
    const spentEntry =
      runAccount !== undefined
        ? answer.spent.find(entry => entry.account === runAccount)
        : routedSpent.length === 1
          ? answer.spent.find(entry => entry.account === routedSpent[0])
          : undefined
    const spentAccount = runAccount ?? (routedSpent.length === 1 ? routedSpent[0] : undefined)
    const runKind = run?.agent?.id === undefined ? undefined : agents[run.agent.id]
    const spentKind =
      spentEntry?.kind ?? runKind ?? (routedSpent.length === 1 ? routed.accounts.find(entry => entry.account === routedSpent[0])?.kind : undefined)
    const other = otherAccount(answer, spentAccount)
    const resume = (() => {
      if (other === undefined || !pageOperations.serves(['threads.handoff'])) return null
      if (spentKind !== undefined && spentKind === other.kind) return { label: `Continue with ${other.name}`, to: { account: other.account } }
      const agent = Object.entries(agents).find(([, kind]) => kind === other.kind)?.[0]
      return agent === undefined ? null : { label: `Continue with ${other.name}`, to: { agent, account: other.account } }
    })()
    const reset = QuotaSummary.nextReset(hold.continuesAt, now)
    const waitLabel = hold.continuesAt !== null && hold.continuesAt - now < 86_400_000 ? `Wait until ${QuotaSummary.clockOf(hold.continuesAt)}` : 'Wait'
    const otherWords =
      other === undefined
        ? null
        : other.usedPercent === null
          ? `${other.name}: its quota is unknown.`
          : `${other.name} has ${leftPercent(other.usedPercent)}% left.`
    const keep = otherWords === null ? 'Your message is kept.' : `Your message is kept. ${otherWords}`

    return LimitCardMessage.Loaded({
      card: {
        runId: hold.runId,
        title: spentEntry === undefined ? 'This account has no quota left' : `${spentEntry.name} has no quota left`,
        reset,
        keep,
        waitLabel,
        resume,
      },
    })
  }).pipe(Effect.match({ onFailure: () => LimitCardMessage.Hidden(), onSuccess: message => message }))

/** The outline drops tool payloads and reply text. Neither changes a queue hold. The run watch reports
 * the turn parking or ending. Keep extensions and other senders, including a queued message sent elsewhere. */
export const limitCardMessageChanged = (event: MessagesEvent) =>
  event._tag === 'Delta' && (event.message.author.kind !== 'agent' || event.message.parts.length > 0)

/** The reads this card follows: the thread's runs and messages and its accounts changing, the settings, a reconnect. */
const limitCardChanges = (threadId: string) =>
  changeEvents({
    watch: [
      accountWatch(change => change !== 'working'),
      watchOf(messagesWatch, {
        input: { thread: threadId, tail: 1, view: 'outline' },
        about: limitCardMessageChanged,
      }),
      watchOf(runsWatch, { input: { threadId, fromNow: true }, about: entry => entry.event._tag === 'Lifecycle' }),
    ],
    settings: key => key === limitCardKey || key === agentsKey,
    reloads: true,
  })

const liveLimitCard = (threadId: string) =>
  LiveRead.follow({
    changes: limitCardChanges(threadId),
    read: readLimitCard(threadId),
    failed: () => LimitCardMessage.Hidden(),
  })

export class StartLimitCard extends Command.Service<StartLimitCard>()('ai-accounts-limit-card/Start', {
  args: {},
  success: LimitCardMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* IslandParams

      return () => Effect.succeed(LimitCardMessage.Started({ threadId: params.threadId ?? '' }))
    }),
  )
}

export class ContinueWith extends Command.Service<ContinueWith>()('ai-accounts-limit-card/Continue', {
  args: { threadId: Schema.String, to: ContinueTarget },
  success: LimitCardMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ threadId, to }) =>
        client.invokeById('threads.handoff', { threadId, to, mode: 'continue' }).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(HandoffAnswer)),
          Effect.as(LimitCardMessage.Continued()),
          Effect.catch(error =>
            Effect.succeed(LimitCardMessage.ContinueFailed({ message: `Could not continue on the other account: ${describeError(error)}` })),
          ),
        )
    }),
  )
}

const styles = {
  card: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.75,
    paddingBlock: 1.25,
    paddingInline: 1.5,
    color: 'fg',
    fontSize: 'sm',
    overflowWrap: 'anywhere',
  }),
  head: css.class({ display: 'flex', alignItems: 'center', gap: 0.75 }),
  mark: css.class({ width: '16px', height: '16px', flex: 'none', color: 'warning' }),
  title: css.class({ margin: 0, minWidth: 0, fontSize: 'sm', fontWeight: 'semibold' }),
  line: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
  actions: css.class({ display: 'flex', flexDirection: 'column', gap: 0.75, paddingTop: 0.25 }),
  button: css.class({
    width: '100%',
    minHeight: '32px',
    phone: { minHeight: 'tap' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '2px' },
  }),
}

const Model = Schema.Struct({
  threadId: Schema.String,
  card: Schema.NullOr(LimitCardContent),
  dismissed: Schema.NullOr(Schema.String),
  busy: Schema.Boolean,
  error: Schema.String,
  asked: Schema.Number,
})

const Def = Html.component({ name: 'LimitCard', model: Model, message: LimitCardMessage, events: IslandEvents })

export const LimitCardNoDeps = Def.make({
  init: $ => $.set({ threadId: '', card: null, dismissed: null, busy: false, error: '', asked: 0 }).run(StartLimitCard.make()),
  update: {
    Started: ($, { threadId }) => $.evolve({ threadId }),
    Loaded: ($, { card }) => $.evolve({ card: $.model.dismissed === card.runId ? null : card }),
    Hidden: $ => $.evolve({ card: null }),
    PressedContinue: ($, { to }) =>
      $.model.threadId === '' || $.model.busy || $.model.card === null
        ? $
        : $.evolve({ busy: true, error: '' }).run(ContinueWith.make({ threadId: $.model.threadId, to })),
    Continued: $ =>
      $.evolve({
        busy: false,
        error: '',
        dismissed: $.model.card?.runId ?? $.model.dismissed,
        card: null,
        asked: $.model.asked + 1,
      }),
    ContinueFailed: ($, { message }) => $.evolve({ busy: false, error: message }),
    Dismissed: ($, { runId }) => $.evolve({ card: null, dismissed: runId }),
    PressedPick: $ => $.emit(IslandEvents.RunCommand({ command: 'picker.open', input: {} })),
  },
  subscriptions: ({ model }) =>
    model.threadId === '' ? [] : [Subscription.make('limit-card', [model.threadId, model.asked] as const, ([threadId]) => liveLimitCard(threadId))],
  view: (h, model) => {
    const card = model.card
    if (card === null || model.dismissed === card.runId) return h.div.attr('hidden', '')
    const button = (input: {
      readonly action: 'continue' | 'wait' | 'pick'
      readonly label: string
      readonly primary: boolean
      readonly onPress: typeof LimitCardMessage.Type
    }) =>
      h.button
        .attr('type', 'button')
        .attr('data-limit-action', input.action)
        .attr('disabled', model.busy ? '' : undefined)
        .class(classes(input.primary ? buttonClasses.primary : buttonClasses.secondary, styles.button))
        .on('click', input.onPress)
        .children(input.label)
    const wait = button({
      action: 'wait',
      label: card.waitLabel,
      primary: card.resume === null,
      onPress: LimitCardMessage.Dismissed({ runId: card.runId }),
    })
    const pick = button({
      action: 'pick',
      label: 'Pick a model',
      primary: false,
      onPress: LimitCardMessage.PressedPick(),
    })
    const proceed =
      card.resume === null
        ? null
        : button({
            action: 'continue',
            label: card.resume.label,
            primary: true,
            onPress: LimitCardMessage.PressedContinue({ to: card.resume.to }),
          })
    return h.div
      .class(classes(stackCard, styles.card))
      .attr('data-limit-card', card.runId)
      .attr('role', 'status')
      .attr('aria-busy', model.busy ? 'true' : undefined)
      .children(
        h.div
          .class(styles.head)
          .children(
            h.span.class(classes(iconMasks.triangleAlert, styles.mark)).attr('aria-hidden', 'true'),
            h.p.class(styles.title).attr('data-limit-title', '').children(card.title),
          ),
        h.p.class(styles.line).attr('data-limit-reset', '').children(card.reset),
        h.p.class(styles.line).attr('data-limit-keep', '').children(card.keep),
        model.error !== '' && h.p.class(inlineError).attr('role', 'alert').attr('data-limit-error', '').children(model.error),
        h.div.class(styles.actions).children(proceed ?? wait, proceed === null ? pick : wait),
      )
  },
})

export const LimitCard = LimitCardNoDeps.pipe(Component.provide([StartLimitCard.layer, ContinueWith.layer], { local: true }))

export default { component: LimitCard, events: IslandEvents } satisfies IslandModule
