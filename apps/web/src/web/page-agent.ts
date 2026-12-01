import { toolsSurface } from '@maocode/mcp/contracts'
import { type ModelContextTool, type PageCall, WebMcpBridge } from '@maocode/webmcp/bridge'
import { PageReads } from '@maocode/webmcp/reads'
import { type PageTool, polyfillKey, type TabDispatch, type TabResult, webmcpPage, webmcpTab } from '@maocode/webmcp/contracts'
import { Clock, Deferred, Duration, Effect, Queue, Schema, Stream } from 'effect'
import { KernelClient } from './kernel-client.ts'
import type { ShellRegistry } from './shell/shell-layout.ts'
import type { ShellMessage, ShellMessages, ShellModel } from './shell/shell-model.ts'
import { shellPageActions } from './page-actions.ts'
import { pageActions } from './shell-actions.ts'
import { describeError } from './errors.ts'
import { WebCommands } from './ui-control/commands.ts'
import { makeWebUiPage, type WebUiBinding } from './ui-control/controller.ts'

/** What `page.state` reports: what the user sees, never drafts, tokens or message bodies. */
const stateOf = (model: ShellModel, renderRevision: number, registry: ShellRegistry) => {
  const layout = model.panels.layout
  const current = model.threads[model.currentPanel]
  return {
    /**
     * Monotonic renders seen: every Model change moves it, so a caller can wait for the next one instead of sleeping.
     * It is not the frame's `revision`, which counts the commands the controller applied.
     */
    renderRevision,
    connection: model.status,
    thread: { panel: model.currentPanel, threadId: current?.threadView.threadId ?? '' },
    overlays: { palette: model.palette.open, picker: model.picker.open, settings: model.settings.isOpen, sidebar: model.sidebarOpen },
    layout: {
      focusedGroup: layout.active,
      // Which menu is open (`menu:<group>`, `tabs:<group>`, `tabs:phone`) and whether the phone layout is the one showing.
      menu: model.panels.menu,
      phone: model.panels.phone,
      maximized: layout.maximized,
      floating: layout.floating.map(floating => floating.group),
      groups: Object.values(layout.groups)
        .slice(0, 32)
        .map(group => ({
          id: group.id,
          active: group.active,
          panels: group.panels.slice(0, 32).flatMap(id => {
            const panel = layout.panels[id]
            return panel === undefined ? [] : [{ id, kind: panel.kind }]
          }),
        })),
    },
    kinds: registry
      .kinds()
      .slice(0, 128)
      .map(kind => ({ id: kind.id, title: kind.title, multiple: kind.multiple ?? true })),
    plugins: model.enabledPlugins.slice(0, 128),
  }
}

/**
 * One render frame: the browser's paint clock is the event completion waits on, never a guessed sleep. A runtime
 * without animation frames (a test) falls back on Effect's clock, which the TestClock can drive.
 */
const nextFrame = (): Effect.Effect<void> =>
  'requestAnimationFrame' in globalThis
    ? Effect.promise(() => new Promise<void>(resolve => globalThis.requestAnimationFrame(() => resolve())))
    : Effect.sleep(Duration.millis(16))

/**
 * The page has applied a dispatch once its Model changed and the browser painted the new tree. A dispatch that changes
 * nothing (closing a closed palette) settles after thirty frames, half a second.
 */
const applied = (options: { readonly model: () => ShellModel; readonly before: ShellModel }) =>
  Effect.gen(function* () {
    let changed = false
    for (let frame = 0; frame < 30 && !changed; frame++) {
      yield* nextFrame()
      changed = options.model() !== options.before
    }
    if (changed) {
      yield* nextFrame()
      yield* nextFrame()
    }
  })

const diagnosticContext = Effect.gen(function* () {
  if (globalThis.localStorage?.getItem(polyfillKey) !== 'mcp-b') return undefined
  const native = WebMcpBridge.findModelContext()
  if (native !== undefined) return native
  yield* Effect.promise(() => import('@maocode/webmcp/polyfill').then(module => module.installPolyfill()))
  return WebMcpBridge.findModelContext()
})

/** A refusal an agent reads: what happened, and the next step its call can take. */
const refusal = (message: string): TabResult => ({ _tag: 'Refused', message })

/**
 * A page tool whose own code threw. `execute` answers a Promise (the WebMCP draft's shape), so a rejection there is the
 * page's failure: it becomes a refusal the agent can act on, never a defect that ends the pairing.
 */
class PageToolFailed extends Schema.TaggedError<PageToolFailed>()('PageToolFailed', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/**
 * One registered page tool, called: its own answer, bounded and labelled, or -- when its code threw -- a refusal that says
 * what the page did and what to do next.
 */
export const callPageTool = (options: { readonly tool: ModelContextTool; readonly input: Schema.Json }): Effect.Effect<TabResult> =>
  Effect.tryPromise({
    try: () => options.tool.execute(options.input),
    catch: cause =>
      new PageToolFailed({
        message: `\`${options.tool.name}\` failed in the page: ${describeError(cause)}`,
        hint: 'Call it again once the page has finished loading; if it keeps failing, reload the page so its tools come from the current build.',
      }),
  }).pipe(
    Effect.map(answer => {
      const text = answer.content.map(part => part.text).join('\n')
      if (answer.isError === true) return refusal(text.slice(0, 2048))
      if (text.length > 65_536) return refusal('The page output exceeds the WebMCP response limit.')
      if (answer.structuredContent === undefined) return { _tag: 'Called' as const, text }
      return { _tag: 'Called' as const, text, structuredContent: answer.structuredContent }
    }),
    Effect.catchTag('PageToolFailed', failed => Effect.succeed(refusal(`${failed.message} ${failed.hint}`))),
  )

/** `PageTool` with its optional fields writable, so the summary is filled in a step at a time. */
type MutablePageTool = { -readonly [K in keyof PageTool]: PageTool[K] }

const json = Schema.is(Schema.Json)
const summarize = (tool: ReturnType<typeof WebMcpBridge.stateTool>): PageTool => {
  const summary: MutablePageTool = {
    name: tool.name,
    description: tool.description,
    readOnly: tool.annotations?.readOnlyHint === true,
    consequential: tool.annotations?.consequentialHint === true,
  }
  if (tool.title !== undefined) summary.title = tool.title
  if (json(tool.inputSchema)) summary.inputSchema = tool.inputSchema
  return summary
}

export const pageAgent = (options: {
  readonly messages: ShellMessages
  readonly model: () => ShellModel
  /** The page's registry, whose kinds `page.state` lists. */
  readonly registry: ShellRegistry
}): Stream.Stream<ShellMessage, never, KernelClient> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const origin = globalThis.location.origin
      const opened = yield* client.invoke(webmcpTab, { _tag: 'Open', origin })
      if (opened._tag !== 'Opened') return Stream.make(options.messages.WebMcpPairEnded({ error: 'Could not pair this tab. Try again.' }))
      const pairing = opened.pairing
      yield* Effect.addFinalizer(() => client.invoke(webmcpTab, { _tag: 'Close', pairing }).pipe(Effect.timeout('2 seconds'), Effect.result, Effect.asVoid))
      const context = yield* diagnosticContext
      const diagnostics = context === undefined ? undefined : WebMcpBridge.makeRegistry(context)
      if (diagnostics !== undefined) yield* Effect.addFinalizer(() => diagnostics.clear)
      const dispatched = yield* Queue.unbounded<ShellMessage>()
      const current = () => options.model().webmcpPairing?.id === pairing && options.model().status === 'connected'
      let renderRevision = 0
      /** What `page.wait` calls wait on: each gate opens on the first render past its own `after`. */
      const pending = new Set<{ readonly after: number; readonly gate: Deferred.Deferred<void> }>()
      /**
       * The render revision: every Model change — a page action, a server push, a kernel answer — counts once. The
       * watcher below calls this on each frame, and a dispatch calls it before answering, so an answer's render
       * revision already includes the update it caused and `page.wait` can catch what lands later.
       */
      let seen = options.model()
      const note = Effect.gen(function* () {
        const now = options.model()
        if (now === seen) return
        seen = now
        renderRevision += 1
        yield* Effect.forEach([...pending], entry => (renderRevision > entry.after ? Deferred.succeed(entry.gate, undefined) : Effect.void), {
          discard: true,
        })
      })
      /**
       * `page.wait`: resolves on the render past `after`, or when Effect's bounded clock passes with none. The
       * gate and the bound are Effect's own, so a canceled pairing cancels the wait.
       */
      const wait = (input: { readonly after: number; readonly timeoutMs: number }) =>
        Effect.runPromise(
          Effect.gen(function* () {
            if (renderRevision > input.after) return { waited: true, renderRevision }
            const gate = yield* Deferred.make<void>()
            const entry = { after: input.after, gate }
            pending.add(entry)
            yield* Deferred.await(gate).pipe(
              Effect.timeoutOption(Duration.millis(input.timeoutMs)),
              Effect.ensuring(Effect.sync(() => void pending.delete(entry))),
            )
            return { waited: renderRevision > input.after, renderRevision }
          }),
        )
      const dispatch = (messages: ReadonlyArray<ShellMessage>) =>
        Effect.suspend(() => {
          if (!current()) return Effect.void
          const before = options.model()
          return Queue.offerAll(dispatched, messages).pipe(Effect.andThen(applied({ model: options.model, before })), Effect.andThen(note))
        })
      /**
       * The page as a controller: an agent's `page.<name>` call and a person's click take the same path through it. One
       * page per pairing, built here rather than per call, so this tab's calls are one log and one revision.
       */
      const binding: WebUiBinding = { model: options.model, url: () => globalThis.location.href, dispatch }
      const page = yield* makeWebUiPage({
        commands: () => WebCommands.of(pageActions),
        action: name => pageActions.find(candidate => candidate.name === name),
        messages: options.messages,
      })
      /**
       * What an agent reads: the page's summary, and the typed frame (`UiSnapshot`) the page last published -- place,
       * overlays, focus, rows, `composerLength` and the revision a command moved to, never the text on screen.
       */
      const state = () => ({ ...stateOf(options.model(), renderRevision, options.registry), frame: page.frame(binding) })
      const call: PageCall<ShellMessage> = {
        dispatch,
        state,
        /** A catalogue command runs through the page, so an agent's call decodes, checks and settles as a click's. */
        command: ({ id, input }) =>
          page.run({ binding, id, input, caller: { _tag: 'agent', name: 'webmcp' } }).pipe(
            Effect.mapError(refused => `${refused.message} ${refused.hint}`),
            Effect.asVoid,
          ),
      }
      const reads = { document: () => globalThis.document, state, renderRevision: () => renderRevision, wait }
      const actionTools = [
        WebMcpBridge.stateTool(call.state),
        // A shell action is a typed command and calls the controller; the layout's own actions run their Messages.
        ...shellPageActions(options.messages, options.model).map(action => {
          const command = action.command
          return WebMcpBridge.pageTool(command === undefined ? { action, page: call } : { action, page: call, command })
        }),
      ]
      const pageReads = PageReads.readTools(reads)
      /** What the tab registers now: page actions and `page.state` under the page actions policy, the reads under their own. */
      const registered = (access: { readonly pageActions: boolean; readonly reads: boolean }) => [
        ...(access.pageActions ? actionTools : []),
        ...(access.reads ? pageReads : []),
      ]
      const run = (dispatch: TabDispatch): Effect.Effect<TabResult, unknown> =>
        Effect.gen(function* () {
          if (!current()) return refusal('The browser session changed or the user revoked pairing.')
          const access = yield* client.invoke(webmcpPage, { origin })
          if (!current() || !access.allowed || (yield* Clock.currentTimeMillis) >= opened.expiresAt)
            return refusal('Pairing is no longer authorized. Pair the tab again.')
          if (dispatch._tag === 'Check') return access.operations ? { _tag: 'Checked' } : refusal('Kernel operations are off for this tab.')
          if (dispatch._tag === 'List') {
            const view = [...new Set(Object.values(options.model().panels.layout.panels).map(panel => panel.kind))]
            const listed = access.operations ? (yield* client.invoke(toolsSurface, { channel: 'webmcp', surface: access.surface, view })).tools : []
            const local = registered(access)
            const catalog = listed.map(tool =>
              WebMcpBridge.operationTool({ tool, kernel: { invoke: () => Effect.die('Diagnostic WebMCP callbacks cannot invoke the kernel') } }),
            )
            if (diagnostics !== undefined) yield* diagnostics.sync([...local, ...catalog])
            return {
              _tag: 'Listed',
              tools: [...local, ...catalog]
                .slice(0, 512)
                .map(summarize)
                .filter(tool => JSON.stringify(tool).length < 16_384),
            }
          }
          if (!access.pageActions && !access.reads) return refusal('Page actions and page reads are off for this tab.')
          const tool = registered(access).find(tool => tool.name === dispatch.tool)
          if (tool === undefined) return refusal('This action is not available to automation. Use its in-page control, or list the paired tools again.')
          const result = yield* callPageTool({ tool, input: dispatch.input })
          if (!current()) return refusal('Pairing ended while the page was responding.')
          return result
        })
      const poll = Effect.gen(function* () {
        const offer = yield* client.invoke(webmcpTab, { _tag: 'Poll', pairing })
        if (offer._tag !== 'Offered') return
        const claim = yield* client.invoke(webmcpTab, { _tag: 'Claim', pairing, ticket: offer.ticket })
        if (claim._tag !== 'Claimed') return
        const result = yield* run(claim.dispatch)
        yield* client.invoke(webmcpTab, { _tag: 'Finish', pairing, ticket: offer.ticket, result })
      })
      const remaining = Math.max(0, opened.expiresAt - (yield* Clock.currentTimeMillis))
      const untilExpired = poll.pipe(Effect.forever, Effect.timeout(Duration.millis(remaining)))
      const work = Stream.fromEffect(untilExpired).pipe(Stream.drain)
      /** The render clock: a Model change bumps the render revision whether a page action, a server push or a reply caused it. */
      const watchRenders = Effect.forever(nextFrame().pipe(Effect.andThen(note), Effect.ignore)).pipe(Effect.timeout(Duration.millis(remaining)))
      return Stream.concat(
        Stream.make(options.messages.WebMcpPaired({ id: pairing, origin, participant: opened.participant })),
        Stream.merge(Stream.fromQueue(dispatched), Stream.merge(Stream.fromEffect(watchRenders).pipe(Stream.drain), work)),
      )
    }).pipe(
      Effect.catch(() =>
        Effect.succeed(Stream.make(options.messages.WebMcpPairEnded({ error: 'Could not pair this tab. Check WebMCP permissions and try again.' }))),
      ),
    ),
  ).pipe(Stream.catch(() => Stream.make(options.messages.WebMcpPairEnded({ error: 'Tab pairing ended. Pair again to reconnect.' }))))
