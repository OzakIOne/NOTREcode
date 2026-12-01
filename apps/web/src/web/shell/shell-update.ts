import { Command, Component } from '@effect/ui'
import type { Registry } from '@maocode/docklayout/ui/body'
import { LayoutMessage } from '@maocode/docklayout/ui/model'
import { layoutCommands, makeLayoutPart } from '@maocode/docklayout/ui/update'
import { Effect, Layer, Schema } from 'effect'
import { EmptyActions } from '../empty-actions.ts'
import { promptInstall } from '../install.ts'
import type { ShellAction } from '../shell-actions.ts'
import { type PaletteCommand, pageCommandId } from '../ui-control/palette-command.ts'
import type { WebUiPage } from '../ui-control/controller.ts'
import type * as PageCommands from '../ui-control/run-command.ts'
import { PageUrl, type PageUrlState } from '../url-state.ts'
import { Palette, paletteInitial } from '../views/palette.ts'
import { Picker, pickerInitial } from '../views/picker.ts'
import { ChromeParts, type IslandHostMessage, type ThreadListMessage } from './chrome-parts.ts'
import { railToOffer, readRailOffered, RememberRailOffered } from './rail-offers.ts'
import { SettingsSectionsMessage, SettingsSectionsPart } from './settings-sections-part.ts'
import { type ShellBodyRequirements, ShellLayout, shellKinds } from './shell-layout.ts'
import { ShellMessage, type ShellModel } from './shell-model.ts'
import { ShellRead } from './shell-read.ts'
import { ThemePart } from './theme-part.ts'
import { showThread, type ThreadPanelMessage, type ThreadPanelOut, ThreadPanelPart } from './thread/thread-panel-part.ts'

/**
 * The Effect UI shell root's update (`plans/work/effect-ui-phase4.md` §6), translated from `main.ts`: every message
 * branch, the thread panels matched to the layout, the URL the page follows, Settings, the palette and the picker. Each
 * child's Commands are wrapped into the shell's own messages; the kernel Commands are services the root provides.
 */

/** The key the per-thread agent choices use for a thread that does not exist yet. */
const newThreadChoiceKey = 'new'

/** What every shell Command needs, provided once by the root: the page's connection and the layout's store. */
export const shellCommands = Layer.mergeAll(ThreadPanelPart.layer, ThemePart.layer, ChromeParts.layer, layoutCommands)

type ShellServices = Layer.Success<typeof shellCommands>
type ShellCommand = Command.Command<ShellMessage | Component.Noop, ShellServices>

export interface ShellStep {
  readonly model: ShellModel
  readonly commands: ReadonlyArray<ShellCommand>
}

/** The shell actions and the controller that runs them by command id (`ui-control/run-command.ts`), as one chunk. */
interface LoadedShellActions {
  readonly actions: ReadonlyArray<ShellAction>
  readonly commands: typeof PageCommands
}

/** The shell actions' chunk, loaded once and read synchronously by the update after the first load. */
export interface ShellActions {
  readonly load: Effect.Effect<ReadonlyArray<ShellAction>>
  readonly loaded: () => LoadedShellActions | undefined
}

export const makeShellActions = (load: Effect.Effect<ReadonlyArray<ShellAction>>): ShellActions => {
  let cached: LoadedShellActions | undefined
  return {
    load: Effect.suspend(() =>
      cached === undefined
        ? Effect.all({ actions: load, commands: Effect.promise(() => import('../ui-control/run-command.ts')) }).pipe(
            Effect.tap(loaded =>
              Effect.sync(() => {
                cached = loaded
              }),
            ),
            Effect.map(loaded => loaded.actions),
          )
        : Effect.succeed(cached.actions),
    ),
    loaded: () => cached,
  }
}

/** A child's Commands as the shell's: a Command that tells nothing stays one. */
const lifted = <A, R>(commands: ReadonlyArray<Command.Command<A | Component.Noop, R>>, wrap: (message: A) => ShellMessage) =>
  commands.map(command => Command.map(command, message => (Component.isNoop(message) ? message : wrap(message))))

const step = (model: ShellModel, commands: ReadonlyArray<ShellCommand> = []): ShellStep => ({ model, commands })

const PromptInstall = Command.make('PromptInstall', { args: {} }, () => Effect.map(promptInstall, outcome => ShellMessage.AnsweredInstall({ outcome })))

const toPanels = (message: LayoutMessage) => ShellMessage.GotPanelsMessage({ message })

/** Opens a shared draft's panel (the `draft` kind the drafts plugin's UI registers), or focuses it when open. */
const OpenDraftPanel = Command.make('OpenDraftPanel', { args: { draftId: Schema.String, title: Schema.String } }, ({ draftId, title }) =>
  Effect.succeed(toPanels(LayoutMessage.OpenedPanel({ kind: 'draft', params: { draftId, title }, title }))),
)

/** A thread tab to open: the new-thread page or a thread, in the focused tab (`replace`) or a given one (`panel`). */
interface ThreadPanelOpening {
  kind: string
  params: { threadId: string }
  replace: boolean
  title?: string
  panel?: string
}

const openingOf = (request: { readonly threadId: string; readonly title: string; readonly newTab: boolean; readonly panel: string }) => {
  const opened: ThreadPanelOpening = { kind: shellKinds.thread, params: { threadId: request.threadId }, replace: !request.newTab }
  if (request.title !== '') opened.title = request.title
  if (request.panel !== '') opened.panel = request.panel
  return opened
}

const OpenThreadPanel = Command.make(
  'OpenThreadPanel',
  { args: { threadId: Schema.String, title: Schema.String, replace: Schema.Boolean, panel: Schema.String } },
  ({ threadId, title, replace, panel }) => Effect.succeed(toPanels(LayoutMessage.OpenedPanel(openingOf({ threadId, title, newTab: !replace, panel })))),
)

/** Settings reads its sections when it opens, not at boot: an open always shows fresh values. */
const LoadSettings = Command.make('LoadSettings', { args: {} }, () => Effect.succeed(ShellMessage.GotConfigMessage({ message: { _tag: 'Load' } })))
const LoadPluginManager = Command.make('LoadPluginManager', { args: {} }, () =>
  Effect.succeed(ShellMessage.GotPluginManagerMessage({ message: { _tag: 'Load' } })),
)

/** Closes one tab (its group keeps its other tabs, and the layout's own rule picks the next one). */
const CloseThreadTab = Command.make('CloseThreadTab', { args: { panel: Schema.String } }, ({ panel }) =>
  Effect.succeed(toPanels(LayoutMessage.ClosedTab({ panel }))),
)

/** Shows the tab a URL names when that tab is not a thread: the browser's Back and Forward land on it as it is. */
const FollowUrlPanel = Command.make('FollowUrlPanel', { args: { panel: Schema.String } }, ({ panel }) =>
  Effect.succeed(toPanels(LayoutMessage.ActivatedTab({ panel }))),
)

/** Opens the panel an island asked for: the shell is the only place that knows the layout. */
const OpenedIslandPanel = Command.make(
  'OpenedIslandPanel',
  { args: { kind: Schema.String, params: Schema.Record(Schema.String, Schema.Json) } },
  ({ kind, params }) => Effect.succeed(toPanels(LayoutMessage.OpenedPanel({ kind, params }))),
)

/** Settings as a panel (one at most): opened from the dialog's "Open as tab", focused when it is already a tab. */
const OpenSettingsPanel = Command.make('OpenSettingsPanel', { args: {} }, () =>
  Effect.succeed(toPanels(LayoutMessage.OpenedPanel({ kind: shellKinds.settings, params: {} }))),
)

/** The Settings list's filter, as the address bar names it: the shell hands it the child's own message. */
const SettingsSectionsFiltered = Command.make('SettingsSectionsFiltered', { args: { query: Schema.String } }, ({ query }) =>
  Effect.succeed(ShellMessage.GotSettingsSectionsMessage({ message: SettingsSectionsMessage.UrlState({ value: query }) })),
)

const MoveFocus = Command.make('MoveFocus', { args: { selector: Schema.String } }, ({ selector }) =>
  Effect.sync(() => {
    const element = document.querySelector(selector)
    if (element instanceof HTMLElement) element.focus()
    return ShellMessage.MovedFocus()
  }),
)

/**
 * Gives the focus back where the palette took it from: the control that opened it while it is still mounted (the person
 * changed their mind, nothing ran), else the current thread's composer. Both are selectors the shell already draws, so a
 * panel that went away leaves the caret in the thread the chrome acts on rather than on the page's body.
 */
const ReturnFocus = Command.make('ReturnFocus', { args: { launcher: Schema.String, fallback: Schema.String } }, ({ launcher, fallback }) =>
  Effect.sync(() => {
    const opened = launcher === '' ? null : document.getElementById(launcher)
    const element = opened ?? document.querySelector(fallback)
    if (element instanceof HTMLElement) element.focus()
    return ShellMessage.MovedFocus()
  }),
)

const loadingSettings = (): ReadonlyArray<ShellCommand> => [LoadSettings.make({}), LoadPluginManager.make({})]

/**
 * Opens Settings and reads its sections: the dialog, or the Settings tab when it is one already (VS Code's settings
 * editor: a dialog first, "Open as tab" from there).
 */
const openSettings = (model: ShellModel): ShellStep => {
  if (Object.values(model.panels.layout.panels).some(panel => panel.kind === shellKinds.settings))
    return step(model, [OpenSettingsPanel.make({}), ...loadingSettings()])
  return step({ ...model, settings: { ...model.settings, isOpen: true }, settingsShown: true }, loadingSettings())
}

const closeSettings = (model: ShellModel): ShellModel => ({ ...model, settings: { ...model.settings, isOpen: false } })

/** Shows a thread in the focused thread tab (`''` is the new-thread page); an unused new-thread model choice is dropped. */
const openThreadFrom = (model: ShellModel, threadId: string, title: string): ShellModel => {
  const { [newThreadChoiceKey]: _discarded, ...choices } = model.agentChoices
  return {
    ...model,
    sidebarOpen: false,
    threadPanelRequest: { threadId, title, newTab: false, panel: '' },
    palette: paletteInitial,
    paletteRequest: null,
    picker: pickerInitial,
    agentChoices: choices,
  }
}

const focusComposer = (model: ShellModel) => MoveFocus.make({ selector: ShellRead.inCurrent(model, '#message-draft') })
const focusChip = (model: ShellModel) => MoveFocus.make({ selector: ShellRead.inCurrent(model, '#model-chip') })

/** Cancel or Escape: the focus goes back to the control the palette was opened from, and only then to the composer. */
const closePalette = (model: ShellModel): ShellStep =>
  step({ ...model, palette: paletteInitial, paletteFocus: '' }, [
    ReturnFocus.make({ launcher: model.paletteFocus, fallback: ShellRead.inCurrent(model, '#message-draft') }),
  ])

/** Opens the palette over the page, remembering what had the focus: `from` is that control's id (`''` for a command). */
const openPalette = (model: ShellModel, from: string): ShellModel => ({
  ...model,
  picker: pickerInitial,
  palette: Palette.seeded(model.palette, {}),
  paletteFocus: from,
})

/** What a thread panel asked the shell for (`main.ts`'s `onOut` for `threads`). */
const threadPanelAsked = (model: ShellModel, out: ThreadPanelOut, key: string): ShellModel => {
  switch (out._tag) {
    case 'OpenDraft':
      return { ...model, draftPanelRequest: { draftId: out.draftId, title: out.title } }
    case 'PaletteAsked':
      // The composer asked for it: closing goes back to what the person types in.
      return openPalette(model, '')
    case 'Open':
      return {
        ...model,
        threadPanelRequest: { threadId: out.threadId, title: out.title, newTab: false, panel: key },
        runFollow: out.runId === '' ? model.runFollow : { ...model.runFollow, [out.threadId]: out.runId },
      }
    case 'Created': {
      // The panel created its thread: its tab follows, and the new-thread page's model choice moves to the thread.
      const request = { threadId: out.threadId, title: out.title, newTab: false, panel: key }
      const choice = model.agentChoices[newThreadChoiceKey]
      if (choice === undefined) return { ...model, threadPanelRequest: request }
      const { [newThreadChoiceKey]: _draft, ...rest } = model.agentChoices
      return { ...model, threadPanelRequest: request, agentChoices: { ...rest, [out.threadId]: choice } }
    }
  }
}

/** What the thread list told the shell (`main.ts`'s `onOut` for `threadList`). */
const threadListAsked = (model: ShellModel, message: ThreadListMessage): ShellModel => {
  // An archived thread's tab closes (QA #13): it is read-only now, so an open tab would only offer dead actions.
  if (message._tag === 'Archived') return { ...model, closedThread: message.threadId }
  const threadId = message._tag === 'Selected' ? message.threadId : ''
  const title = message._tag === 'Selected' ? message.title : ''
  const { [newThreadChoiceKey]: _draft, ...choices } = model.agentChoices
  return {
    ...model,
    threadPanelRequest: { threadId, title, newTab: message._tag === 'Selected' && message.newTab, panel: '' },
    sidebarOpen: false,
    agentChoices: choices,
  }
}

const toThreads = (key: string) => (message: ThreadPanelMessage) => ShellMessage.GotThreadsMessage({ key, message })

export interface ShellUpdateOptions {
  readonly registry: Registry<ShellBodyRequirements>
  readonly shellActions: ShellActions
}

export const makeShellUpdate = (options: ShellUpdateOptions) => {
  const layout = makeLayoutPart({ registry: options.registry, defaultDocument: ShellLayout.defaultDocument, upgrade: ShellLayout.upgrade })

  /**
   * The page's one controller, built by the first command that needs it and kept for this page's lifetime (web-6): every
   * row, key and `page.*` call then writes one log and moves one revision. Made in the actions' chunk, so the catalogue
   * stays out of the entry chunk.
   */
  let page: WebUiPage | undefined
  const webUi = (loaded: LoadedShellActions): WebUiPage => (page ??= loaded.commands.PageController.make(loaded.actions))

  /**
   * Matches the live thread panels to the layout's thread tabs: a new tab gets a panel, a closed one loses it, and a
   * tab retargeted to another thread shows that thread. The focused thread tab becomes the one the chrome acts on.
   */
  const syncThreads = (model: ShellModel): ShellStep => {
    const panels = ShellRead.threadPanelsOf(model.panels.layout)
    const open = new Set(panels.map(panel => panel.id))
    const threads = Object.fromEntries(Object.entries(model.threads).filter(([key]) => open.has(key)))
    const commands: Array<ShellCommand> = []
    for (const panel of panels) {
      const threadId = ShellLayout.threadOf(panel)
      const thread = { threadId, title: ShellRead.panelTitle(model, panel) ?? '', choice: model.agentChoices[threadId], runId: model.runFollow[threadId] ?? '' }
      const item = threads[panel.id]
      if (item === undefined) {
        const opened = ThreadPanelPart.init()
        threads[panel.id] = showThread(opened.model, thread)
        commands.push(...lifted(opened.commands, toThreads(panel.id)))
      } else if (model.threadSync[panel.id] !== threadId && item.threadView.threadId !== threadId) threads[panel.id] = showThread(item, thread)
    }
    const focused = ShellRead.focusedPanel(model.panels.layout)
    const currentPanel = focused?.kind === shellKinds.thread ? focused.id : open.has(model.currentPanel) ? model.currentPanel : (panels[0]?.id ?? '')
    return step(
      { ...model, threads, threadSync: Object.fromEntries(panels.map(panel => [panel.id, ShellLayout.threadOf(panel)])), currentPanel, runFollow: {} },
      commands,
    )
  }

  /**
   * A URL the browser landed on (Back, Forward, a pasted link, a reload) becomes the page's state: the focused thread
   * and panel through the layout, the Settings section through its dialog or its tab. Nothing here writes the URL back.
   */
  const appliedUrl = (previous: ShellModel, state: PageUrlState): ShellStep => {
    const model = { ...previous, backlog: { ...previous.backlog, open: state.board } }
    const shown = ShellRead.focusedUrlState(model)
    const named = state.panel === '' ? undefined : model.panels.layout.panels[state.panel]
    const commands: Array<ShellCommand> = []
    // A tab of another kind is shown where it is; a panel id this device has no tab for falls back to the kind the
    // link carries, or leaves the view alone when this layout has no panel of that kind either.
    const kindred =
      named ?? (state.thread === '' && state.view !== '' ? Object.values(model.panels.layout.panels).find(panel => panel.kind === state.view) : undefined)
    const differs = shown.thread !== state.thread || shown.panel !== state.panel
    const namesThread = state.thread !== '' || shown.thread !== '' || named !== undefined
    if (kindred !== undefined && kindred.kind !== shellKinds.thread) {
      if (shown.panel !== kindred.id) commands.push(FollowUrlPanel.make({ panel: kindred.id }))
    } else if (differs && namesThread) commands.push(OpenThreadPanel.make({ threadId: state.thread, title: '', replace: true, panel: state.panel }))
    if (state.settings === '') {
      if (!ShellRead.settingsShowing(model)) return step({ ...model, settingsTab: 'general' }, commands)
      return step({ ...closeSettings(model), settingsTab: 'general' }, commands)
    }
    if (!ShellRead.settingsShowing(model)) {
      const opened = openSettings({ ...model, settingsTab: state.settings })
      return step(opened.model, [...commands, SettingsSectionsFiltered.make({ query: state.settingsQ }), ...opened.commands])
    }
    return step({ ...model, settingsTab: state.settings }, [...commands, SettingsSectionsFiltered.make({ query: state.settingsQ })])
  }

  const applied = (done: ShellStep, message: ShellMessage): ShellStep => {
    const next = update(done.model, message)
    return step(next.model, [...done.commands, ...next.commands])
  }

  /**
   * A plugin's panel kind that asked for a place in the left rail (`PanelKind.rail`) gets one tab per device: the offer
   * lands at the end of the rail's tabs, is written to storage and remembered in the Model, so the person closing it
   * keeps it closed and the next visit offers nothing.
   */
  const railOffers = (model: ShellModel): ShellStep => {
    const offer = railToOffer({
      kinds: options.registry.kinds(),
      open: Object.values(model.panels.layout.panels).map(panel => panel.kind),
      offered: model.railOffered,
    })
    if (offer.length === 0) return step(model)
    let done = step({ ...model, railOffered: [...model.railOffered, ...offer] })
    for (const kind of offer) {
      const group = done.model.panels.layout.docks?.left.group ?? null
      const index = group === null ? 0 : (done.model.panels.layout.groups[group]?.panels.length ?? 0)
      done = applied(
        done,
        ShellMessage.GotPanelsMessage({ message: LayoutMessage.OpenedPanel({ kind, params: {}, to: { _tag: 'Dock', side: 'left', index } }) }),
      )
    }
    return step(done.model, [...done.commands, RememberRailOffered.make({ kinds: done.model.railOffered })])
  }

  /**
   * A palette row's or a key's command, run the way a WebMCP call is (golden rule 12): the page's controller decodes its
   * input, checks its authority and precondition and sends the Messages a click sends, which go through this update in
   * order. A row and the `page.*` tool that stands for it take one path; a refusal reopens the palette with its next step.
   * Every step is synchronous once the actions' chunk is here, so the run settles inside this update.
   */
  const ranCommand = (model: ShellModel, command: PaletteCommand, loaded: LoadedShellActions): ShellStep => {
    let done = step(model)
    const error = loaded.commands.runPageCommand({
      page: webUi(loaded),
      command,
      model: () => done.model,
      dispatch: messages => {
        done = messages.reduce(applied, done)
      },
    })
    return applied(done, ShellMessage.FinishedPageRun({ error }))
  }

  /** The command waiting on the actions' chunk runs once it is here. */
  const ranPage = (model: ShellModel, loaded: LoadedShellActions): ShellStep =>
    model.pageRun === null ? step(model) : ranCommand(model, model.pageRun, loaded)

  /** A command now when the actions' chunk is here, or once it arrives (`page-run` loads it). */
  const runCommand = (model: ShellModel, command: PaletteCommand): ShellStep => {
    const loaded = options.shellActions.loaded()
    return loaded === undefined ? step({ ...model, pageRun: command }) : ranCommand(model, command, loaded)
  }

  /** Before the actions' chunk arrives (the first moments after boot), the keys answer as the frame would bind them. */
  const pressedEarly = (model: ShellModel, keys: string, from: string): ShellStep => {
    if (keys === 'Mod+K') return model.palette.open ? closePalette(model) : step(openPalette(model, from))
    return update(model, model.palette.open || model.picker.open ? ShellMessage.DismissedOverlays() : ShellMessage.ClosedSidebar())
  }

  /**
   * ⌘K and Escape run the command `WebCommands.keys` binds them to on this frame, as a WebMCP driver would. `from` is the
   * control that had the focus: a palette the key opened gives it back on close, as before the key was a command.
   */
  const pressedKey = (model: ShellModel, keys: string, from: string): ShellStep => {
    const loaded = options.shellActions.loaded()
    if (loaded === undefined) return pressedEarly(model, keys, from)
    const command = loaded.commands.keyCommand({ model, keys })
    if (command === undefined) return step(model)
    const ran = ranCommand(model, command, loaded)
    return ran.model.palette.open && !model.palette.open ? step({ ...ran.model, paletteFocus: from }, ran.commands) : ran
  }

  const update = (model: ShellModel, message: ShellMessage): ShellStep => {
    switch (message._tag) {
      case 'ReceivedStatus':
        return message.status === 'connected'
          ? step({ ...model, status: message.status })
          : step({ ...model, status: message.status, webmcpRequested: false, webmcpPairing: null })
      case 'ReceivedThreadTitles':
        return step({ ...model, threadTitles: message.threads })
      // The browser landed on another URL: Back, Forward, a reload, a link. The page follows the address bar.
      case 'ChangedUrl':
        return appliedUrl(model, PageUrl.decode(message.search))
      case 'RequestedUrl':
        return message.external ? step(model) : appliedUrl(model, PageUrl.decode(message.search))
      case 'WebMcpPairRequested':
        return step({ ...model, webmcpRequested: true, webmcpError: '', webmcpHidden: false, webmcpMenuOpen: false })
      case 'WebMcpPaired':
        return step(model.webmcpRequested ? { ...model, webmcpPairing: { id: message.id, origin: message.origin, participant: message.participant } } : model)
      case 'WebMcpPairEnded':
        return step({ ...model, webmcpRequested: false, webmcpPairing: null, webmcpError: message.error, webmcpHidden: false, webmcpMenuOpen: false })
      case 'WebMcpHid':
        return step({ ...model, webmcpHidden: true, webmcpMenuOpen: false })
      case 'WebMcpShown':
        return step({ ...model, webmcpHidden: false, webmcpMenuOpen: false })
      case 'WebMcpMenuToggled':
        return step({ ...model, webmcpMenuOpen: !model.webmcpMenuOpen })
      case 'ToggledSidebar':
        return step({ ...model, sidebarOpen: !model.sidebarOpen }, [
          MoveFocus.make({ selector: model.sidebarOpen ? '#open-sidebar' : '#sidebar button, #new-thread' }),
        ])
      case 'ClosedSidebar':
        return model.sidebarOpen ? step({ ...model, sidebarOpen: false }, [MoveFocus.make({ selector: '#open-sidebar' })]) : step(model)
      case 'MovedFocus':
        return step(model)
      case 'LoadedPluginUi': {
        const loaded = { ...model, enabledPlugins: message.enabled, pluginsLoaded: true }
        return railOffers(loaded)
      }
      case 'RequestedThreadPanel':
        return step({ ...model, threadPanelRequest: null }, [
          OpenThreadPanel.make({
            threadId: message.request.threadId,
            title: message.request.title,
            replace: !message.request.newTab,
            panel: message.request.panel,
          }),
        ])
      case 'ClosedThreadTab': {
        const panel = Object.values(model.panels.layout.panels).find(
          candidate => candidate.kind === shellKinds.thread && ShellLayout.threadOf(candidate) === message.thread,
        )
        return step({ ...model, closedThread: null }, panel === undefined ? [] : [CloseThreadTab.make({ panel: panel.id })])
      }
      case 'SyncedThreadPanels':
        return syncThreads(model)
      case 'RequestedDraftPanel':
        return step({ ...model, draftPanelRequest: null }, [OpenDraftPanel.make(message.request)])
      case 'ChangedInstall':
        return step({ ...model, installable: message.event === 'available' })
      case 'PressedInstall':
        return step({ ...model, installable: false }, [PromptInstall.make({})])
      case 'AnsweredInstall':
        return step({ ...model, installable: message.outcome === 'unavailable' ? false : model.installable })
      case 'OpenedNotificationInbox':
        return step({ ...model, sidebarOpen: false }, [OpenedIslandPanel.make({ kind: 'notification-inbox', params: {} })])
      case 'OpenedSettings':
        return openSettings({ ...model, sidebarOpen: false })
      case 'OpenedSettingsTab':
        return step(closeSettings(model), [OpenSettingsPanel.make({}), ...loadingSettings()])
      case 'ToggledSettingsSize':
        return step({ ...model, settingsExpanded: !model.settingsExpanded })
      case 'ToggledPicker':
        return model.picker.open
          ? step({ ...model, picker: pickerInitial }, [focusChip(model)])
          : step({ ...model, picker: { ...pickerInitial, open: true, loading: true } })
      case 'ClosedPicker':
        return step({ ...model, picker: pickerInitial }, [focusChip(model)])
      case 'PickerTyped':
        return step({ ...model, picker: { ...model.picker, query: message.value, active: '' } })
      case 'PickerMoved':
        return step({ ...model, picker: { ...model.picker, active: message.key } })
      case 'PickerCatalog':
        return step({ ...model, picker: { ...model.picker, agents: message.agents, models: message.models, loading: false, error: '' } })
      case 'PickerFailed':
        return step({ ...model, picker: { ...model.picker, loading: false, error: message.message } })
      case 'PickerRan': {
        const row = Picker.rows(model.picker).find(candidate => candidate.key === message.key)
        if (row === undefined || !row.available) return step(model)
        const item = ShellRead.currentThread(model)
        const picked = Picker.choiceOfRow(row, item?.threadView.agent.id ?? '')
        const choice = { id: picked.agentId, model: picked.model }
        const threadId = item?.threadView.threadId ?? ''
        const choiceKey = threadId === '' ? newThreadChoiceKey : threadId
        const threads =
          item === undefined ? model.threads : { ...model.threads, [model.currentPanel]: { ...item, threadView: { ...item.threadView, agent: choice } } }
        return step({ ...model, picker: pickerInitial, threads, agentChoices: { ...model.agentChoices, [choiceKey]: choice } }, [focusChip(model)])
      }
      case 'OpenedPalette':
        return step(model.palette.open ? model : openPalette(model, message.from))
      case 'ClosedPalette':
        return closePalette(model)
      case 'PressedShortcut':
        return pressedKey(model, message.keys, message.from)
      case 'DismissedOverlays':
        if (model.palette.open) return closePalette(model)
        return model.picker.open ? step({ ...model, picker: pickerInitial }, [focusChip(model)]) : step(model)
      // A command typed into the palette (`page.palette.open`): the body mounts again with the query as its seed.
      case 'PaletteTyped':
        return step({ ...model, palette: Palette.seeded(model.palette, { query: message.value }) })
      case 'PaletteAnswered':
        return step({ ...model, palette: paletteInitial, paletteRequest: null }, [focusComposer(model)])
      // A refused approval, rejection, interrupt or resume reopens the palette with the reason.
      case 'PaletteFailed':
        return step({ ...model, palette: Palette.seeded(model.palette, { error: message.message }), paletteRequest: null })
      // A palette open before the chunk arrived lists the actions now; a palette row's action waiting on it runs.
      case 'LoadedShellActions': {
        const listed = { ...model, palette: { ...model.palette } }
        const loaded = options.shellActions.loaded()
        return loaded === undefined ? step(listed) : ranPage(listed, loaded)
      }
      case 'FinishedPageRun':
        return step({ ...model, pageRun: null, palette: message.error === '' ? model.palette : Palette.seeded(model.palette, { error: message.error }) })
      case 'PaletteRan':
        return paletteRan(model, message.action)
      // A palette row names the command it runs; the palette makes way for what it asked for.
      case 'PaletteCommandRan': {
        const ran = runCommand({ ...model, palette: paletteInitial, picker: pickerInitial }, message.command)
        return ran.model.palette.open ? ran : step(ran.model, [...ran.commands, focusComposer(model)])
      }
      case 'GotThreadsMessage': {
        const item = model.threads[message.key]
        if (item === undefined) return step(model)
        const next = ThreadPanelPart.update(item, message.message)
        const threads = { ...model.threads, [message.key]: next.model }
        const asked = next.model.outbox === null ? { ...model, threads } : threadPanelAsked({ ...model, threads }, next.model.outbox, message.key)
        return step(asked, lifted(next.commands, toThreads(message.key)))
      }
      case 'GotThreadListMessage':
        return step(threadListAsked(model, message.message))
      case 'GotConfigMessage':
      case 'GotAccountsMessage':
      case 'GotHarnessesMessage':
        return step(model)
      case 'GotPluginManagerMessage':
        return step({ ...model, pluginManager: ChromeParts.pluginManagerUpdate(model.pluginManager, message.message) })
      case 'GotSettingsMessage':
        return step({
          ...model,
          settings: { ...model.settings, isOpen: message.message._tag === 'RequestedOpen' },
          settingsShown: model.settingsShown || message.message._tag === 'RequestedOpen',
        })
      // Its empty list's "Install a plugin" opens the manager's Install form, which sits in the same Settings tab.
      case 'GotPluginsMessage':
        return step(EmptyActions.openPluginInstall(model))
      case 'GotOnboardingMessage':
        return step({ ...model, onboarding: ChromeParts.onboardingUpdate(model.onboarding, message.message) })
      case 'GotShortcutsMessage':
        return step({ ...model, shortcuts: ChromeParts.shortcutsUpdate(model.shortcuts, message.message) })
      // Their empty tables' "Start a thread" opens the new-thread page; Settings closes over it instead of covering it.
      case 'GotUsageMessage':
      case 'GotTracesMessage':
        return step(EmptyActions.startThreadPage(model))
      case 'GotBudgetsMessage': {
        const next = ChromeParts.budgetsUpdate(model.budgets, message.message)
        return step(
          { ...model, budgets: next.model },
          lifted(next.commands, inner => ShellMessage.GotBudgetsMessage({ message: inner })),
        )
      }
      case 'GotBacklogMessage': {
        const next = ChromeParts.backlogUpdate(model.backlog, message.message)
        return step({ ...model, backlog: next.model }, next.commands)
      }
      case 'GotThemeMessage': {
        const next = ThemePart.update(model.theme, message.message)
        return step(
          { ...model, theme: next.model },
          lifted(next.commands, inner => ShellMessage.GotThemeMessage({ message: inner })),
        )
      }
      case 'GotProfilesMessage':
        return step({ ...model, profiles: ChromeParts.profilesUpdate(model.profiles, message.message) })
      case 'GotPanelsMessage': {
        const next = layout.layoutUpdate(model.panels, message.message)
        return step({ ...model, panels: next.model }, lifted(next.commands, toPanels))
      }
      case 'GotIslandHostMessage':
        return islandAsked(model, message.message)
      case 'GotSettingsSectionsMessage': {
        const next = SettingsSectionsPart.update(model.settingsSections, message.message)
        return step(
          { ...model, settingsSections: next.model, settingsTab: next.selected ?? model.settingsTab },
          lifted(next.commands, inner => ShellMessage.GotSettingsSectionsMessage({ message: inner })),
        )
      }
    }
  }

  const islandAsked = (model: ShellModel, message: IslandHostMessage): ShellStep =>
    message._tag === 'OpenPanel' ? step(model, [OpenedIslandPanel.make({ kind: message.kind, params: message.params })]) : step(model)

  const paletteRan = (model: ShellModel, action: Extract<ShellMessage, { readonly _tag: 'PaletteRan' }>['action']): ShellStep => {
    switch (action._tag) {
      // A command opening a tool's form (`page.palette.tool`): the body mounts on it and runs it itself.
      case 'OpenTool':
      case 'RunTool':
        return step({ ...model, picker: pickerInitial, palette: Palette.seeded(model.palette, { tool: action.operation }) })
      case 'Page':
        return step({ ...model, palette: paletteInitial, pageRun: { id: pageCommandId(action.name), input: action.input } }, [focusComposer(model)])
      case 'Approve':
      case 'Reject':
      case 'Interrupt':
      case 'ResumeBudget':
      case 'ResumeRun':
        return step({ ...model, paletteRequest: action, palette: paletteInitial })
      // The drawer's own row opens it: the page it opens is behind the drawer, so the drawer closes here too.
      case 'NewThread':
        return step({ ...openThreadFrom(model, '', ''), sidebarOpen: false }, [focusComposer(model)])
      case 'SwitchThread':
        return step(openThreadFrom(model, action.threadId, action.title), [focusComposer(model)])
      case 'OpenProfiles':
        return openSettings({ ...model, sidebarOpen: false, palette: paletteInitial, settingsTab: 'profile' })
      case 'ChangeModel':
        return step({ ...model, palette: paletteInitial, picker: { ...pickerInitial, open: true, loading: true } }, [
          MoveFocus.make({ selector: '#picker-search' }),
        ])
    }
  }

  /**
   * The page's first state: the shell's seed, then Settings on the section the URL names (the thread and panel a link
   * carries are applied by the layout store's load).
   */
  const init = (search: string): ShellStep => {
    const state = PageUrl.decode(search)
    const panels = layout.layoutInit()
    const theme = ThemePart.init()
    const model: ShellModel = {
      status: 'connecting',
      webmcpRequested: false,
      webmcpPairing: null,
      webmcpError: '',
      webmcpHidden: false,
      webmcpMenuOpen: false,
      sidebarOpen: false,
      settingsTab: state.settings === '' ? 'general' : state.settings,
      agentChoices: {},
      palette: paletteInitial,
      paletteFocus: '',
      paletteRequest: null,
      pageRun: null,
      picker: pickerInitial,
      threadPanelRequest: null,
      draftPanelRequest: null,
      closedThread: null,
      threadSync: {},
      currentPanel: '',
      runFollow: {},
      installable: false,
      enabledPlugins: [],
      railOffered: readRailOffered(),
      pluginsLoaded: false,
      settingsExpanded: false,
      settingsShown: false,
      threadTitles: [],
      threads: {},
      threadList: {},
      config: {},
      pluginManager: { installOpen: false },
      settings: { id: 'settings', isOpen: false },
      plugins: {},
      onboarding: ChromeParts.onboardingInitial,
      shortcuts: { open: false },
      usage: {},
      traces: {},
      budgets: { statuses: [] },
      backlog: { open: PageUrl.read().board },
      theme: theme.model,
      profiles: ChromeParts.profilesInitial,
      accounts: {},
      harnesses: {},
      panels: panels.model,
      islandHost: {},
      settingsSections: SettingsSectionsPart.init(),
    }
    const started: ReadonlyArray<ShellCommand> = [
      ...lifted([ChromeParts.loadOnboarding({})], message => ShellMessage.GotOnboardingMessage({ message })),
      ...lifted([ChromeParts.loadBudgets({})], message => ShellMessage.GotBudgetsMessage({ message })),
      ...lifted(theme.commands, message => ShellMessage.GotThemeMessage({ message })),
      ...lifted(panels.commands, toPanels),
    ]
    if (state.settings === '') return step(model, started)
    const opened = openSettings(model)
    return step(opened.model, [...started, ...opened.commands])
  }

  /**
   * A thread a message asked to show is shown by the same update: the tab is retargeted and its panel reset before the
   * next key, so a draft typed right after New thread lands in the new thread, not in the tab's previous one.
   */
  const shownNow = (result: ShellStep): ShellStep => {
    const request = result.model.threadPanelRequest
    if (request === null) return result
    const opened = update(result.model, ShellMessage.RequestedThreadPanel({ request }))
    const rest = opened.commands.filter(command => command.name !== 'OpenThreadPanel')
    const moved = update(opened.model, toPanels(LayoutMessage.OpenedPanel(openingOf(request))))
    const synced = syncThreads(moved.model)
    return step(synced.model, [...result.commands, ...rest, ...moved.commands, ...synced.commands])
  }

  return {
    init,
    update: (model: ShellModel, message: ShellMessage) => shownNow(update(model, message)),
    layout,
    /** The page's controller once a command built it: nothing has run on this page before that. */
    webUi: () => page,
  }
}

export type ShellUpdate = ReturnType<typeof makeShellUpdate>
