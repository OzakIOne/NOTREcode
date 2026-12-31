import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { KernelClient } from '@notrecode/web-plugin/client'
import { AskToEdit } from '@notrecode/web-plugin/shared-panel'
import { sharedIdAttribute, sharedPanelAttribute } from '@notrecode/web-plugin/page-focus'
import { inlineError } from '@notrecode/web-plugin/design'
import { describeError } from '@notrecode/web-plugin/errors'
import { HintActions } from '@notrecode/web-plugin/hint-actions'
import { PanelParts } from '@notrecode/web-plugin/panel'
import { registryVersions, slotItems } from '@notrecode/web-plugin/slot-items'
import { Context, Effect, Layer, Option, Schema, Scope, Stream } from 'effect'
import { artifactsGet, artifactsPageErrorsTell } from '../contracts.ts'
import { type PageStatePort, PageStatePortSchema, SandboxedPage } from '@notrecode/web-plugin/sandboxed-page'
import { composable, openPagePort } from './page-port.ts'

/**
 * The page and diagram card under an `artifacts.put` tool row (`timeline.card:artifacts.put`), reimplementing
 * `@dshfiles/html-render`'s sandboxed page card and `@dshfiles/mermaid-diagrams` (MIT, React). An agent shows a page or a
 * diagram by storing it with `artifacts.put` (`text` with `mediaType: "text/html"` or `"text/vnd.mermaid"`); any other
 * artifact draws nothing here.
 *
 * A page draws in the sandboxed frame Deliverables uses (`@notrecode/web-plugin/sandboxed-page`): no network, no reach into the page. A
 * diagram draws through the `markdown.code:mermaid` slot, the diagrams plugin's local renderer, so the card fetches no
 * script from anywhere; with that plugin off the card shows the diagram's source.
 *
 * A page with `<meta name="notre-page">` in its head keeps what people set on it: `notre.state` in its frame is connected
 * to the values everybody in the thread shares (`page-port.ts`). When they are not saved, a line under the page says why,
 * with the button for a step the line names.
 *
 * The slot hands the tool call's result as `output` (`IslandParams`), so two cards read two calls.
 */

/** How much of a stored page the card reads: a page, not a download through the connection. */
const maxChars = 200_000

const CardKind = Schema.Literals(['html', 'mermaid'])
type CardKind = typeof CardKind.Type

const RenderCard = Schema.Struct({
  kind: CardKind,
  title: Schema.String,
  source: Schema.String,
  truncated: Schema.Boolean,
  state: Schema.optionalKey(PageStatePortSchema),
  /** The shared panel of a page that keeps what people set (the stored artifact's id): who follows a person into it follows to this card. */
  panel: Schema.optionalKey(Schema.String),
})
type RenderCard = typeof RenderCard.Type

/** What `artifacts.put` answered in the tool result: the stored artifact's id, type and name. */
const Stored = Schema.Struct({ id: Schema.String, mediaType: Schema.String, name: Schema.NullOr(Schema.String) })
const decodeStoredJson = Schema.decodeUnknownOption(Schema.fromJsonString(Stored))

/** A page or a diagram, by its media type or its file name; null for anything this card does not draw. */
const kindOf = (stored: typeof Stored.Type): CardKind | null => {
  const type = (stored.mediaType.split(';')[0] ?? '').trim().toLowerCase()
  const name = (stored.name ?? '').toLowerCase()
  if (type === 'text/html' || name.endsWith('.html')) return 'html'
  if (type === 'text/vnd.mermaid' || name.endsWith('.mmd') || name.endsWith('.mermaid')) return 'mermaid'
  return null
}

export const RenderCardMessage = UiSchema.TaggedEnum({
  /** The stored page or diagram, or `null` when this tool call stored something the card does not draw. */
  Loaded: { card: Schema.NullOr(RenderCard) },
  Failed: { message: Schema.String },
  Fullscreen: { open: Schema.Boolean },
  /** The line under a page that keeps what people set, or `null` for none. */
  Noticed: { notice: Schema.NullOr(Schema.String) },
  /** Whether the person may only look at the page's thread: then the notice offers Ask to edit. */
  LookOnly: { lookOnly: Schema.Boolean },
  /** The person pressed Ask to edit. */
  AskEdit: {},
  /** Whether the notice holds values of the person that gave way: then it offers Use mine and Dismiss. */
  GaveWay: { given: Schema.Boolean },
  /** The person pressed Use mine: the values that gave way are saved again, as one group. */
  UseMine: {},
  /** The person pressed Dismiss on the values that gave way. */
  DismissGaveWay: {},
  /** The ask to edit was sent (`error` empty), or why not. */
  AskedEdit: { error: Schema.String },
  /** Plugin UI registered after the first frame: the diagram's slot item may have arrived. */
  RegistryChanged: { version: Schema.Int },
  /** How many errors the page reported today, as the server counts them. */
  ErrorsCounted: { count: Schema.Int },
  /** The person pressed Tell the agent. */
  Tell: {},
  /** The reports were posted, or why not. */
  Told: { error: Schema.String },
  /** The message the page prepared, cleaned, or `null` once it was taken. */
  Prepared: { text: Schema.NullOr(Schema.String), thread: Schema.String },
  /** The person pressed Put in the composer. */
  PutInComposer: {},
  /** The person pressed Dismiss. */
  DismissPrepared: {},
  /** The port forgot the message. */
  PreparedTaken: {},
})

/** What the finished call stored; none while it has no result, or failed. */
const storedOf = (params: typeof IslandParams.Service) => {
  const output = params['output'] ?? ''
  return output === '' || params['isError'] === 'true' ? Option.none() : decodeStoredJson(output)
}

/**
 * Whether a page asks to keep what people set on it, as the browser parses it: no script runs and nothing loads. The name
 * is compared here, as the server does it, because not every DOM knows the `i` flag of an attribute selector.
 */
const keepsState = (html: string) =>
  /notre-page/iu.test(html) &&
  Array.from(new DOMParser().parseFromString(html, 'text/html').head.querySelectorAll('meta')).some(
    meta => meta.getAttribute('name')?.toLowerCase() === 'notre-page',
  )

/** The port of this card's page. It lives as long as the card, so full screen, a notice and a second load find the same one. */
class CardPage extends Context.Service<
  CardPage,
  {
    /** Opens it the first time; undefined where there is no thread to keep anything in. */
    readonly port: Effect.Effect<PageStatePort | undefined>
    readonly notices: Stream.Stream<string | null>
    readonly lookOnly: Stream.Stream<boolean>
    /** Asks those who may share the thread to let this person edit it; fails with what to do next. */
    readonly askEdit: Effect.Effect<void, string>
    /** Whether the notice holds values of the person that gave way; nothing where it keeps nothing. */
    readonly givenWay: Stream.Stream<boolean>
    /** Saves the values that gave way again, as one group, from the revisions now. */
    readonly useMine: Effect.Effect<void>
    /** Drops the values that gave way; nothing is saved. */
    readonly dismissGaveWay: Effect.Effect<void>
    /** How many errors the page reported today; nothing where it keeps nothing. */
    readonly errors: Stream.Stream<number>
    /** Posts them as the person's message; fails with what to do next. */
    readonly tell: Effect.Effect<void, string>
    /** The message the page prepared for the person; nothing where it keeps nothing. */
    readonly prepared: Stream.Stream<{ readonly text: string | null; readonly thread: string }>
    readonly takePrepared: Effect.Effect<void>
  }
>()('artifacts/ui/CardPage') {
  static readonly layer = Layer.effect(
    CardPage,
    Effect.gen(function* () {
      const client = yield* KernelClient
      const params = yield* IslandParams
      const scope = yield* Effect.scope

      // The thread this card is drawn in, never one the stored page or the call names.
      const thread = params['threadId'] ?? ''
      const stored = storedOf(params)
      if (thread === '' || Option.isNone(stored))
        return {
          port: Effect.succeed(undefined),
          notices: Stream.empty,
          lookOnly: Stream.empty,
          askEdit: Effect.fail('This card has no thread to ask about.'),
          givenWay: Stream.empty,
          useMine: Effect.void,
          dismissGaveWay: Effect.void,
          errors: Stream.empty,
          tell: Effect.fail('This card has no thread to post in.'),
          prepared: Stream.empty,
          takePrepared: Effect.void,
        }
      // Not interruptible: a load that is replaced meanwhile would leave a half opened one in the card's scope.
      const opened = yield* openPagePort({ thread, artifact: stored.value.id }).pipe(
        Effect.provideService(KernelClient, client),
        Scope.provide(scope),
        Effect.uninterruptible,
        Effect.cached,
      )

      return {
        port: Effect.map(opened, ({ port }) => port),
        notices: Stream.unwrap(Effect.map(opened, ({ notice }) => notice)),
        lookOnly: Stream.unwrap(Effect.map(opened, ({ lookOnly }) => lookOnly)),
        askEdit: AskToEdit.request('threads.request', thread).pipe(Effect.provideService(KernelClient, client)),
        givenWay: Stream.unwrap(Effect.map(opened, ({ givenWay }) => givenWay)),
        useMine: Effect.flatMap(opened, ({ useMine }) => useMine),
        dismissGaveWay: Effect.flatMap(opened, ({ dismissGaveWay }) => dismissGaveWay),
        errors: Stream.unwrap(Effect.map(opened, ({ errors }) => errors)).pipe(
          Stream.map(read => read?.count ?? 0),
          Stream.changes,
        ),
        tell: client.invoke(artifactsPageErrorsTell, { thread, artifact: stored.value.id }).pipe(
          Effect.asVoid,
          Effect.mapError(error => `${describeError(error)}.`),
        ),
        prepared: Stream.unwrap(Effect.map(opened, ({ prepared }) => prepared)).pipe(Stream.map(text => ({ text, thread }))),
        takePrepared: Effect.flatMap(opened, ({ takePrepared }) => takePrepared),
      }
    }),
  )
}

/**
 * The artifact this card's tool call stored, from the result the slot hands it (`output`), then its text
 * (`artifacts.get`). A call with no result yet draws nothing: when it lands, the slot draws the card again with `output`.
 */
export class LoadCard extends Command.Service<LoadCard>()('artifact-card/Load', { args: {}, success: RenderCardMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const params = yield* IslandParams
      const page = yield* CardPage

      // No thread read: a page holding a long thread mounts one card per stored page, and its tail was up to 4.5 MB each.
      const stored = storedOf(params)
      return () =>
        Effect.gen(function* () {
          if (Option.isNone(stored)) return RenderCardMessage.Loaded({ card: null })
          const kind = kindOf(stored.value)
          if (kind === null) return RenderCardMessage.Loaded({ card: null })
          const read = yield* client.invoke(artifactsGet, { id: stored.value.id, include: 'text', maxChars })

          if (read.text === null) return RenderCardMessage.Loaded({ card: null })

          const state = kind === 'html' && keepsState(read.text) ? yield* page.port : undefined

          return RenderCardMessage.Loaded({
            card: {
              kind,
              title: stored.value.name ?? (kind === 'html' ? 'Page' : 'Diagram'),
              source: read.text,
              truncated: read.truncated,
              ...(state === undefined ? {} : { state, panel: stored.value.id }),
            },
          })
        }).pipe(
          Effect.match({
            onSuccess: message => message,
            onFailure: error => RenderCardMessage.Failed({ message: `${describeError(error)}. Reload the thread to retry.` }),
          }),
        )
    }),
  )
}

/** The port forgets the page's message once the person put it in the composer or dismissed it. */
export class TakePrepared extends Command.Service<TakePrepared>()('artifact-card/TakePrepared', { args: {}, success: RenderCardMessage, mode: 'queue' }) {
  static readonly layer = this.toLayer(Effect.map(CardPage, page => () => Effect.as(page.takePrepared, RenderCardMessage.PreparedTaken())))
}

/** Posts what the page reported, once the person pressed Tell the agent. */
export class TellAgent extends Command.Service<TellAgent>()('artifact-card/TellAgent', { args: {}, success: RenderCardMessage, mode: 'queue' }) {
  static readonly layer = this.toLayer(
    Effect.map(
      CardPage,
      page => () =>
        page.tell.pipe(Effect.match({ onSuccess: () => RenderCardMessage.Told({ error: '' }), onFailure: error => RenderCardMessage.Told({ error }) })),
    ),
  )
}

/** Use mine: the values that gave way are saved again as one group; the notice goes with the page's answer. */
export class UseMine extends Command.Service<UseMine>()('artifact-card/UseMine', { args: {}, success: RenderCardMessage, mode: 'queue' }) {
  static readonly layer = this.toLayer(Effect.map(CardPage, page => () => page.useMine.pipe(Effect.as(RenderCardMessage.GaveWay({ given: false })))))
}

/** Dismiss on the values that gave way: nothing is saved. */
export class DismissGaveWay extends Command.Service<DismissGaveWay>()('artifact-card/DismissGaveWay', { args: {}, success: RenderCardMessage, mode: 'queue' }) {
  static readonly layer = this.toLayer(Effect.map(CardPage, page => () => page.dismissGaveWay.pipe(Effect.as(RenderCardMessage.GaveWay({ given: false })))))
}

export class AskEdit extends Command.Service<AskEdit>()('artifact-card/AskEdit', { args: {}, success: RenderCardMessage, mode: 'queue' }) {
  static readonly layer = this.toLayer(
    Effect.map(
      CardPage,
      page => () =>
        page.askEdit.pipe(
          Effect.match({ onSuccess: () => RenderCardMessage.AskedEdit({ error: '' }), onFailure: error => RenderCardMessage.AskedEdit({ error }) }),
        ),
    ),
  )
}

const styles = {
  card: css.class({
    marginBlock: 0.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    overflow: 'hidden',
  }),
  head: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, paddingBlock: 0.5, paddingInline: 1 }),
  caption: css.class({ minWidth: 0, fontSize: 'xs', color: 'fg-muted', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  frame: css.class({ display: 'block', width: '100%', height: '360px', borderWidth: 0, backgroundColor: 'bg' }),
  notice: css.class({ display: 'grid', gap: 0.5, paddingBlock: 0.5, paddingInline: 1 }),
  noticeText: css.class({ margin: 0, fontSize: 'xs', color: 'fg-muted', overflowWrap: 'anywhere' }),
  noticeActions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1 }),
  // The page's own words, kept apart from ours: its line breaks stay, a long one scrolls inside.
  prepared: css.class({ margin: 0, fontSize: 'sm', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '160px', overflowY: 'auto' }),
  preparedActions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1 }),
  diagram: css.class({ display: 'block', width: '100%' }),
  source: css.class({
    margin: 0,
    paddingBlock: 1.5,
    paddingInline: 1.5,
    maxHeight: '320px',
    overflow: 'auto',
    fontFamily: 'mono',
    fontSize: 'sm',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    backgroundColor: 'bg-code',
  }),
  overlay: css.class({
    position: 'fixed',
    inset: 0,
    zIndex: 100,
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    padding: 1,
    backgroundColor: 'bg',
    color: 'fg',
  }),
  overlayHead: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }),
  fullFrame: css.class({
    display: 'block',
    flex: '1 1 auto',
    minHeight: 0,
    width: '100%',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg',
  }),
}

const RenderCardModel = Schema.Struct({
  card: Schema.NullOr(RenderCard),
  /** No read has answered yet: the card draws nothing rather than claiming there is no page. */
  loading: Schema.Boolean,
  error: Schema.String,
  fullScreen: Schema.Boolean,
  registry: Schema.Int,
  notice: Schema.NullOr(Schema.String),
  /** The person may only look at the page's thread, and what became of their Ask to edit. */
  lookOnly: Schema.Boolean,
  /** The notice holds values of the person that gave way: Use mine and Dismiss are drawn. */
  given: Schema.Boolean,
  asked: Schema.Literals(['no', 'asking', 'asked', 'failed']),
  askError: Schema.String,
  /** Errors the page reported today, and what became of Tell the agent since the count last changed. */
  errors: Schema.Int,
  told: Schema.Literals(['no', 'telling', 'told', 'failed']),
  toldError: Schema.String,
  /** The message the page prepared for the person, as it will go in the composer; null for none. */
  prepared: Schema.NullOr(Schema.String),
  /** The thread the card is drawn in: its composer takes the message. */
  thread: Schema.String,
})
type RenderCardModel = typeof RenderCardModel.Type

const RenderCardDef = Html.component({ name: 'ArtifactCard', model: RenderCardModel, message: RenderCardMessage, events: IslandEvents })

const caption = (card: RenderCard): string => `${card.title}${card.truncated ? ` (shortened to ${maxChars.toLocaleString('en')} characters)` : ''}`

/** The stored page in its sandboxed frame: scripts run on an opaque origin, and its document allows no network. */
const pageFrame = RenderCardDef.fragment((h, card: RenderCard, full: boolean) => {
  const shown = { label: card.title, html: card.source, ...(card.state === undefined ? {} : { state: card.state }) }
  return full ? SandboxedPage.frame(h, shown).class(styles.fullFrame) : SandboxedPage.frame(h, { ...shown, fit: { min: 48, max: 360 } }).class(styles.frame)
})

/** The diagram through the diagrams plugin's `markdown.code:mermaid` item, or its source when no plugin draws it. */
const diagram = RenderCardDef.fragment((h, card: RenderCard, key: string) => {
  const drawn = slotItems(h, { slot: 'markdown.code:mermaid', params: { threadId: '', language: 'mermaid', text: card.source }, key })
  return drawn.length === 0
    ? h.pre.attr('data-artifact-diagram-source', '').class(styles.source).children(card.source)
    : h.div
        .attr('data-artifact-diagram', '')
        .class(styles.diagram)
        .children(...drawn)
})

const body = RenderCardDef.fragment((h, card: RenderCard, full: boolean) =>
  card.kind === 'html' ? pageFrame(h, card, full) : diagram(h, card, `artifact-card:${full ? 'full' : 'inline'}:${card.title}`),
)

/**
 * Drawn after the frame, so the frame keeps its place and its page when the line comes or goes. Below the line is a button
 * for each command it names, which the app runs.
 */
const noticeLine = RenderCardDef.fragment((h, model: RenderCardModel, full: boolean) => {
  if (model.notice === null) return []
  // A page the person may only look at says nothing in the thread: the thread's one Ask to edit line above the composer
  // says it for every card and page (owner, 30 Dec: "we shouldnt have that 10 times on the screen"). Full screen hides
  // that line, so there the page draws the kit's one-line notice, its words and Ask to edit side by side.
  if (model.lookOnly && !full) return []
  if (model.lookOnly)
    return h.div
      .attr('data-artifact-notice', '')
      .class(styles.notice)
      .children(
        model.asked === 'failed' ? h.p.attr('role', 'alert').attr('data-artifact-ask-error', '').class(inlineError).children(model.askError) : [],
        AskToEdit.notice(h, {
          marker: 'artifact-look-only',
          text: model.notice,
          status: model.asked === 'no' ? 'idle' : model.asked,
          onAsk: RenderCardMessage.AskEdit(),
        }),
      )
  return h.div.class(styles.notice).children(
    h.p
      .attr('role', 'status')
      .attr('data-artifact-notice', '')
      .class(styles.noticeText)
      .children(...PanelParts.inlineCode(h, model.notice)),
    HintActions.buttons(h, model.notice),
    model.given
      ? h.div.class(styles.noticeActions).children(
          Button(h, { props: { type: 'button' }, onPress: RenderCardMessage.UseMine() })
            .attr('data-artifact-use-mine', '')
            .class(buttonClasses.primarySm)
            .children('Use mine'),
          Button(h, { props: { type: 'button' }, onPress: RenderCardMessage.DismissGaveWay() })
            .attr('data-artifact-dismiss-gave-way', '')
            .class(buttonClasses.secondarySm)
            .children('Dismiss'),
        )
      : [],
  )
})

const errorCount = (count: number) => (count === 1 ? '1 error' : `${count.toLocaleString('en')} errors`)

/**
 * What the page reported today, under the card, with the one button that sends it: nothing reaches the agent on its own.
 * The page cannot draw here, so it cannot press it either.
 */
const errorLine = RenderCardDef.fragment((h, model: RenderCardModel) =>
  model.errors === 0
    ? []
    : h.div
        .attr('data-artifact-errors', String(model.errors))
        .class(styles.notice)
        .children(
          h.p
            .attr('role', 'status')
            .class(styles.noticeText)
            .children(
              model.told === 'told'
                ? `The page reported ${errorCount(model.errors)} today. The agent was told.`
                : `The page reported ${errorCount(model.errors)} today.`,
            ),
          model.told === 'failed' ? h.p.attr('role', 'alert').class(inlineError).children(model.toldError) : [],
          model.told === 'told'
            ? []
            : Button(h, { props: { type: 'button', disabled: model.told === 'telling' }, onPress: RenderCardMessage.Tell() })
                .attr('data-artifact-tell-agent', '')
                .class(buttonClasses.secondarySm)
                .children(model.told === 'telling' ? 'Telling the agent…' : 'Tell the agent'),
        ),
)

/** What goes in the composer: a line naming the page first, so the person sees whose words these are and it never starts a command. */
export const composerText = (title: string, text: string) => `From the page "${composable(title.replace(/\s+/gu, ' ')) ?? 'untitled'}":\n${text}`

/**
 * The message the page prepared, under the card, with the button that puts it in the composer. The page cannot draw here,
 * so only the person presses it; nothing is sent.
 */
const preparedLine = RenderCardDef.fragment((h, model: RenderCardModel) =>
  model.prepared === null || model.thread === ''
    ? []
    : h.div
        .attr('data-artifact-prepared', '')
        .class(styles.notice)
        .children(
          h.p.attr('role', 'status').class(styles.noticeText).children('The page prepared a message for you:'),
          h.p.attr('data-artifact-prepared-text', '').class(styles.prepared).children(model.prepared),
          h.div.class(styles.preparedActions).children(
            Button(h, { props: { type: 'button' }, onPress: RenderCardMessage.PutInComposer() })
              .attr('data-artifact-put-in-composer', '')
              .class(buttonClasses.secondarySm)
              .children('Put in the composer'),
            Button(h, { props: { type: 'button' }, onPress: RenderCardMessage.DismissPrepared() })
              .attr('data-artifact-dismiss-prepared', '')
              .class(buttonClasses.ghostSm)
              .children('Dismiss'),
          ),
        ),
)

export const RenderCardNoDeps = RenderCardDef.make({
  init: $ =>
    $.set({
      card: null,
      loading: true,
      error: '',
      fullScreen: false,
      registry: 0,
      notice: null,
      lookOnly: false,
      given: false,
      asked: 'no',
      askError: '',
      errors: 0,
      told: 'no',
      toldError: '',
      prepared: null,
      thread: '',
    }).run(LoadCard.make()),
  update: {
    Loaded: ($, { card }) => $.evolve({ card, loading: false, error: '', fullScreen: false }),
    Failed: ($, { message }) => $.evolve({ loading: false, error: message }),
    Fullscreen: ($, { open }) => $.evolve({ fullScreen: open }),
    Noticed: ($, { notice }) => $.evolve({ notice }),
    LookOnly: ($, { lookOnly }) => $.evolve({ lookOnly }),
    GaveWay: ($, { given }) => $.evolve({ given }),
    UseMine: $ => $.evolve({}).run(UseMine.make()),
    DismissGaveWay: $ => $.evolve({}).run(DismissGaveWay.make()),
    AskEdit: $ => ($.model.asked === 'asking' ? $.evolve({}) : $.evolve({ asked: 'asking', askError: '' }).run(AskEdit.make())),
    AskedEdit: ($, { error }) => $.evolve({ asked: error === '' ? 'asked' : 'failed', askError: error }),
    RegistryChanged: ($, { version }) => $.evolve({ registry: version }),
    // A new count is news the agent was not told yet.
    ErrorsCounted: ($, { count }) => $.evolve({ errors: count, told: 'no', toldError: '' }),
    Tell: $ => $.evolve({ told: 'telling', toldError: '' }).run(TellAgent.make()),
    Told: ($, { error }) => $.evolve({ told: error === '' ? 'told' : 'failed', toldError: error }),
    Prepared: ($, { text, thread }) => $.evolve({ prepared: text, thread }),
    // Into this card's thread's message box, never the focused tab's, after what is written there; nothing is sent.
    PutInComposer: $ => {
      const { prepared, card, thread } = $.model
      if (prepared === null || card === null || thread === '') return $.evolve({})
      return $.evolve({ prepared: null })
        .emit(IslandEvents.RunCommand({ command: 'composer.type', input: { text: composerText(card.title, prepared), append: true, paragraph: true, thread } }))
        .run(TakePrepared.make())
    },
    DismissPrepared: $ => $.evolve({ prepared: null }).run(TakePrepared.make()),
    PreparedTaken: $ => $.evolve({}),
  },
  subscriptions: ({ model }) => [
    model.card?.kind === 'mermaid'
      ? Subscription.make('registry', registryVersions.pipe(Stream.map(version => RenderCardMessage.RegistryChanged({ version }))))
      : false,
    model.card?.state === undefined
      ? false
      : Subscription.make(
          'notice',
          Stream.unwrap(Effect.map(CardPage, page => page.notices)).pipe(Stream.map(notice => RenderCardMessage.Noticed({ notice }))),
        ),
    model.card?.state === undefined
      ? false
      : Subscription.make(
          'look-only',
          Stream.unwrap(Effect.map(CardPage, page => page.lookOnly)).pipe(Stream.map(lookOnly => RenderCardMessage.LookOnly({ lookOnly }))),
        ),
    model.card?.state === undefined
      ? false
      : Subscription.make(
          'given-way',
          Stream.unwrap(Effect.map(CardPage, page => page.givenWay)).pipe(Stream.map(given => RenderCardMessage.GaveWay({ given }))),
        ),
    model.card?.state === undefined
      ? false
      : Subscription.make(
          'errors',
          Stream.unwrap(Effect.map(CardPage, page => page.errors)).pipe(Stream.map(count => RenderCardMessage.ErrorsCounted({ count }))),
        ),
    model.card?.state === undefined
      ? false
      : Subscription.make('prepared', Stream.unwrap(Effect.map(CardPage, page => page.prepared)).pipe(Stream.map(RenderCardMessage.Prepared))),
  ],
  view: (h, model: RenderCardModel) => {
    const card = model.card
    if (card === null)
      return model.error === ''
        ? h.span.attr('data-artifact-card', model.loading ? 'loading' : 'none')
        : h.p.attr('role', 'alert').attr('data-artifact-card', 'failed').class(inlineError).children(model.error)
    return h.div.children(
      h.figure
        .attr('data-artifact-card', card.kind)
        .attr(sharedPanelAttribute, card.panel === undefined ? undefined : 'page')
        .attr(sharedIdAttribute, card.panel)
        .class(styles.card)
        .children(
          h.div.class(styles.head).children(
            h.figcaption.class(styles.caption).children(caption(card)),
            Button(h, { props: { type: 'button' }, onPress: RenderCardMessage.Fullscreen({ open: true }) })
              .attr('data-artifact-open-fullscreen', '')
              .class(buttonClasses.secondarySm)
              .children('Open full screen'),
          ),
          model.fullScreen ? [] : body(h, card, false),
          model.fullScreen ? [] : noticeLine(h, model, false),
          model.fullScreen ? [] : errorLine(h, model),
          model.fullScreen ? [] : preparedLine(h, model),
        ),
      model.fullScreen
        ? h.div
            .attr('data-artifact-fullscreen', '')
            .attr('role', 'dialog')
            .attr('aria-modal', 'true')
            .attr('aria-label', card.title)
            .class(styles.overlay)
            .on('keydown', ({ key }) => (key === 'Escape' ? RenderCardMessage.Fullscreen({ open: false }) : undefined))
            .children(
              h.div.class(styles.overlayHead).children(
                h.span.class(styles.caption).children(caption(card)),
                Button(h, { props: { type: 'button' }, onPress: RenderCardMessage.Fullscreen({ open: false }) })
                  .attr('data-artifact-close-fullscreen', '')
                  .class(buttonClasses.secondarySm)
                  .children('Close full screen'),
              ),
              body(h, card, true),
              noticeLine(h, model, true),
              errorLine(h, model),
              preparedLine(h, model),
            )
        : [],
    )
  },
})

/** What the card tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const RenderCardEvents = IslandEvents

/** Per instance: each card reads its own tool call's params (a shared layer would read the first card's for all). */
export const ArtifactRenderCard = RenderCardNoDeps.pipe(
  Component.provide(
    [
      Layer.mergeAll(LoadCard.layer, TellAgent.layer, AskEdit.layer, UseMine.layer, DismissGaveWay.layer, TakePrepared.layer).pipe(
        Layer.provideMerge(CardPage.layer),
      ),
    ],
    {
      local: true,
    },
  ),
)

export default { component: ArtifactRenderCard, events: RenderCardEvents } satisfies IslandModule
