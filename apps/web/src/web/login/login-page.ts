import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { BrowserHost, Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { Effect, Option, Schema, Stream } from 'effect'
import { copyText } from '@maocode/web-plugin/clipboard'
import { inlineError, phoneTargets } from '../design/common.ts'
import { css } from '../design/css.ts'
import { buttonClasses } from '../ui/button-classes.ts'
import { LoginLink } from './link-fragment.ts'
import { type AccessStatus, AccessStatus as AccessStatusSchema, LoginSession } from './session.ts'

/**
 * The sign-in screen of a served page, an Effect UI island of its own (`effect-ui/island.ts` shows the same mount): the
 * page has no transport yet, so it is the one view that reads nothing from the kernel. A one-use code from
 * `mao web login` becomes a browser session here, or the visitor asks the owner for access and the page polls until the
 * owner approves it, then reloads into the app once the session is saved.
 *
 * Three ways in show it: no session yet (`signin`), a session the server refused (`expired`), and a server whose
 * `server.expose` lacks the `@ui` group the page needs (`exposure`) — the last one names the exact command that fixes it.
 * When the UI operations are unserved because the plugin serving them is turned off (`plugin-off`), it names
 * `mao plugins enable <plugin>` instead.
 */
const LoginMode = Schema.Literals(['signin', 'expired', 'exposure', 'plugin-off'])

const LoginProps = Schema.Struct({
  mode: LoginMode,
  /** What went wrong before this screen appeared: a refused code, or the server's answer to the session. */
  error: Schema.optionalKey(Schema.String),
  hint: Schema.optionalKey(Schema.String),
  /** `plugin-off`: the turned-off plugin that serves the UI operations. */
  plugin: Schema.optionalKey(Schema.String),
})
type LoginProps = typeof LoginProps.Type

const RequestOutcome = Schema.Literals(['idle', 'waiting', 'denied', 'expired', 'used', 'failed'])
type RequestOutcome = typeof RequestOutcome.Type

const Model = Schema.Struct({
  code: Schema.String,
  name: Schema.String,
  error: Schema.String,
  hint: Schema.String,
  /** The browser's own request id, kept in this tab's session storage while the owner decides. */
  requestId: Schema.String,
  matchCode: Schema.String,
  host: Schema.String,
  expiresAt: Schema.Int,
  /** What the owner runs on the server (`mao approve <match code>`, never a path); empty until it answers. */
  approveCommand: Schema.String,
  /** The server runs on a non-default home: say so in words, since this unauthenticated page never shows the path. */
  otherHome: Schema.Boolean,
  copied: Schema.Boolean,
  outcome: RequestOutcome,
})
type Model = typeof Model.Type

const Message = UiSchema.TaggedEnum({
  TypedCode: { value: Schema.String },
  TypedName: { value: Schema.String },
  Submitted: {},
  /** A login link opened in this tab while it shows this screen: only its fragment changed, so the page did not reload. */
  LinkOpened: { code: Schema.String },
  PressedRequest: {},
  Requested: {
    requestId: Schema.String,
    matchCode: Schema.String,
    host: Schema.String,
    expiresAt: Schema.Int,
    approveCommand: Schema.String,
    otherHome: Schema.Boolean,
  },
  PressedCopy: {},
  CopyDone: { copied: Schema.Boolean },
  RequestFailed: { message: Schema.String, hint: Schema.String },
  Cancelled: {},
  Polled: { status: AccessStatusSchema },
  PollFailed: { message: Schema.String, hint: Schema.String },
  SignedIn: {},
  Failed: { message: Schema.String, hint: Schema.String },
})
type Message = typeof Message.Type

const freshLinkHint = 'Run `mao web login` for a fresh link: a link works once, for ten minutes.'

/**
 * A pasted code, or a whole link pasted as text: the fragment carries the code, and a link with a query before it still
 * ends at `#login=` (`?thread=…#login=…`).
 */
const codeOf = (text: string): string => {
  const marker = '#login='
  const at = text.indexOf(marker)
  return (at === -1 ? text : text.slice(at + marker.length)).trim()
}

const submit = (code: string) =>
  code === ''
    ? Effect.succeed(Message.Failed({ message: 'enter the code from the link', hint: freshLinkHint }))
    : LoginSession.signIn(code).pipe(
        Effect.tap(() => Effect.sync(() => globalThis.location.reload())),
        Effect.match({ onSuccess: () => Message.SignedIn(), onFailure: failure => Message.Failed({ message: failure.message, hint: failure.hint }) }),
      )

class SubmitCode extends Command.Service<SubmitCode>()('login/SubmitCode', {
  args: { code: Schema.String },
  success: Message,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(Effect.succeed(({ code }: { readonly code: string }) => submit(code)))
}

/** One request, then the subscription polls it: the id stays in this tab and never appears on any owner screen. */
const requestAccess = (name: string) =>
  LoginSession.request(name).pipe(
    Effect.tap(created => Effect.sync(() => LoginSession.rememberRequest(created))),
    Effect.match({
      onSuccess: (created): Message => Message.Requested(created),
      onFailure: failure => Message.RequestFailed({ message: failure.message, hint: failure.hint }),
    }),
  )

class RequestAccessCommand extends Command.Service<RequestAccessCommand>()('login/RequestAccess', {
  args: { name: Schema.String },
  success: Message,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(Effect.succeed(({ name }: { readonly name: string }) => requestAccess(name)))
}

/** The approved session is saved, then the page reloads and probes it exactly like a redeemed link. */
class AdoptSession extends Command.Service<AdoptSession>()('login/AdoptSession', {
  args: {
    token: Schema.String,
    /** Optional: an approved request from a server that answers no session id still signs the page in. */
    sessionId: Schema.optionalKey(Schema.String),
    participant: Schema.Struct({ id: Schema.String, kind: Schema.String }),
    expiresAt: Schema.Int,
  },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(
      (session: {
        readonly token: string
        readonly sessionId?: string | undefined
        readonly participant: { readonly id: string; readonly kind: string }
        readonly expiresAt: number
      }) =>
        Effect.sync(() => {
          LoginSession.forgetRequest()
          LoginSession.adopt(session)
          globalThis.location.reload()
          return Message.SignedIn()
        }),
    ),
  )
}

class CopyCommand extends Command.Service<CopyCommand>()('login/CopyCommand', {
  args: { text: Schema.String },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ text }: { readonly text: string }) => copyText(text).pipe(Effect.map(copied => Message.CopyDone({ copied })))),
  )
}

/** A polled answer, decoded once at this boundary; an unreadable one asks the browser to reload. */
const polled = (status: AccessStatus): Message => Message.Polled({ status })

const styles = {
  page: css.class({
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    maxWidth: '26rem',
    marginInline: 'auto',
    paddingBlock: 6,
    paddingInline: 3,
    color: 'fg',
    backgroundColor: 'bg',
    phone: { paddingBlock: 4, paddingInline: 2 },
  }),
  title: css.class({ margin: 0, fontSize: 'lg', fontWeight: 'semibold' }),
  lead: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
  command: css.class({
    margin: 0,
    paddingBlock: 1,
    paddingInline: 1.5,
    borderRadius: 'md',
    backgroundColor: 'bg-hover',
    fontFamily: 'mono',
    fontSize: 'sm',
    overflowX: 'auto',
    whiteSpace: 'pre',
  }),
  commandRow: css.class({ display: 'flex', alignItems: 'center', gap: 1, alignSelf: 'stretch' }),
  // A long NOTRECODE_HOME or a phone width wraps the command instead of hiding its tail behind a scroll.
  commandText: css.class({ flex: '1', minWidth: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }),
  field: css.class({ display: 'flex', flexDirection: 'column', gap: 1 }),
  label: css.class({ color: 'fg-muted', fontSize: 'xs', fontWeight: 'medium' }),
  input: css.class({
    boxSizing: 'border-box',
    width: '100%',
    height: '36px',
    paddingInline: 1.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'none',
    fontSize: 'md',
    _focus: { borderColor: 'accent' },
    phone: { height: '44px' },
  }),
  request: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    paddingBlock: 1.5,
    paddingInline: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
  }),
  match: css.class({
    margin: 0,
    fontFamily: 'mono',
    fontSize: 'lg',
    fontWeight: 'semibold',
    letterSpacing: 'open',
    overflowWrap: 'anywhere',
  }),
  waiting: css.class({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 1,
    paddingBlock: 1.5,
    paddingInline: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'accent',
    borderRadius: 'lg',
    backgroundColor: 'bg-hover',
  }),
  or: css.class({ display: 'flex', alignItems: 'center', gap: 1, color: 'fg-muted', fontSize: 'xs' }),
  rule: css.class({ flex: '1', borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' }),
}

const command = (h: Html.H<Message>, text: string) => h.pre.class(styles.command).children(h.el('code', text))

const exposureHint = (h: Html.H<Message>) =>
  h.div
    .class(styles.field)
    .children(
      h.p.class(styles.lead).children('The server does not serve the UI operations the page calls. Add "@ui" to server.expose:'),
      command(h, `mao config set server.expose '["@default","@ui"]'`),
      h.p.class(styles.lead).children('Then reload this page.'),
    )

const pluginOffHint = (h: Html.H<Message>, plugin: string) =>
  h.div
    .attr('id', 'login-plugin-off')
    .class(styles.field)
    .children(
      h.p.class(styles.lead).children(`The web UI needs the ${plugin} plugin, which is turned off. Turn it back on:`),
      command(h, `mao plugins enable ${plugin}`),
      h.p.class(styles.lead).children('Then reload this page.'),
    )

const LoginDef = Html.component({ name: 'Login', props: LoginProps, model: Model, message: Message })

/** The sign-in island. It is mounted in place of the app, so it owns `#app` until a session exists. */
const Login = LoginDef.make({
  init: () =>
    Option.match(LoginSession.keptRequest(), {
      onNone: () => ({
        code: '',
        name: '',
        error: '',
        hint: '',
        requestId: '',
        matchCode: '',
        host: '',
        expiresAt: 0,
        approveCommand: '',
        otherHome: false,
        copied: false,
        outcome: 'idle' as const,
      }),
      onSome: kept => ({
        code: '',
        name: '',
        error: '',
        hint: '',
        requestId: kept.requestId,
        matchCode: kept.matchCode,
        host: kept.host,
        expiresAt: kept.expiresAt,
        approveCommand: kept.approveCommand ?? '',
        otherHome: kept.otherHome ?? false,
        copied: false,
        outcome: 'waiting' as const,
      }),
    }),
  update: ($, message) =>
    Message.match(message, {
      TypedCode: ({ value }) => $.evolve({ code: value, error: '', hint: '' }),
      TypedName: ({ value }) => $.evolve({ name: value }),
      Submitted: () => $.run(SubmitCode.make({ code: codeOf($.model.code) })),
      LinkOpened: ({ code }) => $.evolve({ code: '', error: '', hint: '' }).run(SubmitCode.make({ code })),
      PressedRequest: () => $.run(RequestAccessCommand.make({ name: $.model.name })),
      Requested: ({ requestId, matchCode, host, expiresAt, approveCommand, otherHome }) =>
        $.evolve({
          requestId,
          matchCode,
          host,
          expiresAt,
          approveCommand,
          otherHome,
          copied: false,
          outcome: 'waiting' as const,
          error: '',
          hint: '',
        }),
      PressedCopy: () => $.run(CopyCommand.make({ text: $.model.approveCommand })),
      CopyDone: ({ copied }) =>
        copied ? $.evolve({ copied: true }) : $.evolve({ error: 'The clipboard is unavailable here.', hint: 'Select the command and copy it by hand.' }),
      RequestFailed: ({ message, hint }) => $.evolve({ outcome: 'failed' as const, error: message, hint }),
      Cancelled: () => {
        LoginSession.forgetRequest()
        return $.evolve({
          requestId: '',
          matchCode: '',
          host: '',
          expiresAt: 0,
          approveCommand: '',
          otherHome: false,
          copied: false,
          outcome: 'idle' as const,
          error: '',
          hint: '',
        })
      },
      Polled: ({ status }) => {
        if (status._tag === 'Pending')
          return $.evolve({
            matchCode: status.matchCode,
            host: status.host,
            expiresAt: status.expiresAt,
            approveCommand: status.approveCommand,
            otherHome: status.otherHome,
          })
        if (status._tag === 'Approved')
          return $.evolve({ outcome: 'waiting' as const }).run(
            AdoptSession.make(
              status.sessionId === undefined
                ? { token: status.token, participant: status.participant, expiresAt: status.expiresAt }
                : { token: status.token, sessionId: status.sessionId, participant: status.participant, expiresAt: status.expiresAt },
            ),
          )
        LoginSession.forgetRequest()
        if (status._tag === 'Denied')
          return $.evolve({
            outcome: 'denied' as const,
            requestId: '',
            error: 'The owner refused this request.',
            hint: 'Sign in with a link instead: ask the owner for `mao web login`, or request access again.',
          })
        if (status._tag === 'Expired')
          return $.evolve({
            outcome: 'expired' as const,
            requestId: '',
            error: 'This request expired before the owner approved it.',
            hint: 'Request access again, or sign in with a link from `mao web login`.',
          })
        return $.evolve({
          outcome: 'used' as const,
          requestId: '',
          error: 'This request already signed a browser in.',
          hint: 'Reload the page; if it is still signed out, request access again.',
        })
      },
      PollFailed: ({ message, hint }) => $.evolve({ outcome: 'failed' as const, error: message, hint }),
      SignedIn: () => $.evolve({ error: '' }),
      Failed: ({ message: error, hint }) => $.evolve({ error, hint }),
    }),
  subscriptions: ({ model }) => [
    Subscription.make('login-link', 'hashchange', () =>
      LoginLink.opened({ target: globalThis, page: LoginLink.current() }).pipe(Stream.map(code => Message.LinkOpened({ code }))),
    ),
    model.outcome === 'waiting' && model.requestId !== ''
      ? Subscription.make('access-request', model.requestId, requestId =>
          Stream.tick('2 seconds').pipe(
            Stream.mapEffect(() =>
              LoginSession.poll(requestId).pipe(
                Effect.match({
                  onSuccess: status => polled(status),
                  onFailure: failure => Message.PollFailed({ message: failure.message, hint: failure.hint }),
                }),
              ),
            ),
          ),
        )
      : false,
  ],
  view: (h, model) => {
    const error = model.error === '' ? (h.props.error ?? '') : model.error
    const hint = model.hint === '' ? (h.props.hint ?? '') : model.hint
    const waiting = model.outcome === 'waiting'
    const requestLabel = model.outcome === 'idle' ? 'Request access' : 'Request access again'
    // Neither a code nor an access request helps while the server serves no UI: those two screens say what does.
    const signingIn = h.props.mode !== 'exposure' && h.props.mode !== 'plugin-off'
    return h.div
      .attr('id', 'login')
      .class(`${phoneTargets} ${styles.page}`)
      .children(
        h.h1.class(styles.title).children('Sign in to NOTREcode'),
        h.p.attr('id', 'login-host').class(styles.lead).children(globalThis.location.host),
        h.props.mode === 'expired' && h.p.class(styles.lead).children('This session ended. Sign in again.'),
        h.props.mode === 'exposure' && exposureHint(h),
        h.props.mode === 'plugin-off' && pluginOffHint(h, h.props.plugin ?? 'docklayout'),
        signingIn &&
          waiting &&
          h.div
            .attr('id', 'login-waiting')
            .attr('data-access-request', model.requestId)
            .class(styles.waiting)
            .children(
              h.p.class(styles.lead).children(`Waiting for the owner to approve on ${model.host}.`),
              h.p.class(styles.match).attr('data-access-match', model.matchCode).children(model.matchCode),
              h.p.class(styles.lead).children('Compare this code where the owner sees it, then approve it on the server:'),
              model.approveCommand !== '' &&
                h.div.class(styles.commandRow).children(
                  h.pre.attr('id', 'login-approve-command').class(`${styles.command} ${styles.commandText}`).children(h.el('code', model.approveCommand)),
                  Button(h, { props: { type: 'button' }, onPress: Message.PressedCopy() })
                    .attr('id', 'login-copy-command')
                    .attr('aria-label', 'Copy the approve command')
                    .class(buttonClasses.secondarySm)
                    .children(model.copied ? 'Copied' : 'Copy'),
                ),
              // The owner may sit at another machine that paired this server: the page names that form with its own match
              // code, and never an alias it cannot know (QA remote #5: `mao approve <code>` failed with no `mao serve`).
              h.p
                .attr('id', 'login-paired-approve')
                .class(styles.lead)
                .children(
                  'On a paired installation, use ',
                  h.el('code', `mao approve ${model.matchCode} --server <name>`),
                  '. ',
                  h.el('code', 'mao servers list'),
                  ' shows the names.',
                ),
              model.approveCommand !== '' &&
                model.otherHome &&
                h.p
                  .attr('id', 'login-other-home')
                  .class(styles.lead)
                  .children('This server uses its own NOTREcode home: run the command as the user and home that run this server.'),
              Button(h, { props: { type: 'button' }, onPress: Message.Cancelled() })
                .attr('id', 'login-cancel')
                .class(buttonClasses.secondarySm)
                .children('Ask for a link instead'),
            ),
        signingIn &&
          !waiting &&
          h.div.class(styles.request).children(
            h.div.class(styles.field).children(
              h.label.attr('for', 'login-name').class(styles.label).children('Your name (optional)'),
              h.input
                .attr('id', 'login-name')
                .attr('type', 'text')
                .attr('maxlength', '40')
                .attr('autocomplete', 'name')
                .class(styles.input)
                .value(model.name)
                .on('input', ({ value }) => Message.TypedName({ value })),
            ),
            Button(h, { props: { type: 'button' }, onPress: Message.PressedRequest() })
              .attr('id', 'login-request')
              .class(buttonClasses.primary)
              .children(requestLabel),
          ),
        signingIn &&
          !waiting &&
          h.div.class(styles.or).children(h.span.class(styles.rule), h.span.children('or sign in with a link'), h.span.class(styles.rule)),
        signingIn &&
          !waiting &&
          h.div.class(styles.field).children(
            h.label.attr('for', 'login-code').class(styles.label).children('Login link or code'),
            h.input
              .attr('id', 'login-code')
              .attr('type', 'text')
              .attr('autocomplete', 'one-time-code')
              .class(styles.input)
              .value(model.code)
              .on('input', ({ value }) => Message.TypedCode({ value })),
          ),
        signingIn &&
          !waiting &&
          Button(h, { props: { type: 'button' }, onPress: Message.Submitted() })
            .attr('id', 'login-submit')
            .class(buttonClasses.secondary)
            .children('Sign in'),
        error === '' ? h.p.attr('id', 'login-error') : h.p.attrs({ id: 'login-error', role: 'alert' }).class(inlineError).children(`${error} — ${hint}`),
      )
  },
}).pipe(
  Component.provide(SubmitCode.layer),
  Component.provide(RequestAccessCommand.layer),
  Component.provide(AdoptSession.layer),
  Component.provide(CopyCommand.layer),
)

/** Mounts the sign-in screen in place of the app; it owns `#app` until a session exists and the page reloads. */
export const mountLogin = (props: LoginProps): void => {
  const container = document.getElementById('app')
  if (container === null) throw new Error('the page has no #app element; restore index.html.')
  // The mount's Scope is the page's: its finalizers unmount the root, so the fiber must outlive the first render.
  Effect.runFork(
    Effect.scoped(
      Effect.gen(function* () {
        yield* BrowserHost.mountEffect(Login, props, container, { head: false })
        yield* Effect.never
      }),
    ),
  )
}
