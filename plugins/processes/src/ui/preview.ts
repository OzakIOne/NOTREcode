import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { KernelClient } from '@notrecode/web-plugin/client'
import { inlineError, phoneTargets, settingsNote } from '@notrecode/web-plugin/design'
import { describeError } from '@notrecode/web-plugin/errors'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { Effect, Option, Schema } from 'effect'
import { processesList, processesProbe } from '../contracts.ts'
import { PreviewAddress, type PreviewPage } from '../preview-address.ts'

/**
 * The preview panel: a small browser beside a thread for the web app it builds (owner r21 item 9), after the in-app
 * browsers of the Codex app, Claude Code desktop and Cursor, and VS Code's Simple Browser (address bar, back, forward,
 * reload, open in the system browser). It is a frame of the address, so it shows the page exactly as a person's browser
 * does, logins and hot reload included; the agent's own headless browser is `agent-browser`'s panel.
 *
 * What it does not copy from DSH's Browser tab (`<dshfiles>/plugins/@dshfiles/preview`), whose failures it was asked
 * to avoid: a refused frame there looked like a stopped server (the probe was cached and a typed address never probed),
 * so here every address is asked about (`processes.probe`) before the frame is drawn, and a refusal, a dead port or a
 * mixed-content block each say so and offer the browser tab. A `localhost` address from a page reached over the network
 * means the server's machine, not the viewer's. A reveal there retried for 20 s while the pane was missing; here the
 * address lives in the panel's own params, so a reload, a typed page command (`page.processes.preview.open`) and the
 * panel itself all read the same place.
 *
 * Its state is its params: `url`, `back`, `forward` and `width` (`desktop` or `phone`). Moving to another address writes
 * them (`IslandEvents.ParamsChanged`) and the layout mounts the panel again on them, which is what loading a page is.
 */

const Width = Schema.Literals(['desktop', 'phone'])
type Width = typeof Width.Type

const Server = Schema.Struct({ process: Schema.String, name: Schema.String, port: Schema.Int })
type Server = typeof Server.Type

const Verdict = Schema.Literals(['checking', 'open', 'refused', 'unreachable', 'mixed', 'unknown'])

/** How many addresses Back and Forward keep. */
const historyLimit = 20

export const PreviewMessage = UiSchema.TaggedEnum({
  Restored: { threadId: Schema.String, url: Schema.String, back: Schema.Array(Schema.String), forward: Schema.Array(Schema.String), width: Width },
  ServersLoaded: { servers: Schema.Array(Server) },
  ServersFailed: { message: Schema.String },
  Probed: { url: Schema.String, verdict: Verdict, detail: Schema.String, hint: Schema.optionalKey(Schema.String) },
  Typed: { value: Schema.String },
  Submitted: {},
  PickedServer: { url: Schema.String },
  WentBack: {},
  WentForward: {},
  Reloaded: {},
  FrameLoaded: {},
  ChoseWidth: { width: Width },
})

/** The page the panel is drawn in; a test or a worker has none, which reads as a loopback http page. */
const pageOf = (): PreviewPage => {
  const location = globalThis.location
  return location === undefined ? { protocol: 'http:', hostname: 'localhost', origin: 'http://localhost' } : location
}

const Strings = Schema.fromJsonString(Schema.Array(Schema.String))

/** The panel's params as the layout hands them over (text; lists as JSON), each falling back to its empty value. */
export class ReadParams extends Command.Service<ReadParams>()('preview/ReadParams', { args: {}, success: PreviewMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* IslandParams

      const list = (name: string) => Option.getOrElse(Schema.decodeUnknownOption(Strings)(params[name] ?? '[]'), () => [])
      return () =>
        Effect.succeed(
          PreviewMessage.Restored({
            threadId: params['threadId'] ?? '',
            url: params['url'] ?? '',
            back: list('back'),
            forward: list('forward'),
            width: params['width'] === 'phone' ? 'phone' : 'desktop',
          }),
        )
    }),
  )
}

/** The thread's running processes, one row per named port: the dev servers the panel offers. */
export class LoadServers extends Command.Service<LoadServers>()('preview/LoadServers', {
  args: { threadId: Schema.String },
  success: PreviewMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ threadId }) =>
        threadId === ''
          ? Effect.succeed(PreviewMessage.ServersLoaded({ servers: [] }))
          : client.invoke(processesList, { thread: threadId }).pipe(
              Effect.match({
                onSuccess: processes =>
                  PreviewMessage.ServersLoaded({
                    servers: processes
                      .filter(process => process.status === 'running')
                      .flatMap(process => Object.entries(process.ports).map(([name, port]) => ({ process: process.name, name, port })))
                      .toSorted((left, right) => left.port - right.port),
                  }),
                onFailure: error => PreviewMessage.ServersFailed({ message: `The dev servers could not be read (${describeError(error)}).` }),
              }),
            )
    }),
  )
}

/** `processes.probe` for the address about to be framed, asked from this page's origin. A failed ask frames it anyway. */
export class Probe extends Command.Service<Probe>()('preview/Probe', { args: { url: Schema.String }, success: PreviewMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ url }) =>
        client.invoke(processesProbe, { url, origin: pageOf().origin }).pipe(
          Effect.match({
            onSuccess: answer =>
              PreviewMessage.Probed({
                url,
                verdict: answer.verdict,
                detail: answer.detail,
                ...(answer.hint === undefined ? {} : { hint: answer.hint }),
              }),
            onFailure: error => PreviewMessage.Probed({ url, verdict: 'unknown', detail: describeError(error) }),
          }),
        )
    }),
  )
}

const Model = Schema.Struct({
  threadId: Schema.String,
  url: Schema.String,
  back: Schema.Array(Schema.String),
  forward: Schema.Array(Schema.String),
  width: Width,
  draft: Schema.String,
  verdict: Verdict,
  detail: Schema.String,
  /** Why an unreachable address likely answers nothing: the probe found the port on the server's loopback only. */
  hint: Schema.String,
  /** Bumped by Reload: the frame is keyed by it, so a reload is a new frame of the same address. */
  loads: Schema.Int,
  loading: Schema.Boolean,
  servers: Schema.NullOr(Schema.Array(Server)),
  error: Schema.String,
})
type Model = typeof Model.Type

const mask = (image: string) =>
  css.class({
    display: 'inline-flex',
    flex: 'none',
    width: '16px',
    height: '16px',
    backgroundColor: 'currentColor',
    maskRepeat: 'no-repeat',
    maskPosition: 'center',
    maskSize: 'contain',
    maskImage: image,
  })

const styles = {
  root: css.class({ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }),
  bar: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 0.5,
    paddingBlock: 0.5,
    paddingInline: 1,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    backgroundColor: 'bg',
  }),
  address: css.class({
    flex: '1 1 auto',
    minWidth: 0,
    height: '28px',
    paddingInline: 1,
    fontFamily: 'mono',
    fontSize: 'sm',
    color: 'fg',
    backgroundColor: 'bg-muted',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'accent', outlineOffset: '-1px' },
    phone: { height: 'tap', fontSize: 'base' },
  }),
  pressed: css.class({ backgroundColor: 'bg-hover', color: 'accent' }),
  // A phone already is the narrow width: the toggle would only take the address bar's room.
  widths: css.class({ display: 'flex', gap: 0.5, phone: { display: 'none' } }),
  stage: css.class({ position: 'relative', flex: '1 1 auto', minHeight: 0, display: 'flex', justifyContent: 'center', backgroundColor: 'bg-muted' }),
  frame: css.class({ display: 'block', width: '100%', height: '100%', borderWidth: 0, backgroundColor: 'bg' }),
  phoneFrame: css.class({
    maxWidth: '390px',
    borderInlineWidth: '1px',
    borderInlineStyle: 'solid',
    borderInlineColor: 'border',
  }),
  notice: css.class({ alignSelf: 'flex-start', display: 'flex', flexDirection: 'column', gap: 1.5, maxWidth: '520px', padding: 3 }),
  title: css.class({ margin: 0, fontSize: 'md', fontWeight: 'medium', color: 'fg' }),
  mono: css.class({ fontFamily: 'mono', overflowWrap: 'anywhere' }),
  servers: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, margin: 0, padding: 0, listStyle: 'none' }),
  server: css.class({ justifyContent: 'flex-start', gap: 1, width: '100%' }),
  port: css.class({ fontFamily: 'mono', fontSize: 'sm' }),
  owner: css.class({ color: 'fg-muted', fontSize: 'sm', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }),
  // A link is not a control `phoneTargets` reaches: it takes the 44 px target itself.
  tab: css.class({ textDecoration: 'none', phone: { minWidth: 'tap', minHeight: 'tap' } }),
  loading: css.class({ position: 'absolute', insetInline: 0, top: 0, height: '2px', backgroundColor: 'accent' }),
  backIcon: iconMasks.arrowLeft,
  forwardIcon: iconMasks.arrowRight,
  reloadIcon: mask(
    `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M21 12a9 9 0 1 1-2.64-6.36'/%3E%3Cpath d='M21 3v6h-6'/%3E%3C/svg%3E")`,
  ),
  desktopIcon: iconMasks.monitor,
  phoneIcon: mask(
    `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='6' y='2' width='12' height='20' rx='2'/%3E%3Cpath d='M11 18h2'/%3E%3C/svg%3E")`,
  ),
  tabIcon: mask(
    `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M15 3h6v6'/%3E%3Cpath d='M10 14 21 3'/%3E%3Cpath d='M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'/%3E%3C/svg%3E")`,
  ),
}

const Def = Html.component({ name: 'Preview', model: Model, message: PreviewMessage, events: IslandEvents })
type Step = Component.Step<Model, typeof PreviewMessage.Type, IslandEvents, any, any>

/** Load `url`: the check before the frame, the title the tab shows, and the params a reload restores. */
const load = ($: Step, model: Model, next: { readonly url: string; readonly back: ReadonlyArray<string>; readonly forward: ReadonlyArray<string> }): Step => {
  const blocked = PreviewAddress.blocked({ url: next.url, page: pageOf() })
  const moved = $.evolve({ ...next, draft: next.url, error: '', verdict: blocked ?? 'checking', detail: '', hint: '', loading: false })
  const persisted = moved
    .emit(IslandEvents.ParamsChanged({ params: { url: next.url, back: [...next.back], forward: [...next.forward], width: model.width } }))
    .emit(IslandEvents.TitleChanged({ title: PreviewAddress.hostOf(next.url) }))
  return blocked === undefined ? persisted.run(Probe.make({ url: next.url })) : persisted
}

export const PreviewNoDeps = Def.make({
  init: $ =>
    $.set({
      threadId: '',
      url: '',
      back: [],
      forward: [],
      width: 'desktop',
      draft: '',
      verdict: 'checking',
      detail: '',
      hint: '',
      loads: 0,
      loading: false,
      servers: null,
      error: '',
    }).run(ReadParams.make()),
  update: {
    Restored: ($, restored) => {
      const blocked = restored.url === '' ? undefined : PreviewAddress.blocked({ url: restored.url, page: pageOf() })
      const next = $.evolve({ ...restored, draft: restored.url, verdict: blocked ?? 'checking', hint: '' })
        .emit(IslandEvents.TitleChanged({ title: PreviewAddress.hostOf(restored.url) }))
        .run(LoadServers.make({ threadId: restored.threadId }))
      return restored.url === '' || blocked !== undefined ? next : next.run(Probe.make({ url: restored.url }))
    },
    ServersLoaded: ($, { servers }) => $.evolve({ servers }),
    ServersFailed: ($, { message }) => $.evolve({ servers: [], error: message }),
    // An answer for an address the panel already left is dropped.
    Probed: ($, { url, verdict, detail, hint }) =>
      url === $.model.url ? $.evolve({ verdict, detail, hint: hint ?? '', loading: verdict === 'open' || verdict === 'unknown' }) : $,
    Typed: ($, { value }) => $.evolve({ draft: value, error: '' }),
    Submitted: $ => {
      const model = $.model
      const url = PreviewAddress.reach({ input: model.draft, page: pageOf() })
      if (url === undefined) return $.evolve({ error: `${model.draft.trim() || 'An empty address'} is not a web address: type one such as localhost:5173.` })
      if (url === model.url) return $.evolve({ loads: model.loads + 1, verdict: 'checking', draft: url, hint: '' }).run(Probe.make({ url }))
      return load($, model, { url, back: model.url === '' ? model.back : [...model.back, model.url].slice(-historyLimit), forward: [] })
    },
    PickedServer: ($, { url }) => {
      const model = $.model
      return load($, model, { url, back: model.url === '' ? model.back : [...model.back, model.url].slice(-historyLimit), forward: [] })
    },
    WentBack: $ => {
      const model = $.model
      const url = model.back.at(-1)
      return url === undefined ? $ : load($, model, { url, back: model.back.slice(0, -1), forward: [model.url, ...model.forward].slice(0, historyLimit) })
    },
    WentForward: $ => {
      const model = $.model
      const [url, ...forward] = model.forward
      return url === undefined ? $ : load($, model, { url, back: [...model.back, model.url].slice(-historyLimit), forward })
    },
    Reloaded: $ => {
      const model = $.model
      if (model.url === '') return $.run(LoadServers.make({ threadId: model.threadId }))
      const blocked = PreviewAddress.blocked({ url: model.url, page: pageOf() })
      const reloaded = $.evolve({ loads: model.loads + 1, verdict: blocked ?? 'checking', detail: '', hint: '', loading: false })
      return blocked === undefined ? reloaded.run(Probe.make({ url: model.url })) : reloaded
    },
    FrameLoaded: $ => $.evolve({ loading: false }),
    ChoseWidth: ($, { width }) => ($.model.width === width ? $ : $.evolve({ width }).emit(IslandEvents.ParamsChanged({ params: { width } }))),
  },
  view: (h, model) => {
    const page = pageOf()
    const iconButton = (options: {
      readonly label: string
      readonly icon: string
      readonly action: string
      readonly disabled: boolean
      readonly press: typeof PreviewMessage.Type
    }) =>
      Button(h, { props: { type: 'button', disabled: options.disabled }, onPress: options.press })
        .attr('aria-label', options.label)
        .attr('data-tip', options.label)
        .attr('data-preview-action', options.action)
        .class(buttonClasses.iconSm)
        .children(h.span.class(options.icon).attr('aria-hidden', 'true'))
    const widthButton = (width: Width, label: string, icon: string) =>
      Button(h, { props: { type: 'button' }, onPress: PreviewMessage.ChoseWidth({ width }) })
        .attr('aria-label', label)
        .attr('aria-pressed', String(model.width === width))
        .attr('data-tip', label)
        .attr('data-preview-width', width)
        // One class call: a second `.class` replaces the first, which left the toggle at the bare button's 25 px.
        .class(buttonClasses.iconSm, model.width === width ? styles.pressed : '')
        .children(h.span.class(icon).attr('aria-hidden', 'true'))
    const tabLink = (label: string, primary: boolean) =>
      h.a
        .attr('href', model.url)
        .attr('target', '_blank')
        .attr('rel', 'noopener noreferrer')
        .attr('data-preview-open-tab', model.url)
        .class(primary ? buttonClasses.primarySm : buttonClasses.secondarySm, styles.tab)
        .children(label)
    const serverList = () =>
      model.servers === null || model.servers.length === 0
        ? []
        : h.ul
            .attr('aria-label', 'Dev servers')
            .class(styles.servers)
            .children(
              ...model.servers.map(server => {
                const url = PreviewAddress.serverUrl({ port: server.port, page })
                return h.li.key(`${server.process}:${server.name}`).children(
                  Button(h, { props: { type: 'button' }, onPress: PreviewMessage.PickedServer({ url }) })
                    .attr('data-preview-server', String(server.port))
                    .class(buttonClasses.ghostSm, styles.server)
                    .children(h.span.class(styles.port).children(`:${server.port}`), h.span.class(styles.owner).children(`${server.name} · ${server.process}`)),
                )
              }),
            )
    const notice = (state: string) =>
      h.div
        .attr('data-preview-notice', state)
        .attr('role', state === 'checking' ? 'status' : 'alert')
        .class(styles.notice)
    const heading = (title: string) => h.p.class(styles.title).children(title)
    const stage = () => {
      if (model.url === '')
        return notice('empty').children(
          heading(model.servers !== null && model.servers.length > 0 ? 'Open a dev server' : 'No dev server runs in this thread'),
          model.servers !== null && model.servers.length > 0
            ? serverList()
            : h.p
                .class(settingsNote)
                .children('Type an address above, or start one in this thread: ', h.code.children('notre processes start web "pnpm dev"'), '.'),
        )
      switch (model.verdict) {
        case 'checking':
          return notice('checking').children(heading('Checking the address'), h.p.class(settingsNote, styles.mono).children(model.url))
        case 'refused':
          return notice('refused').children(
            heading(`${PreviewAddress.hostOf(model.url)} does not allow being shown inside another page`),
            h.p.class(settingsNote, styles.mono).children(model.detail),
            h.div.class(styles.actions).children(tabLink('Open in a new tab', true)),
          )
        case 'mixed':
          return notice('mixed').children(
            heading('This page is https and the address is http'),
            h.p.class(settingsNote).children('The browser blocks an http page inside an https one. Open it in a tab, or serve the dev server over https.'),
            h.div.class(styles.actions).children(tabLink('Open in a new tab', true)),
          )
        case 'unreachable':
          return notice('unreachable').children(
            heading(`Nothing answers at ${PreviewAddress.hostOf(model.url)}`),
            h.p
              .class(settingsNote)
              .children(
                model.hint !== ''
                  ? model.hint
                  : PreviewAddress.hostOf(model.url).startsWith('localhost') || page.hostname === 'localhost'
                    ? 'The dev server stopped or listens on another port. Start it again, then reload.'
                    : 'The dev server stopped, or listens only on localhost: start it on every interface (vite --host 0.0.0.0), then reload.',
              ),
            h.div.class(styles.actions).children(
              Button(h, { props: { type: 'button' }, onPress: PreviewMessage.Reloaded() })
                .attr('data-preview-action', 'retry')
                .class(buttonClasses.secondarySm)
                .children('Reload'),
            ),
            serverList(),
          )
        default:
          return [
            model.loading ? h.div.attr('data-preview-loading', '').attr('aria-hidden', 'true').class(styles.loading) : null,
            h.iframe
              .key(`${model.url}#${model.loads}`)
              .attr('data-preview-frame', model.url)
              .attr('aria-label', `Preview of ${model.url}`)
              .attr('src', model.url)
              .attr('referrerpolicy', 'no-referrer')
              .attr(
                'sandbox',
                PreviewAddress.sameOrigin({ url: model.url, page })
                  ? 'allow-scripts allow-forms allow-popups allow-modals allow-downloads'
                  : 'allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads',
              )
              .class(styles.frame, model.width === 'phone' ? styles.phoneFrame : '')
              .on('load', () => PreviewMessage.FrameLoaded()),
          ]
      }
    }
    return h.section
      .attr('id', 'preview')
      .attr('data-preview-state', model.url === '' ? 'empty' : model.verdict)
      .attr('data-preview-width-now', model.width)
      .class(styles.root, phoneTargets)
      .children(
        h.form
          .attr('role', 'toolbar')
          .attr('aria-label', 'Preview')
          .class(styles.bar)
          .on('submit', () => PreviewMessage.Submitted(), { preventDefault: true })
          .children(
            iconButton({ label: 'Back', icon: styles.backIcon, action: 'back', disabled: model.back.length === 0, press: PreviewMessage.WentBack() }),
            iconButton({
              label: 'Forward',
              icon: styles.forwardIcon,
              action: 'forward',
              disabled: model.forward.length === 0,
              press: PreviewMessage.WentForward(),
            }),
            iconButton({ label: 'Reload', icon: styles.reloadIcon, action: 'reload', disabled: false, press: PreviewMessage.Reloaded() }),
            h.input
              .attr('id', 'preview-address')
              .attr('type', 'text')
              .attr('inputmode', 'url')
              .attr('autocomplete', 'off')
              .attr('autocapitalize', 'off')
              .attr('spellcheck', 'false')
              .attr('aria-label', 'Address')
              .attr('placeholder', 'localhost:5173')
              .attr('list', 'preview-servers')
              .class(styles.address)
              .value(model.draft)
              .on('input', ({ value }) => PreviewMessage.Typed({ value })),
            h.datalist.attr('id', 'preview-servers').children(
              ...(model.servers ?? []).map(server =>
                h.option
                  .key(`${server.process}:${server.name}`)
                  .attr('value', PreviewAddress.serverUrl({ port: server.port, page }))
                  .children(`${server.name} · ${server.process}`),
              ),
            ),
            h.span
              .attr('role', 'group')
              .attr('aria-label', 'Width')
              .class(styles.widths)
              .children(widthButton('desktop', 'Desktop width', styles.desktopIcon), widthButton('phone', 'Phone width (390 px)', styles.phoneIcon)),
            model.url === ''
              ? []
              : h.a
                  .attr('href', model.url)
                  .attr('target', '_blank')
                  .attr('rel', 'noopener noreferrer')
                  .attr('aria-label', 'Open in a new tab')
                  .attr('data-tip', 'Open in a new tab')
                  .attr('data-preview-action', 'open-tab')
                  .class(buttonClasses.iconSm, styles.tab)
                  .children(h.span.class(styles.tabIcon).attr('aria-hidden', 'true')),
          ),
        model.error === '' ? [] : h.p.attr('data-preview-error', '').attr('role', 'alert').class(inlineError, styles.notice).children(model.error),
        h.div.class(styles.stage).children(stage()),
      )
  },
})

/** The panel on Effect UI: its reads take this instance's params and thread (`local`), never a sibling panel's. */
export const Preview = PreviewNoDeps.pipe(Component.provide([ReadParams.layer, LoadServers.layer, Probe.layer], { local: true }))

export default { component: Preview, events: IslandEvents } satisfies IslandModule
