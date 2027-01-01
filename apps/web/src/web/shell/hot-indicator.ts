import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { copyText } from '@notrecode/web-plugin/clipboard'
import { classes, srOnly, truncate } from '@notrecode/web-plugin/design'
import { hoverCard } from '@notrecode/web-plugin/hover-card'
import { HoverIntent, hoverIntent, LeftAt } from '@notrecode/web-plugin/hover-intent'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { statusChip } from '@notrecode/web-plugin/status-chip'
import { toasts } from '@notrecode/web-plugin/toast'
import { HotUpdate, type HotChange } from '@notrecode/runtime-contracts/serve-restart'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'
import { Effect, Schema, Stream } from 'effect'

/**
 * `notre serve --hot`'s one status-bar item (`statusbar.items`, declared as data with the shell's other core items): this
 * server live-updates the page, and here is where that stands. It borrows VS Code's status bar item (one glyph and one
 * word at the bar's start, the detail in a card above it) and the Next.js dev indicator's state list (a build that failed
 * keeps saying so until the next one lands), and says every state with a shape and a word, never with colour alone
 * (DESIGN.md "a state is a glyph and a label"): a cut link and `Disconnected`, a warning triangle and `Update failed`, a
 * refresh and `Updating`, a check and the change (`Web UI · 84 ms`), a quiet bolt and `Live`.
 *
 * The bar keeps its line: the item is the bar's last one, so a state that grows or shrinks moves nothing beside it, and
 * one max width cuts a long part name (`integration-queue…`) while the state and the duration stay whole. The bar says a
 * plugin's own name, without the scope every plugin shares and without `plugin-` (`integration-queue`, not
 * `@notrecode/plugin-integration-queue`), and cuts it itself rather than letting CSS do it, so the gap before the
 * duration is the same for a long name as for a short one; the card keeps the full name. A rebuild says so only once it has lasted 300 ms (Vercel's rule: a save that lands inside one build never
 * flashes a word), and a landed change keeps its check for four seconds. A failure is announced, and so is the change
 * that lands after it; a rebuild in between says nothing, because it can end in the same failure again, and a success is
 * a glance, not news. Pressing it — or Enter, or resting on it — opens the shared card above the bar with when the last
 * change happened, what it was and what the server did with it; a failed build also shows the error with the file and
 * line it names, relative to the checkout and said once, its Copy, and the one fact that matters then: the previous
 * version is still running. Pressing it again, Escape, or Tab out of the item and its card puts the card away.
 */

type HotBarState = 'disconnected' | 'failed' | 'updating' | 'fresh' | 'idle'

/** What the polite live region says next: the words, the state they were said for, and whether a failure stands. */
export interface HotVoice {
  readonly key: string
  readonly text: string
  readonly standing: boolean
}

/** The bar's item as data: its state, the keys its waits and its voice hang on, and where a failure's file and line are. */
export class HotBar {
  /** The keys this item's waits and its announcements are held by: one change, one rebuild, one state. */
  static readonly keys = {
    /** The rebuild running now, whose 300 ms hold this item waits on; `''` while nothing builds. */
    running: (hot: HotUpdate): string => (hot.phase === 'updating' ? String(hot.last?.at ?? 0) : ''),
    /** The last change: a newer save is a different key, so its four seconds start again. */
    change: (hot: HotUpdate): string => (hot.last === null ? '' : `${String(hot.last.at)}:${hot.last.result}`),
  }

  /**
   * Where the bar's item stands, from what the page knows: the connection, the server's phase, the rebuild whose 300 ms
   * hold is over (`held`) and the change whose four seconds are over (`settled`). States by priority: a connection the
   * page does not have outranks a failed build, which outranks the rebuild running now. A rebuild that has not held yet
   * keeps the state it replaced, so a build that lands at once never flashes `Updating`, and the failure it may be
   * fixing keeps saying so until the rebuild has lasted its 300 ms.
   */
  static state(input: { readonly hot: HotUpdate; readonly connection: string; readonly held: string; readonly settled: string }): HotBarState {
    if (input.connection !== 'connected') return 'disconnected'
    if (input.hot.phase === 'failed') return 'failed'
    const landed = input.hot.last !== null && input.hot.last.result !== 'failed' && HotBar.keys.change(input.hot) !== input.settled
    if (input.hot.phase === 'updating' && input.held !== HotBar.keys.running(input.hot)) {
      return input.hot.last?.result === 'failed' ? 'failed' : landed ? 'fresh' : 'idle'
    }
    if (input.hot.phase === 'updating') return 'updating'
    return landed ? 'fresh' : 'idle'
  }

  /**
   * What the polite live region says, and whether a failure still stands. A failure says so with its reason; the change
   * that lands after it is the recovery. The rebuild between the two says nothing — it can end in the failure it is
   * fixing, so announcing a recovery as it starts would claim one that may never come — and a change that lands while
   * no failure stands is a glance, not news.
   */
  static voice(hot: HotUpdate, standing: boolean): HotVoice {
    if (hot.phase === 'failed')
      return { key: `failed:${hot.problem ?? ''}`, text: `Update failed. ${hot.problem ?? 'The reason is in the server log.'}`, standing: true }
    if (hot.phase === 'updating') return { key: standing ? 'rebuilding:failed' : 'rebuilding', text: '', standing }
    return standing ? { key: 'recovered', text: 'Updates are live again.', standing: false } : { key: 'live', text: '', standing: false }
  }

  /** The two waits of the bar's item, as streams, so a test drives them with `TestClock` and nothing sleeps. */
  static readonly waits = {
    /** The 300 ms a rebuild must last before the bar says it is updating. */
    hold: (key: string) => Stream.fromEffect(Effect.sleep('300 millis').pipe(Effect.as(HotIndicatorMessage.Held({ key })))),
    /** The four seconds a landed change keeps its check and its duration. */
    settle: (key: string) => Stream.fromEffect(Effect.sleep('4 seconds').pipe(Effect.as(HotIndicatorMessage.Settled({ key })))),
  }

  /**
   * The bar's own word for a change's part: a plugin says its name without the scope every plugin shares
   * (`@notrecode/integration-queue`) and without the `plugin-` prefix, so the word that tells one from another is the one
   * that fits (`integration-queue`). The card keeps the full name, where there is room for it.
   */
  static name(what: string): string {
    return what.replace(/^@[^/]+\//u, '').replace(/^plugin-/u, '')
  }

  /**
   * A part name cut to the bar's own room, with a cut mark of its own (`integration-queue…`): the box then hugs the words
   * it shows, so the gap before the duration is the same as for a short name — a box CSS cuts leaves the width of the
   * glyph that did not fit after its ellipsis, and the gap before the dot reads twice as wide there.
   */
  static brief(name: string, letters = 20): string {
    return name.length > letters ? `${name.slice(0, letters - 1)}…` : name
  }

  /**
   * A path as a person reads it, relative to the checkout: a build's error and a change's file arrive absolute
   * (`/Users/…/checkout/plugins/threads/src/ui/thread-list.ts`), and the card shows the part of it under the
   * checkout (`plugins/threads/src/ui/thread-list.ts`). The text is otherwise untouched, so an error keeps its words.
   */
  static relative(text: string): string {
    return text.replace(/\/[^\s:]*?\/(?=(?:apps|packages|plugins|tooling|verification)\/)/gu, '')
  }

  /**
   * The file and line a build's error names (`plugins/threads/src/ui/thread-list.ts:12`), for the card's own line under
   * the error; nothing when it names none.
   */
  static place(problem: string): string {
    const match = /([A-Za-z0-9_@./-]+\.[A-Za-z0-9]+):(\d+)(?::\d+)?/u.exec(problem)
    return match === null ? '' : HotBar.relative(`${match[1]}:${match[2]}`)
  }
}

const pad = (value: number) => String(value).padStart(2, '0')

/** When the last hot change happened: the local clock time, then how long ago, in the least words that say it. */
const elapsedLabel = (elapsed: number): string => {
  if (elapsed < 60_000) return 'just now'
  if (elapsed < 3_600_000) return `${String(Math.floor(elapsed / 60_000))} min ago`
  if (elapsed < 86_400_000) return `${String(Math.floor(elapsed / 3_600_000))} h ago`
  return `${String(Math.floor(elapsed / 86_400_000))} d ago`
}

export const hotChangeWhen = (at: number, now: number): string => {
  const date = new Date(at)
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  const elapsed = Math.max(0, now - at)
  return `${time} · ${elapsedLabel(elapsed)}`
}

/** A timed change's detail: `120 ms` under a second, seconds with one decimal (`17.7 s`) from there. */
const durationDetail = (detail: string): string => {
  const match = /^(\d+(?:\.\d+)?) ms$/u.exec(detail)
  if (match === null) return detail
  const millis = Number(match[1])
  return millis < 1_000 ? `${match[1]} ms` : `${(millis / 1_000).toFixed(1)} s`
}

/** How long a change took, for the bar's own line; nothing when it has no duration to name (`handed over`). */
const tookLabel = (hot: HotUpdate): string => {
  const detail = hot.last?.detail ?? null
  if (detail === null) return ''
  return /^\d+(?:\.\d+)? ms$/u.test(detail) ? durationDetail(detail) : ''
}

/** What the server did with the change, in a sentence the card's Result row shows. */
export const hotChangeResult = (change: HotChange): string => {
  switch (change.result) {
    case 'reloaded':
      return change.detail === null ? 'Reloaded' : `Reloaded in ${durationDetail(change.detail)}`
    case 'built':
      return change.detail === null ? 'Built' : `Built in ${durationDetail(change.detail)}`
    case 'handed-over':
      return 'Handed over to a fresh server'
    case 'restart-needed':
      return 'Applies after notre serve --restart'
    case 'failed':
      return change.detail === null ? 'Failed' : `Failed: ${change.detail}`
  }
}

const cardId = 'hot'
const HotIndicatorProps = Schema.Struct({ hot: HotUpdate, connection: Schema.String })
export const HotIndicatorMessage = UiSchema.TaggedEnum({
  Pointed: {},
  Left: { at: LeftAt },
  Rested: {},
  ClosedCard: {},
  Focused: {},
  Pressed: {},
  Loaded: {},
  /** The rebuild has lasted its 300 ms. */
  Held: { key: Schema.String },
  /** The landed change has kept its check for its four seconds. */
  Settled: { key: Schema.String },
  /** What the live region says now, the state it was said for, and whether a failure stands. */
  Voiced: { key: Schema.String, text: Schema.String, standing: Schema.Boolean },
  /** A build failure's text goes to the clipboard, so it can be pasted into a message. */
  CopiedProblem: { text: Schema.String },
})
const HotIndicatorModel = Schema.Struct({
  card: HoverIntent,
  loaded: Schema.Boolean,
  /** The rebuild whose 300 ms hold is over. */
  held: Schema.String,
  /** The change whose four seconds of `just updated` are over: what the item was mounted on is never fresh. */
  settled: Schema.String,
  /** The state the bar last said out loud, and the words it said. */
  heard: Schema.String,
  voice: Schema.String,
  /** Whether a failure stands: said once, and the recovery is announced only when a change lands after it. */
  standing: Schema.Boolean,
  /** Whether a press opened the card: a press puts away only what a press opened, never what focus or a rest did. */
  byPress: Schema.Boolean,
})

/** `Copy error`, so a person can paste a build failure into a message without retyping it; the toast says what happened. */
const CopyProblem = Command.make('CopyHotProblem', { args: { text: Schema.String } }, ({ text }) =>
  copyText(text).pipe(
    Effect.orElseSucceed(() => false),
    Effect.map(copied => {
      toasts.show({ message: copied ? 'Copied the error.' : 'Could not copy: select the error and copy it by hand.' })
      return Component.noop
    }),
  ),
)

const HotIndicatorDef = Html.component({
  name: 'HotIndicator',
  props: HotIndicatorProps,
  model: HotIndicatorModel,
  message: HotIndicatorMessage,
})

const styles = {
  /**
   * The item's box, and the one line it draws on: the button, the live region and the card live in a span of their own,
   * and this is what centres the button on the bar's line as a chip is centred, instead of letting an inline strut drop
   * it a couple of pixels.
   */
  host: css.class({ display: 'inline-flex', alignItems: 'center' }),
  /**
   * The item itself: the state's word and its glyph are never cut, and a part name longer than the bar's room is
   * (`HotBar.brief`), at one max width that holds every plugin's own name with its duration. Nothing sits to its right but
   * the bar's menu, which its own margin pushes to the window's edge, so a wider state moves nothing and no width needs
   * reserving.
   */
  item: css.class({ maxWidth: '16em', gap: 0.5, cursor: 'pointer' }),
  /** The state's shape. */
  glyph: css.class({ flex: 'none' }),
  word: css.class({ flex: 'none', whiteSpace: 'nowrap' }),
  /** The one part that is cut: the plugin or file a change touched. */
  part: css.class({ flex: '1 1 auto', minWidth: 0, textAlign: 'start', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  /** The change's duration, kept whole. */
  took: css.class({ flex: 'none', whiteSpace: 'nowrap' }),
  headGlyph: css.class({ width: '14px', height: '14px', color: 'fg-muted' }),
  empty: css.class({ margin: 0, paddingInline: 1, paddingBottom: 0.5, color: 'fg-muted', fontSize: 'xs' }),
  wrapValue: css.class({ display: 'block', overflowWrap: 'anywhere' }),
  danger: css.class({ color: 'danger-ink' }),
  /** A failed build: the error, where it is, its Copy, then what a person needs to know about the build still serving. */
  fault: css.class({ display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: 0.5, paddingInline: 1, paddingBottom: 0.5 }),
  /** Its one control sits at the block's start, as the card's other lines do. */
  copy: css.class({ alignSelf: 'flex-start' }),
  error: css.class({ margin: 0, color: 'danger-ink', fontFamily: 'mono', fontSize: 'xs', lineHeight: 'snug', overflowWrap: 'anywhere' }),
  place: css.class({ color: 'fg-muted', fontFamily: 'mono', fontSize: '2xs' }),
  note: css.class({ margin: 0, color: 'fg-muted', fontSize: 'xs', lineHeight: 'snug' }),
}

/**
 * The bar's word, glyph and tone for a state. `fresh` says the change instead of a word, so its word is empty; the tone
 * only reinforces the shape, which is why no state is told by colour (DESIGN.md "jobs for colour").
 */
interface HotBarLook {
  readonly glyph: string
  readonly name: string
  readonly word: string
  readonly tone?: 'accent' | 'warning' | 'success'
}

const shown = {
  disconnected: { glyph: iconMasks.unlink, name: 'unlink', word: 'Disconnected' },
  failed: { glyph: iconMasks.triangleAlert, name: 'triangle-alert', word: 'Update failed', tone: 'warning' },
  updating: { glyph: iconMasks.refresh, name: 'refresh', word: 'Updating', tone: 'accent' },
  fresh: { glyph: iconMasks.check, name: 'check', word: '', tone: 'success' },
  idle: { glyph: iconMasks.bolt, name: 'bolt', word: 'Live' },
} satisfies Record<HotBarState, HotBarLook>

/** One state's look, `fresh` included: every state has one, and only some carry a tone. */
const lookOf = (state: HotBarState): HotBarLook => shown[state]

/** The state's name for a screen reader: the shape and the word a person sees, said in full. */
const saidOf = (input: { readonly hot: HotUpdate; readonly state: HotBarState; readonly took: string }): string => {
  switch (input.state) {
    case 'disconnected':
      return 'Hot reload: disconnected from the server'
    case 'failed':
      return 'Hot reload: the last update failed. Open for the error'
    case 'updating':
      return 'Hot reload: updating'
    case 'fresh':
      return `Hot reload: reloaded ${input.hot.last?.what ?? ''}${input.took === '' ? '' : ` in ${input.took}`}`
    case 'idle':
      return 'Hot reload: live'
  }
}

const fact = <M>(h: Html.H<M>, input: { readonly label: string; readonly value: string; readonly danger?: boolean; readonly wrap?: boolean }) =>
  h.div
    .class(hoverCard.fact)
    .attr('data-hot-fact', input.label.toLowerCase())
    .attr('data-tone', input.danger === true ? 'danger' : undefined)
    .children(
      h.span.class(hoverCard.factLabel).children(input.label),
      h.span
        .class(classes(hoverCard.factValue, truncate, input.wrap === true && styles.wrapValue, input.danger === true && styles.danger))
        .attr('data-hot-value', input.label.toLowerCase())
        .children(input.value),
    )

/** The card draws the same messages as the item it hangs from, so its Copy sends one. */
type HotH = Html.H<typeof HotIndicatorMessage.Type>

const cardBody = (h: HotH, hot: HotUpdate, connection: string) => {
  const last = hot.last
  const head = h.div
    .class(hoverCard.head)
    .children(
      h.span.class(classes(iconMasks.bolt, styles.headGlyph)).attr('aria-hidden', 'true'),
      h.span.class(hoverCard.title).children(hot.phase === 'updating' ? 'Hot update…' : hot.phase === 'failed' ? 'Hot update failed' : 'Hot reload'),
    )
  const problem = hot.phase === 'failed' ? (hot.problem ?? '') : ''
  // The card shows paths as a person reads them, under the checkout; Copy hands over the server's own text.
  const shownProblem = HotBar.relative(problem)
  const place = HotBar.place(problem)
  // An error that opens with the place already says where it is: a second line under it repeats the same fact.
  const placeShown = place !== '' && !shownProblem.startsWith(place)
  // A failed build says what went wrong, where, and that this page keeps the build it had: the failure is about the next
  // one, so nothing a person reads here is broken. That last line is left out while the page cannot see the server,
  // because then nobody knows which build runs.
  const fault =
    problem === ''
      ? []
      : [
          h.div.class(styles.fault).children(
            h.p.class(styles.error).attr('data-hot-error', '').children(shownProblem),
            ...(placeShown ? [h.span.class(styles.place).attr('data-hot-place', '').children(place)] : []),
            h.button
              .attr('type', 'button')
              .attr('data-hot-copy', '')
              .class(classes(buttonClasses.ghostSm, styles.copy))
              .on('click', HotIndicatorMessage.CopiedProblem({ text: problem }))
              .children('Copy error'),
            ...(connection === 'connected' ? [h.p.class(styles.note).attr('data-hot-earlier', '').children('The previous version is still running.')] : []),
          ),
        ]
  if (last === null) return [head, ...fault, h.p.class(styles.empty).attr('data-hot-empty', '').children('No hot change yet')]

  const file = last.file === null ? '' : HotBar.relative(last.file)
  return [
    head,
    ...fault,
    fact(h, { label: 'When', value: hotChangeWhen(last.at, WallClock.currentTimeMillis()) }),
    fact(h, { label: 'Change', value: last.what, wrap: true }),
    // The error above already names this file, when it is the one that failed: the card says a fact once.
    ...(file === '' || shownProblem.includes(file) ? [] : [fact(h, { label: 'File', value: file, wrap: true })]),
    // A failed result is the error block above, word for word: the card never says one fact twice.
    ...(last.result === 'failed' ? [] : [fact(h, { label: 'Result', value: hotChangeResult(last), wrap: true })]),
  ]
}

export const HotIndicator = HotIndicatorDef.make({
  init: $ =>
    $.set({
      card: hoverIntent.idle,
      loaded: false,
      held: '',
      // What the item was mounted on is history, not news: only a change that arrives while it is drawn is fresh.
      settled: HotBar.keys.change($.props.hot),
      heard: HotBar.voice($.props.hot, false).key,
      voice: '',
      // A page that opens on a failed build has a failure standing: the change that lands next is the recovery.
      standing: HotBar.voice($.props.hot, false).standing,
      byPress: false,
    }),
  subscriptions: $ => {
    const hot = $.props.hot
    const running = HotBar.keys.running(hot)
    const change = HotBar.keys.change(hot)
    const voice = HotBar.voice(hot, $.model.standing)
    return [
      ...hoverIntent.subscriptions({
        key: 'hot',
        state: $.model.card,
        card: '[data-hot-card]',
        rested: () => HotIndicatorMessage.Rested(),
        closed: () => HotIndicatorMessage.ClosedCard(),
      }),
      // The card opens from a press or keyboard focus too, neither of which waited for the hover rest that loads ui-kit's
      // PreviewCard chunk: load it with the item and rerender when it has arrived.
      Subscription.make('hot-card-chunk', hoverIntent.previewCard() === undefined, () =>
        Stream.fromEffect(hoverIntent.loadPreviewCard).pipe(Stream.map(() => HotIndicatorMessage.Loaded())),
      ),
      // A rebuild says so only once it has lasted 300 ms, and a landed change keeps its check for four seconds: each wait
      // is keyed on what it waits for, so the next rebuild or save starts its own and a replay changes nothing.
      running === '' ? false : Subscription.make('hot-hold', running, HotBar.waits.hold),
      change === '' || $.model.settled === change ? false : Subscription.make('hot-settle', change, HotBar.waits.settle),
      // A failure, and the change that lands after it, is said once. A success is a glance, so it says nothing.
      voice.key === $.model.heard ? false : Subscription.make('hot-voice', voice.key, () => Stream.make(HotIndicatorMessage.Voiced(voice))),
    ] as const
  },
  update: {
    Pointed: $ => $.evolve({ card: card => hoverIntent.pointed(card, cardId) }),
    Left: ($, { at }) => $.evolve({ card: card => hoverIntent.left(card, cardId, at) }),
    Rested: $ => $.evolve({ card: card => hoverIntent.rested(card, cardId) }),
    // Every close clears the press: the next card opens as one a press did not open.
    ClosedCard: $ => $.evolve({ card: () => hoverIntent.closed(), byPress: false }),
    Focused: $ => $.evolve({ card: () => hoverIntent.focused(cardId) }),
    // A press opens the card, and puts it away only when a press opened it. A card that focus or a hover rest opened is
    // what a person is already looking at — the press that lands on it is their click, not a second toggle — so the first
    // press keeps it and the second closes it. `aria-expanded` tells which the next press will do.
    Pressed: $ => {
      const closes = $.model.card.open === cardId && $.model.byPress
      return $.evolve({ card: () => (closes ? hoverIntent.closed() : hoverIntent.focused(cardId)), byPress: !closes })
    },
    Loaded: $ => $.evolve({ loaded: true }),
    Held: ($, { key }) => $.evolve({ held: key }),
    Settled: ($, { key }) => $.evolve({ settled: key }),
    Voiced: ($, { key, text, standing }) => $.evolve({ heard: key, voice: text, standing }),
    CopiedProblem: ($, { text }) => $.run(CopyProblem.make({ text })),
  },
  view: (h, model) => {
    const hot = h.props.hot
    const connection = h.props.connection
    const state = HotBar.state({ hot, connection, held: model.held, settled: model.settled })
    const look = lookOf(state)
    const took = tookLabel(hot)
    const part = HotBar.brief(HotBar.name(hot.last?.what ?? ''))
    const active = model.card.open === cardId
    const PreviewCard = hoverIntent.previewCard()
    const card =
      PreviewCard === undefined
        ? null
        : PreviewCard(h, {
            key: 'hot-card',
            props: {
              open: active,
              triggerId: cardId,
              // Above the bar: the item sits on the window's last line, so its card opens up into the work area.
              side: 'top',
              align: 'start',
              sideOffset: 6,
              collisionPadding: 8,
              positionMethod: 'fixed',
            },
            onEmit: {
              RequestedOpen: () => undefined,
              RequestedClose: ({ reason }) => (hoverIntent.owns(reason) ? undefined : HotIndicatorMessage.ClosedCard()),
              Settled: () => undefined,
            },
            view: preview =>
              h.div.children(
                preview.portal(h.div)?.children(
                  preview.positioner(h.div.class(hoverCard.positioner)).children(
                    preview
                      .popup(h.div.class(hoverCard.popup))
                      .attr('data-hot-card', '')
                      .on('mouseenter', HotIndicatorMessage.Pointed())
                      .on('mouseleave', payload => HotIndicatorMessage.Left({ at: hoverIntent.at(payload) }))
                      .children(...cardBody(h, hot, connection)),
                  ),
                ),
              ),
          })
    return (
      h.span
        .class(styles.host)
        // Focus that leaves the item and its card puts the card away; focus moving from one to the other stays inside, so
        // Tab reaches `Copy error` and the card stays while it is being read.
        .on('focusout', ({ within }) => (within ? undefined : HotIndicatorMessage.ClosedCard()))
        .children(
          h.button
            .attr('type', 'button')
            .attr('id', cardId)
            .attr('data-phase', hot.phase)
            .attr('data-hot-state', state)
            .attr('data-hot-glyph', look.name)
            .attr('data-tone', look.tone)
            .attr('aria-label', saidOf({ hot, state, took }))
            .attr('aria-haspopup', 'dialog')
            .attr('aria-expanded', String(active))
            .class(classes(statusChip.chip, styles.item))
            .on('mouseenter', HotIndicatorMessage.Pointed())
            .on('mouseleave', payload => HotIndicatorMessage.Left({ at: hoverIntent.at(payload) }))
            .on('focus', () => HotIndicatorMessage.Focused())
            .on('click', HotIndicatorMessage.Pressed())
            // Enter and Space are the button's own click, which lands as one press: only Escape is the item's to read here.
            .on('keydown', ({ key }) => (key === 'Escape' ? HotIndicatorMessage.ClosedCard() : undefined))
            .children(
              h.span.class(classes(statusChip.icon, styles.glyph, look.glyph)).attr('aria-hidden', 'true'),
              look.word !== '' && h.span.class(styles.word).attr('data-hot-word', '').children(look.word),
              ...(state === 'fresh'
                ? [
                    h.span.class(styles.part).attr('data-hot-part', '').children(part),
                    ...(took === ''
                      ? []
                      : [
                          h.span.class(styles.took).attr('aria-hidden', 'true').children(` · `),
                          h.span.class(styles.took).attr('data-hot-took', '').children(took),
                        ]),
                  ]
                : []),
            ),
          // Failures and recoveries are said politely; the bar itself is a glance, so nothing else is announced.
          h.span.class(srOnly).attr('role', 'status').attr('aria-live', 'polite').attr('data-hot-voice', '').children(model.voice),
          card,
        )
    )
  },
})
