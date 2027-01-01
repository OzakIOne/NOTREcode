import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { IslandEvents, IslandParams, type IslandModule } from '@notrecode/web-plugin'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { Intent, KernelClient } from '@notrecode/web-plugin/client'
import { classes, inlineError, phoneTargets } from '@notrecode/web-plugin/design'
import { describeError } from '@notrecode/web-plugin/errors'
import { PanelParts } from '@notrecode/web-plugin/panel'
import { Effect, Redacted, Schema } from 'effect'
import { sharedConnect, sharedDisconnect, sharedHandIn, sharedJoin, sharedList, sharedTake } from '../contracts.ts'

/**
 * Shared, one step inside Workstreams (`workstream.pages`): the tasks a maintainer shared, who holds which and until
 * when, Take on a free one and Hand in its pull request. Not connected, it asks for the service's address, the workspace
 * and the token's `secret:` reference. Borrowed: Linear's My Issues next to the team's issues (a separate view one step
 * in), Todoist's shared projects (the same rows as your own), GitHub's assignee avatar on a row. Placement council
 * 2026-12-31: unanimous for this page, with the claim's time left on a held row and 44 px targets on a phone.
 */

const Listed = sharedList.output
type Listed = typeof Listed.Type
type Row = Listed['items'][number]

/** A claim this page took, so its row offers Hand in: the service names the holder, not who is asking. */
const Taken = Schema.Struct({ item: Schema.String, epoch: Schema.String, number: Schema.Int })

/**
 * Where this island is mounted: the page behind the Workstreams entry, or the entry itself, which adds the free count to
 * its title (`Shared · 3 free`) and nothing else. The page's own drawing never changes with it.
 */
const Place = Schema.Literals(['page', 'entry'])

export const SharedMessage = UiSchema.TaggedEnum({
  /** `place` is where the answer is drawn: the page, or the Workstreams entry beside its title. */
  GotList: { list: Listed, place: Schema.optionalKey(Place) },
  ListFailed: { message: Schema.String, place: Schema.optionalKey(Place) },
  /** Nothing joined or connected yet: the invite field, not a failure. */
  NotJoined: { place: Schema.optionalKey(Place) },
  PressedJoinInstead: {},
  TypedLink: { value: Schema.String },
  PressedJoin: {},
  JoinFailed: { message: Schema.String },
  PressedManual: {},
  TypedAddress: { value: Schema.String },
  TypedWorkspace: { value: Schema.String },
  TypedAlias: { value: Schema.String },
  PressedConnect: {},
  Connected: {},
  ConnectFailed: { message: Schema.String },
  PressedTake: { item: Schema.String },
  TookAnswer: { item: Schema.String, taken: Schema.NullOr(Taken), notice: Schema.String },
  TypedPullRequest: { item: Schema.String, value: Schema.String },
  PressedHandIn: { item: Schema.String },
  HandedIn: { item: Schema.String, notice: Schema.String },
  PressedRefresh: {},
  PressedDisconnect: {},
  Disconnected: {},
})
type SharedMessage = typeof SharedMessage.Type

export class ReadShared extends Command.Service<ReadShared>()('shared-work/ReadShared', { args: {}, success: SharedMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      // Read once per mount: the Workstreams entry and the page behind it are two mounts of this one island.
      const place: typeof Place.Type = (yield* IslandParams)['place'] === 'entry' ? 'entry' : 'page'

      return () =>
        client.invoke(sharedList, {}).pipe(
          Effect.match({
            onSuccess: list => SharedMessage.GotList({ list, place }),
            onFailure: error =>
              error._tag === 'SharedWorkFailure' && error.notConnected === true
                ? SharedMessage.NotJoined({ place })
                : SharedMessage.ListFailed({ message: describeError(error), place }),
          }),
        )
    }),
  )
}

export class ConnectShared extends Command.Service<ConnectShared>()('shared-work/ConnectShared', {
  args: { address: Schema.String, workspace: Schema.String, alias: Schema.String },
  success: SharedMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return input =>
        client.invoke(sharedConnect, input).pipe(
          Effect.match({
            onSuccess: () => SharedMessage.Connected(),
            onFailure: error => SharedMessage.ConnectFailed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

export class TakeShared extends Command.Service<TakeShared>()('shared-work/TakeShared', {
  args: { item: Schema.String, operation: Schema.String },
  success: SharedMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ item, operation }) =>
        client.invoke(sharedTake, { item, operation }).pipe(
          Effect.match({
            onSuccess: answer =>
              answer._tag === 'Granted'
                ? SharedMessage.TookAnswer({ item, taken: { item, epoch: answer.epoch, number: answer.claim.number }, notice: '' })
                : answer._tag === 'Held'
                  ? SharedMessage.TookAnswer({ item, taken: null, notice: `${answer.claim.holder} took it first. Choose another task.` })
                  : SharedMessage.TookAnswer({ item, taken: null, notice: `The service refused it (${answer.reason}). Refresh and choose another task.` }),
            onFailure: error => SharedMessage.TookAnswer({ item, taken: null, notice: describeError(error) }),
          }),
        )
    }),
  )
}

export class HandInShared extends Command.Service<HandInShared>()('shared-work/HandInShared', {
  args: { item: Schema.String, epoch: Schema.String, number: Schema.Int, pullRequest: Schema.Int },
  success: SharedMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return input =>
        client.invoke(sharedHandIn, input).pipe(
          Effect.match({
            onSuccess: answer =>
              SharedMessage.HandedIn({
                item: input.item,
                notice: answer._tag === 'Granted' ? '' : `The service refused the hand-in (${answer.reason}). Refresh and check the claim.`,
              }),
            onFailure: error => SharedMessage.HandedIn({ item: input.item, notice: describeError(error) }),
          }),
        )
    }),
  )
}

/** The invite link goes over as a redacted value: no trace, log or error prints it, and the page forgets it once sent. */
export class JoinShared extends Command.Service<JoinShared>()('shared-work/JoinShared', { args: { link: Schema.String }, success: SharedMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ link }) =>
        client.invoke(sharedJoin, { link: Redacted.make(link) }).pipe(
          Effect.match({
            onSuccess: () => SharedMessage.Connected(),
            onFailure: error => SharedMessage.JoinFailed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

export class DisconnectShared extends Command.Service<DisconnectShared>()('shared-work/DisconnectShared', { args: {}, success: SharedMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        client.invoke(sharedDisconnect, {}).pipe(
          Effect.match({
            onSuccess: () => SharedMessage.Disconnected(),
            onFailure: error => SharedMessage.ListFailed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

const SharedModel = Schema.Struct({
  /**
   * `reading` until the first answer; `away` with nothing joined (the invite field); `failed` when a kept connection did
   * not answer (the reason and Retry); `listed` once a list came.
   */
  phase: Schema.Literals(['reading', 'away', 'failed', 'listed']),
  /** The Workstreams entry shows the free count alone; the page draws every field and row. */
  place: Place,
  list: Schema.NullOr(Listed),
  address: Schema.String,
  workspace: Schema.String,
  alias: Schema.String,
  /** The invite link typed into the protected field: masked, cleared once Join sends it, never in a URL or a draft. */
  link: Schema.String,
  /** The address, workspace and token form instead of an invite link (the small switch under the field). */
  manual: Schema.Boolean,
  busy: Schema.Boolean,
  error: Schema.String,
  notice: Schema.String,
  taking: Schema.String,
  /** One key per Take press, kept across a retry of the same press: the service answers it once. */
  intent: Schema.String,
  taken: Schema.Array(Taken),
  pullRequests: Schema.Record(Schema.String, Schema.String),
})
type SharedModel = typeof SharedModel.Type

const hour = 3_600_000

/** What is left of a claim, in the coarsest unit that still says something: `2 d left`, `5 h left`, `ends soon`. */
export const timeLeft = (endsAt: number, now: number): string => {
  const left = endsAt - now
  if (left <= 0) return 'ended'
  if (left >= 48 * hour) return `${Math.floor(left / (24 * hour))} d left`
  if (left >= hour) return `${Math.floor(left / hour)} h left`
  return 'ends soon'
}

/** Free, held by someone until a time, handed in with its pull request, or done: the one word a row's status says. */
export const rowState = (row: Row): 'free' | 'taken' | 'handed-in' | 'done' => {
  if (row.done) return 'done'
  if (row.claim === null) return 'free'
  return row.claim.state === 'handed-in' ? 'handed-in' : 'taken'
}

const plural = (count: number, one: string) => `${String(count)} ${one}${count === 1 ? '' : 's'}`

const styles = {
  page: css.class({ display: 'flex', flexDirection: 'column', gap: 2, paddingBlock: 2, paddingInline: 2, minWidth: 0 }),
  summary: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
  list: css.class({ display: 'flex', flexDirection: 'column', margin: 0, padding: 0, listStyle: 'none' }),
  row: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1.5,
    minHeight: '44px',
    paddingBlock: 1,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    phone: { flexWrap: 'wrap' },
  }),
  main: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, flex: '1 1 200px', minWidth: 0 }),
  title: css.class({ color: 'fg', fontSize: 'md', overflowWrap: 'anywhere' }),
  text: css.class({ color: 'fg-muted', fontSize: 'sm', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  holder: css.class({ display: 'flex', alignItems: 'center', gap: 0.75, flex: 'none', color: 'fg-muted', fontSize: 'sm' }),
  avatar: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '20px',
    height: '20px',
    borderRadius: 'full',
    backgroundColor: 'bg-muted',
    color: 'fg',
    fontSize: 'xs',
    fontWeight: 'semibold',
  }),
  done: css.class({ flex: 'none', color: 'success-ink', fontSize: 'sm' }),
  handIn: css.class({ display: 'flex', alignItems: 'center', gap: 1, flex: 'none' }),
  number: css.class({
    boxSizing: 'border-box',
    width: '88px',
    minHeight: '32px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'sm',
    backgroundColor: 'bg',
    color: 'fg',
    fontSize: 'md',
    phone: { minHeight: 'tap', fontSize: 'lg' },
  }),
  form: css.class({ display: 'flex', flexDirection: 'column', gap: 1.5, maxWidth: '420px' }),
  field: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, fontSize: 'sm', color: 'fg-muted' }),
  input: css.class({
    boxSizing: 'border-box',
    width: '100%',
    minHeight: '32px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'sm',
    backgroundColor: 'bg',
    color: 'fg',
    fontSize: 'md',
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '-1px' },
    phone: { minHeight: 'tap', fontSize: 'lg' },
  }),
  hint: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', lineHeight: 'base' }),
  /** The Workstreams entry's own words, after its title: `· 3 free`, tabular so two reads never shift the arrow. */
  entry: css.class({ color: 'fg-muted', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }),
  command: css.class({ fontFamily: 'mono', fontSize: 'sm' }),
  notice: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
  actions: css.class({ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }),
}

const SharedDef = Html.component({ name: 'SharedWork', model: SharedModel, message: SharedMessage, events: IslandEvents })

const takenOf = (model: SharedModel, item: string) => model.taken.find(each => each.item === item)

export const SharedWorkNoDeps = SharedDef.make({
  init: $ =>
    $.set({
      phase: 'reading',
      place: 'page',
      list: null,
      address: '',
      workspace: '',
      alias: '',
      link: '',
      manual: false,
      busy: true,
      error: '',
      notice: '',
      taking: '',
      intent: Intent.fresh(),
      taken: [],
      pullRequests: {},
    }).run(ReadShared.make({})),
  update: {
    GotList: ($, { list, place }) => $.evolve({ phase: 'listed', place: place ?? $.model.place, list, busy: false, error: '' }),
    // The service did not answer: a list on screen stays with the reason above it; with none, the reason and Retry.
    ListFailed: ($, { message, place }) =>
      $.model.list === null
        ? $.evolve({ phase: 'failed', place: place ?? $.model.place, busy: false, error: message })
        : $.evolve({ busy: false, error: message }),
    NotJoined: ($, { place }) => $.evolve({ phase: 'away', place: place ?? $.model.place, list: null, busy: false, error: '' }),
    PressedJoinInstead: $ => $.evolve({ phase: 'away', manual: false, error: '' }),
    TypedLink: ($, { value }) => $.evolve({ link: value, error: '' }),
    PressedJoin: $ => {
      const link = $.model.link.trim()
      if (link === '') return $.evolve({ error: 'Paste the invite link the maintainer sent you.' })
      return $.evolve({ busy: true, error: '', link: '' }).run(JoinShared.make({ link }))
    },
    JoinFailed: ($, { message }) => $.evolve({ busy: false, error: message }),
    PressedManual: $ => $.evolve({ manual: !$.model.manual, error: '' }),
    TypedAddress: ($, { value }) => $.evolve({ address: value }),
    TypedWorkspace: ($, { value }) => $.evolve({ workspace: value }),
    TypedAlias: ($, { value }) => $.evolve({ alias: value }),
    PressedConnect: $ => {
      const address = $.model.address.trim().replace(/\/+$/u, '')
      const workspace = $.model.workspace.trim()
      const alias = $.model.alias.trim()
      if (address === '' || workspace === '' || alias === '') return $.evolve({ error: 'Fill in the address, the workspace and the token reference.' })
      return $.evolve({ busy: true, error: '' }).run(ConnectShared.make({ address, workspace, alias }))
    },
    Connected: $ => $.evolve({ busy: true, error: '' }).run(ReadShared.make({})),
    ConnectFailed: ($, { message }) => $.evolve({ busy: false, error: message }),
    PressedTake: ($, { item }) =>
      $.model.taking !== '' ? $ : $.evolve({ taking: item, notice: '' }).run(TakeShared.make({ item, operation: $.model.intent })),
    TookAnswer: ($, { item, taken, notice }) =>
      $.evolve({
        taking: '',
        notice,
        // A refusal keeps the key for the same press; a granted claim makes a new one for the next.
        intent: taken === null ? $.model.intent : Intent.fresh(),
        taken: taken === null ? $.model.taken : [...$.model.taken.filter(each => each.item !== item), taken],
      }).run(ReadShared.make({})),
    TypedPullRequest: ($, { item, value }) => $.evolve({ pullRequests: { ...$.model.pullRequests, [item]: value } }),
    PressedHandIn: ($, { item }) => {
      const taken = takenOf($.model, item)
      const pullRequest = Number.parseInt($.model.pullRequests[item] ?? '', 10)
      if (taken === undefined) return $
      if (!Number.isInteger(pullRequest) || pullRequest < 1) return $.evolve({ notice: 'Type the pull request number, then Hand in.' })
      return $.evolve({ taking: item, notice: '' }).run(HandInShared.make({ item, epoch: taken.epoch, number: taken.number, pullRequest }))
    },
    HandedIn: ($, { item, notice }) =>
      $.evolve({ taking: '', notice, taken: notice === '' ? $.model.taken.filter(each => each.item !== item) : $.model.taken }).run(ReadShared.make({})),
    PressedRefresh: $ => $.evolve({ busy: true, notice: '', error: '' }).run(ReadShared.make({})),
    PressedDisconnect: $ => $.evolve({ busy: true }).run(DisconnectShared.make({})),
    Disconnected: $ => $.evolve({ phase: 'away', list: null, busy: false, taken: [], error: '', notice: '' }),
  },
  view: (h, model) => {
    // The Workstreams entry (`Shared · 3 free`): the count once joined, and nothing at all before that, so the entry
    // keeps its title alone and never offers a number nobody could act on.
    if (model.place === 'entry') {
      if (model.phase !== 'listed' || model.list === null) return h.span
      const free = model.list.items.filter(row => rowState(row) === 'free').length

      return h.span.class(styles.entry).attr('data-shared-entry', String(free)).children(`· ${String(free)} free`)
    }

    const onEnter = ({ key }: { readonly key: string }) => (key === 'Enter' ? SharedMessage.PressedConnect() : undefined)
    const input = (name: string, value: string) =>
      h.input.attr('type', 'text').attr('autocomplete', 'off').attr('spellcheck', 'false').attr(`data-shared-${name}`, '').class(styles.input).value(value)
    const error = model.error === '' ? null : h.p.attr('role', 'alert').attr('data-shared-error', '').class(inlineError).children(model.error)
    const notice = model.notice === '' ? null : h.p.attr('role', 'status').attr('data-shared-notice', '').class(styles.notice).children(model.notice)

    if (model.phase === 'reading')
      return h.div
        .class(styles.page)
        .attr('data-shared', 'reading')
        .children(PanelParts.loading(h, { label: 'Reading shared work…', rows: 4 }))

    if (model.phase === 'failed')
      return h.div
        .class(styles.page)
        .attr('data-shared', 'failed')
        .children(
          error,
          h.div.class(styles.actions).children(
            h.button
              .attr('type', 'button')
              .attr('data-shared-retry', '')
              .attr('disabled', model.busy ? '' : undefined)
              .class(classes(buttonClasses.secondarySm, phoneTargets))
              .on('click', SharedMessage.PressedRefresh())
              .children(model.busy ? 'Reading…' : 'Retry'),
            h.button
              .attr('type', 'button')
              .attr('data-shared-join-instead', '')
              .class(classes(buttonClasses.ghostSm, phoneTargets))
              .on('click', SharedMessage.PressedJoinInstead())
              .children('Join with a new invite link'),
          ),
        )

    if (model.phase === 'away' || model.list === null) {
      const manualSwitch = h.button
        .attr('type', 'button')
        .attr('data-shared-manual', model.manual ? 'link' : 'address')
        .attr('aria-expanded', model.manual ? 'true' : 'false')
        .class(classes(buttonClasses.ghostSm, phoneTargets))
        .on('click', SharedMessage.PressedManual())
        .children(model.manual ? 'Use an invite link instead' : 'Connect with an address and token instead')
      const byLink = h.div.class(styles.form).children(
        h.label.class(styles.field).children(
          'Invite link',
          // Masked like a password: the link holds the invitation, and nothing on the page shows it again.
          input('link', model.link)
            .attr('type', 'password')
            .attr('placeholder', 'Paste your invite link')
            .on('input', ({ value }) => SharedMessage.TypedLink({ value }))
            .on('keydown', ({ key }) => (key === 'Enter' ? SharedMessage.PressedJoin() : undefined)),
        ),
        h.p.class(styles.hint).children('Joining fills in the address and the workspace, and keeps the token in your secret store.'),
        error,
        h.div.class(styles.actions).children(
          h.button
            .attr('type', 'button')
            .attr('data-shared-join', '')
            .attr('disabled', model.busy ? '' : undefined)
            .class(classes(buttonClasses.primarySm, phoneTargets))
            .on('click', SharedMessage.PressedJoin())
            .children(model.busy ? 'Joining…' : 'Join'),
          manualSwitch,
        ),
      )
      const byAddress = h.div.class(styles.form).children(
        h.label.class(styles.field).children(
          'Address',
          input('address', model.address)
            .attr('type', 'url')
            .attr('placeholder', 'https://work.example.com')
            .on('input', ({ value }) => SharedMessage.TypedAddress({ value }))
            .on('keydown', onEnter),
        ),
        h.label.class(styles.field).children(
          'Workspace',
          input('workspace', model.workspace)
            .attr('placeholder', 'my-project')
            .on('input', ({ value }) => SharedMessage.TypedWorkspace({ value }))
            .on('keydown', onEnter),
        ),
        h.label.class(styles.field).children(
          'Token',
          input('alias', model.alias)
            .attr('placeholder', 'secret:SHARED_WORK')
            .on('input', ({ value }) => SharedMessage.TypedAlias({ value }))
            .on('keydown', onEnter),
        ),
        h.p
          .class(styles.hint)
          .children('Store the token first with ', h.code.class(styles.command).children('notre secrets set SHARED_WORK'), ', then name it here.'),
        error,
        h.div.class(styles.actions).children(
          h.button
            .attr('type', 'button')
            .attr('data-shared-connect', '')
            .attr('disabled', model.busy ? '' : undefined)
            .class(classes(buttonClasses.primarySm, phoneTargets))
            .on('click', SharedMessage.PressedConnect())
            .children(model.busy ? 'Connecting…' : 'Connect'),
          manualSwitch,
        ),
      )

      return h.div
        .class(styles.page)
        .attr('data-shared', 'away')
        .children(
          h.p.class(styles.hint).children('Join the shared task list a maintainer runs to take a task and hand in its pull request.'),
          model.manual ? byAddress : byLink,
        )
    }

    const list = model.list
    const free = list.items.filter(row => rowState(row) === 'free').length
    const rowView = (row: Row) => {
      const state = rowState(row)
      const mine = takenOf(model, row.id)
      const handIn = () =>
        h.span.class(styles.handIn).children(
          h.input
            .attr('type', 'text')
            .attr('inputmode', 'numeric')
            .attr('aria-label', `Pull request number for ${row.title}`)
            .attr('placeholder', 'PR #')
            .attr('data-shared-pull-request', row.id)
            .class(styles.number)
            .value(model.pullRequests[row.id] ?? '')
            .on('input', ({ value }) => SharedMessage.TypedPullRequest({ item: row.id, value })),
          h.button
            .attr('type', 'button')
            .attr('data-shared-hand-in', row.id)
            .attr('disabled', model.taking !== '' ? '' : undefined)
            .class(classes(buttonClasses.secondarySm, phoneTargets))
            .on('click', SharedMessage.PressedHandIn({ item: row.id }))
            .children(model.taking === row.id ? 'Handing in…' : 'Hand in'),
        )
      const take = () =>
        h.button
          .attr('type', 'button')
          .attr('data-shared-take', row.id)
          .attr('disabled', model.taking !== '' ? '' : undefined)
          .class(classes(buttonClasses.secondarySm, phoneTargets))
          .on('click', SharedMessage.PressedTake({ item: row.id }))
          .children(model.taking === row.id ? 'Taking…' : 'Take')
      const trailing = {
        done: () => h.span.class(styles.done).attr('data-shared-state', 'done').children('Done'),
        free: take,
        // Hand in only on a claim this page took: the service names the holder, not who is asking.
        taken: () => (mine === undefined ? null : handIn()),
        'handed-in': () => null,
      }[state]()
      const holder =
        row.claim === null || state === 'done'
          ? null
          : h.span
              .class(styles.holder)
              .attr('data-shared-holder', row.claim.holder)
              .children(
                h.span
                  .class(styles.avatar)
                  .attr('aria-hidden', 'true')
                  .children(row.avatarInitial ?? ''),
                state === 'handed-in'
                  ? `${row.claim.holder} · handed in${row.pullRequest === null ? '' : ` #${String(row.pullRequest)}`}`
                  : `${row.claim.holder} · ${timeLeft(row.claim.endsAt, list.now)}`,
              )
      return h.li
        .key(row.id)
        .class(styles.row)
        .attr('data-shared-row', row.id)
        .attr('data-shared-row-state', state)
        .children(
          h.span
            .class(styles.main)
            .children(h.span.class(styles.title).children(row.title), row.text !== '' && h.span.class(styles.text).children(row.text.split('\n')[0] ?? '')),
          holder,
          trailing,
        )
    }
    return h.div
      .class(styles.page)
      .attr('data-shared', 'listed')
      .children(
        h.div.class(styles.actions).children(
          h.p
            .class(styles.summary)
            .attr('data-shared-summary', '')
            .children(`${list.workspace} · ${plural(list.items.length, 'task')} · ${String(free)} free`),
          h.button
            .attr('type', 'button')
            .attr('data-shared-refresh', '')
            .attr('disabled', model.busy ? '' : undefined)
            .class(classes(buttonClasses.ghostSm, phoneTargets))
            .on('click', SharedMessage.PressedRefresh())
            .children(model.busy ? 'Reading…' : 'Refresh'),
        ),
        error,
        notice,
        list.items.length === 0
          ? h.p.class(styles.summary).attr('data-shared-empty', '').children('Nothing is shared yet. A maintainer shares tasks from their Workstreams.')
          : h.ul.class(styles.list).children(...list.items.map(rowView)),
        h.div
          .class(styles.actions)
          .children(
            h.button
              .attr('type', 'button')
              .attr('data-shared-disconnect', '')
              .class(classes(buttonClasses.ghostSm, phoneTargets))
              .on('click', SharedMessage.PressedDisconnect())
              .children('Disconnect'),
          ),
      )
  },
})

export const SharedWork = SharedWorkNoDeps.pipe(
  Component.provide([ReadShared.layer, ConnectShared.layer, JoinShared.layer, TakeShared.layer, HandInShared.layer, DisconnectShared.layer], { local: true }),
)

export default { component: SharedWork, events: IslandEvents } satisfies IslandModule
