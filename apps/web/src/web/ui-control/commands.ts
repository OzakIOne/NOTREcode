import { commandInput, defineUiCommand, type UiCommand, type UiSnapshot } from '@notrecode/ui-control'
import { Match, Schema } from 'effect'
import { islands, type IslandEntry } from '../effect-ui/islands.ts'
import type { ShellAction } from '../shell-actions.ts'
import type { PaletteAction, PaletteRow } from '../views/palette.ts'
import { type PaletteCommand, pageCommandId } from './palette-command.ts'
import { WebKeys } from './key-bindings.ts'
import { WebItems, WebOverlays, earlierRow } from './snapshot.ts'

/**
 * The web surface's commands (golden rule 12): every action the page offers, declared once as data with the authority
 * that may run it and the state it changes. The palette row, the key, the click and the `page.*` WebMCP tool are all
 * bindings to these ids -- `bindings.ts` holds the table -- so a driver, a replay and a person reach the same update.
 *
 * A command changes state by dispatching the Messages its binding already sends: this file declares, the controller
 * applies. That split is what lets `commands()` report what the page offers without running anything.
 */

/** A state path a command changes: `route`, `items.tabs`, `composer.length`. */
const Place = 'place'
const Overlays = 'overlays'
const Tabs = 'items.tabs'
const Attachments = 'items.attachments'
const Composer = 'composer.length'

/** Whether one of the frame's lists has a row: what a `when` may read, and nothing else. */
const listed = (list: string) => (snapshot: UiSnapshot) => snapshot.items.some(item => item.list === list)

/** Whether the frame shows one row of a list, by its id. */
const shows = (list: string, id: string) => (snapshot: UiSnapshot) => snapshot.items.some(item => item.list === list && item.id === id)

/** The focused thread tab, or `null` on the new-thread page: the shell's `currentPanel`. */
const focused = (snapshot: UiSnapshot) => snapshot.focus !== null && snapshot.items.some(item => item.list === WebItems.tabs && item.id === snapshot.focus)

interface WebCommandSpec {
  /** The state paths the command moves. A controller checks the next frame moved along them. */
  readonly affects: ReadonlyArray<string>
  /** What the frame must show for the command to apply. Absent means always. */
  readonly when?: (snapshot: UiSnapshot) => boolean
}

/**
 * One spec per shell action, by action name. A new action without one fails at load with the edit that resolves it,
 * rather than offering a palette row no driver can run deterministically.
 */
const specs = {
  'thread.new': { affects: [Place, Tabs] },
  'tab.new': { affects: [Place, Tabs] },
  'thread.open': { affects: [Place, Tabs] },
  // Follow mode (M2): it moves the focused tab's thread and scroll, never the layout (D2).
  'presence.follow': { affects: [Place, 'follow'] },
  'presence.unfollow': { affects: ['follow'] },
  // A tab's own menu and what it runs (`shell/tab-menu.ts`): each acts on a tab of the layout.
  'tab.menu': { affects: ['layout.menu'] },
  'tab.pin': { affects: ['layout.panels'] },
  'tab.close': { affects: [Tabs, 'layout.panels'] },
  'tab.closeothers': { affects: [Tabs, 'layout.panels'] },
  'tab.closeright': { affects: [Tabs, 'layout.panels'] },
  'tab.rename': { affects: ['layout.editing'] },
  'tab.layout': { affects: ['layout.panels'] },
  // The rail's folders and hidden views (`layout.docks.<side>`), its + and folder popovers (`layout.menu`).
  'rail.organize': { affects: [Tabs, 'layout.panels'] },
  'rail.add': { affects: ['layout.menu'] },
  'rail.folder.open': { affects: ['layout.menu'] },
  'rail.folder.create': { affects: ['layout.docks'] },
  'rail.folder.rename': { affects: ['layout.docks'] },
  'rail.folder.icon': { affects: ['layout.docks'] },
  'rail.section': { affects: ['layout.docks'] },
  'rail.folder.delete': { affects: ['layout.docks'] },
  'rail.folder.add': { affects: ['layout.docks', 'layout.panels'] },
  'rail.folder.remove': { affects: ['layout.docks', 'layout.panels'] },
  'rail.reorder': { affects: ['layout.docks', 'layout.panels'] },
  'rail.hide': { affects: ['layout.docks'] },
  'rail.reset': { affects: ['layout.docks'] },
  'sidebar.collapse': { affects: ['layout.docks'] },
  // The status bar's items (`web.regions['statusbar.items']`) and its items menu.
  'status.menu': { affects: [Overlays] },
  'status.move': { affects: ['kernel'] },
  'status.hide': { affects: ['kernel'] },
  // The thread's context column on this device (`contextColumn`): shown or folded, and its folded cards.
  'context.toggle': { affects: ['context.column'] },
  'context.fold': { affects: ['context.column'] },
  'thread.rename': { affects: [Tabs] },
  // The person's name for a kind (`web.panelNames`): the rail and the tabs draw it.
  'panel.rename': { affects: [Tabs, 'kernel'] },
  'thread.mark': { affects: ['items.threads'] },
  'thread.copy': { affects: ['clipboard'] },
  'thread.mention': { affects: [Composer], when: focused },
  // Find in thread: its bar and fields live in the focused thread view; it needs an open thread to search.
  'thread.find': { affects: ['thread.find'], when: focused },
  // The focused thread's holds part: the frame lists its `holds` row while it is open.
  'thread.holds': { affects: [`items.${WebItems.holds}`], when: focused },
  'picker.open': { affects: [Overlays], when: focused },
  // A plugin's popover above the message box: the new-thread page's composer hangs one too.
  'composer.popover': { affects: [Overlays] },
  'picker.effort': { affects: [`items.${WebItems.effort}`], when: focused },
  'picker.agent': { affects: [`items.${WebItems.agent}`], when: focused },
  // The new-thread page's folder chip: its `folder` row.
  'composer.folder': { affects: [`items.${WebItems.folder}`] },
  // The new-thread page's start bar: its `where` and `host` rows.
  'composer.where': { affects: [`items.${WebItems.where}`] },
  'composer.host': { affects: [`items.${WebItems.host}`, `items.${WebItems.folder}`] },
  // Clone a repository… and Add a machine…: the page's `adding` row while the form is open.
  'composer.clone': { affects: [`items.${WebItems.adding}`] },
  'composer.machine.add': { affects: [`items.${WebItems.adding}`] },
  // A plain chat's folder (threads.setProject): the thread's own folder chip reads the thread again.
  'thread.folder': { affects: ['thread.folder'], when: focused },
  'thread.folder.pick': { affects: [Overlays], when: focused },
  'settings.open': { affects: [Overlays] },
  // The rail foot's launchers (`shell.rail-foot`): the browser's install prompt, the WebMCP strip.
  'app.install': { affects: ['install'] },
  'webmcp.pair': { affects: [`items.${WebItems.webmcp}`] },
  'settings.tab': { affects: [Overlays, Tabs] },
  'settings.section': { affects: [Overlays] },
  'plugins.disable': { affects: [Overlays] },
  // Settings' Expand button: the dialog must be open, and the frame says whether it already fills the window.
  'settings.expand': { affects: ['settings.expanded'], when: snapshot => snapshot.overlays.some(overlay => overlay.id === WebOverlays.settings) },
  'approval.approve': { affects: [`items.${WebItems.approvals}`], when: listed(WebItems.approvals) },
  'approval.remember': { affects: [`items.${WebItems.approvals}`], when: listed(WebItems.approvals) },
  'approval.reject': { affects: [`items.${WebItems.approvals}`], when: listed(WebItems.approvals) },
  'review.accept': { affects: [`items.${WebItems.reviews}`], when: listed(WebItems.reviews) },
  'review.requestchanges': { affects: [`items.${WebItems.reviews}`], when: listed(WebItems.reviews) },
  'review.reject': { affects: [`items.${WebItems.reviews}`], when: listed(WebItems.reviews) },
  'composer.type': { affects: [Composer], when: focused },
  'composer.reuse': { affects: [Composer], when: focused },
  'composer.recall': { affects: [Composer], when: focused },
  'composer.send': { affects: [Composer, Attachments, `items.${WebItems.runs}`] },
  'composer.answering.close': { affects: [`items.${WebItems.answering}`], when: listed(WebItems.answering) },
  // "Send now" interrupts the running turn and sends the draft: it needs a run to interrupt and text to send.
  'composer.sendnow': {
    affects: [Composer, Attachments, `items.${WebItems.runs}`],
    when: snapshot => listed(WebItems.runs)(snapshot) && snapshot.composerLength > 0,
  },
  // Queueing waits for the running turn to complete: it needs a run and text to queue.
  'composer.queue': { affects: [Composer], when: snapshot => listed(WebItems.runs)(snapshot) && snapshot.composerLength > 0 },
  'composer.pickfiles': { affects: [Attachments], when: focused },
  'composer.attach': { affects: [Attachments], when: focused },
  'composer.removeattachment': { affects: [Attachments], when: listed(WebItems.attachments) },
  // A tool row's head: it opens on the focused thread, and the frame lists the open ones (`items.tools`).
  'timeline.tool.toggle': { affects: [`items.${WebItems.tools}`], when: focused },
  // A long message's "Show all N lines": the frame lists the unfolded ones with the open tool rows (`items.tools`).
  'timeline.message.lines': { affects: [`items.${WebItems.tools}`], when: focused },
  // A group's head and its lines: the frame lists the open groups and calls with the open tool rows (`items.tools`).
  'timeline.calls.toggle': { affects: [`items.${WebItems.tools}`], when: focused },
  'timeline.tool.reveal': { affects: [`items.${WebItems.tools}`], when: focused },
  'timeline.message.reveal': { affects: [Place], when: focused },
  'timeline.turn.reveal': { affects: [Place], when: focused },
  // The gallery's open image is one `items.gallery` row: opening, stepping and closing move it.
  'thread.image.open': { affects: [`items.${WebItems.gallery}`], when: focused },
  'thread.image.step': { affects: [`items.${WebItems.gallery}`], when: listed(WebItems.gallery) },
  'thread.image.close': { affects: [`items.${WebItems.gallery}`], when: listed(WebItems.gallery) },
  // An image's menu: a picture onto the clipboard, a download, a window on the server's screen; none moves the frame's lists.
  'thread.image.copy': { affects: ['clipboard'], when: focused },
  'thread.image.download': { affects: ['download'], when: focused },
  'thread.image.reveal': { affects: ['files'], when: focused },
  // Replay mode: opening needs a thread; the rest move the open replay's `replay` row (its playhead and play state).
  'thread.replay': { affects: [`items.${WebItems.replay}`, Composer], when: focused },
  'replay.seek': { affects: [`items.${WebItems.replay}`], when: listed(WebItems.replay) },
  'replay.next': { affects: [`items.${WebItems.replay}`], when: listed(WebItems.replay) },
  'replay.previous': { affects: [`items.${WebItems.replay}`], when: listed(WebItems.replay) },
  'replay.close': { affects: [`items.${WebItems.replay}`, Composer], when: listed(WebItems.replay) },
  'replay.play': { affects: [`items.${WebItems.replay}`], when: listed(WebItems.replay) },
  'replay.rejoin': { affects: [`items.${WebItems.replay}`], when: listed(WebItems.replay) },
  'replay.filter': { affects: [`items.${WebItems.replay}`], when: listed(WebItems.replay) },
  'replay.zoom': { affects: [`items.${WebItems.replay}`], when: listed(WebItems.replay) },
  'replay.skipidle': { affects: [`items.${WebItems.replay}`], when: listed(WebItems.replay) },
  'timeline.earlier': { affects: [`items.${WebItems.timeline}`], when: shows(WebItems.timeline, earlierRow) },
  'thread.width': { affects: [`items.${WebItems.column}`], when: focused },
  'thread.turns.filter': { affects: [`items.${WebItems.turnScope}`, `items.${WebItems.timeline}`], when: listed(WebItems.turnScope) },
  // A queued message's row: the dock's queue part reads the queue again, and an edit fills the message box.
  'thread.queue': { affects: ['thread.queue', Composer], when: focused },
  // The page dialog's answers: only while it shows a question; settling it closes the overlay.
  'dialog.answer': { affects: [Overlays], when: snapshot => snapshot.overlays.some(overlay => overlay.id === WebOverlays.dialog) },
  'dialog.choose': { affects: [Overlays], when: snapshot => snapshot.overlays.some(overlay => overlay.id === WebOverlays.dialog) },
  'run.interrupt': { affects: [`items.${WebItems.runs}`], when: listed(WebItems.runs) },
  'run.retry': { affects: [`items.${WebItems.runs}`], when: focused },
  'run.resume': { affects: [`items.${WebItems.runs}`], when: focused },
  'theme.choose': { affects: ['theme'] },
  'zen.toggle': { affects: ['layout.zen'] },
  // Named layouts: switching and resetting replace the arrangement; saving changes the stored layouts and the shown name.
  'layout.preset.apply': { affects: ['layout.panels'] },
  'layout.preset.save': { affects: ['kernel'] },
  'layout.preset.revert': { affects: ['layout.panels'] },
  'layout.preset.rename': { affects: ['kernel'] },
  'layout.preset.remove': { affects: ['kernel'] },
  'layout.reset': { affects: ['layout.panels'] },
  'panel.open': { affects: ['layout.panels'] },
  // Reset to default place: the next open of that kind goes where its view declares again (this device's memory only).
  'panel.place.reset': { affects: ['layout.panels'] },
  // A view's declared action runs its page command: a panel opens, a form opens in the palette, or an operation runs.
  'panel.action': { affects: ['layout.panels', Overlays, 'kernel'] },
  'palette.open': { affects: [Overlays] },
  'history.back': { affects: [Place, Tabs] },
  'thread.next': { affects: [Place, Tabs] },
  'thread.previous': { affects: [Place, Tabs] },
  // The caret goes to the list's search: on a phone its Threads view comes to the front first.
  'threads.search.focus': { affects: ['layout.panels'] },
  // A plugin's UI item outlined where it lives (the plugin panel's Show): it moves no list, only the page's outline.
  'ui.locate': { affects: ['outline'] },
  'history.forward': { affects: [Place, Tabs] },
  'palette.tool': { affects: [Overlays] },
  'palette.forobject': { affects: [Overlays] },
  'overlays.dismiss': { affects: [Overlays], when: snapshot => snapshot.overlays.length > 0 },
  'menu.toggle': { affects: [Overlays] },
  'shortcuts.open': { affects: [Overlays] },
  // The reconnect bar's Retry now (or Reload once the transport gave up): it moves the connection, not the frame.
  'connection.retry': { affects: ['connection'] },
  'connection.later': { affects: ['connection'] },
  // The WebMCP strip's own controls: the frame lists the strip's `hidden` and `menu` rows while a tab is paired.
  'webmcp.hide': { affects: [`items.${WebItems.webmcp}`] },
  'webmcp.show': { affects: [`items.${WebItems.webmcp}`] },
  'webmcp.menu': { affects: [`items.${WebItems.webmcp}`] },
  'webmcp.end': { affects: [`items.${WebItems.webmcp}`] },
  'webmcp.autopair.off': { affects: [`items.${WebItems.webmcp}`] },
} satisfies Record<string, WebCommandSpec>

/**
 * A declared action no spec covers: it throws where the page loads, naming the row to add. Tagged, so a driver that wraps
 * the load in an effect recovers it with `Effect.catchTag` and reads the file to edit from `hint`.
 */
export class WebCommandCatalogError extends Schema.TaggedError<WebCommandCatalogError>()('WebCommandCatalogError', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** The generated rows: one per island, bound by id to the two commands that open a panel or a Settings section. */
const generated = /^island\.[^.]+$/u

/** A plugin's page command brings its spec: the state it changes, and a focused thread when it acts on one. */
const contributedSpec = (contributed: NonNullable<ShellAction['contributed']>): WebCommandSpec =>
  contributed.needsThread ? { affects: contributed.affects, when: focused } : { affects: contributed.affects }

/**
 * The commands the page offers, from the actions it declares. The generated `island.*` rows are not commands: they bind
 * to `panel.open` and `settings.section` with the island's id as input (`islandBindings`), so a driver sees one command
 * per verb and every panel it can open is `panel.open` with a kind.
 */
const commandsOf = (actions: ReadonlyArray<ShellAction>): ReadonlyArray<UiCommand> =>
  actions
    .filter(action => action.contributed !== undefined || !generated.test(action.name))
    .map(action => {
      // SAFETY: `specs` is `satisfies Record<string, WebCommandSpec>`, so any key it holds is a spec; an action it does
      // not hold is the missing-spec error below, which names the row to add.
      const spec: WebCommandSpec | undefined = action.contributed === undefined ? specs[action.name as keyof typeof specs] : contributedSpec(action.contributed)
      if (spec === undefined)
        throw new WebCommandCatalogError({
          message: `the web action \`${action.name}\` has no command spec.`,
          hint: 'Add it to `specs` in apps/web/src/web/ui-control/commands.ts with the state paths it changes.',
        })
      const declaration = {
        id: WebCommands.id(action.name),
        label: action.title,
        input: commandInput(action.input),
        // A page tool is what an agent may run (`webmcpLocal`): every other action decides something a person answers.
        authority: action.webmcpLocal ? ('any' as const) : ('human' as const),
        affects: spec.affects,
      }
      return spec.when === undefined ? defineUiCommand(declaration) : defineUiCommand({ ...declaration, when: spec.when })
    })

/** Where one generated island row runs: the command id and the input that names the island. */
const islandOf = (entry: IslandEntry): { readonly id: string; readonly input: Schema.Json } =>
  entry.place === 'panel'
    ? { id: WebCommands.id('panel.open'), input: { kind: entry.id } }
    : { id: WebCommands.id('settings.section'), input: { section: `island:${entry.id}` } }

/**
 * The command a palette row or a WebMCP call stands for: the row's action name resolved to its command id, with the
 * input the row already carries -- or the island's own id when the row is one of the generated ones.
 */
const bindingOf = (name: string, input: Schema.Json, islands: ReadonlyArray<IslandEntry>): PaletteCommand => {
  if (!generated.test(name)) return { id: WebCommands.id(name), input }
  const entry = islands.find(candidate => `island.${candidate.id}` === name)
  // A row for a kind no island entry names is still the generic opener -- a plugin's own panel is exactly that -- and
  // `panel.open` answers a kind that has gone with the next step ("reopen the palette to choose an installed view").
  return entry === undefined ? { id: WebCommands.id('panel.open'), input: { kind: name.slice('island.'.length) } } : islandOf(entry)
}

/**
 * The command each row action stands for, by tag: a row that names one of the page's verbs (`Page`) binds by name, the
 * rest are the shell's own verbs with the input the row already carries. `RunTool` is not a row: a generated form runs
 * its operation itself, and `page.palette.tool` is what opens that form.
 */
const rowBindings = {
  Page: (action: Extract<PaletteAction, { _tag: 'Page' }>) => bindingOf(action.name, action.input, islands),
  NewThread: () => ({ id: WebCommands.id('thread.new'), input: {} }),
  SwitchThread: (action: Extract<PaletteAction, { _tag: 'SwitchThread' }>) => ({
    id: WebCommands.id('thread.open'),
    input: { threadId: action.threadId, title: action.title, newTab: false },
  }),
  ChangeModel: () => ({ id: WebCommands.id('picker.open'), input: {} }),
  // A decision reads the frame for the run and the approval it answers: the id is enough, and a stale row cannot name one.
  Approve: () => ({ id: WebCommands.id('approval.approve'), input: {} }),
  Reject: () => ({ id: WebCommands.id('approval.reject'), input: {} }),
  Interrupt: () => ({ id: WebCommands.id('run.interrupt'), input: {} }),
  OpenTool: (action: Extract<PaletteAction, { _tag: 'OpenTool' }>) => ({ id: WebCommands.id('palette.tool'), input: { operation: action.operation } }),
  RunTool: () => 'A tool form runs its operation itself; `page.palette.tool` is what opens that form, from its operation id.',
  Operation: () => 'A plugin page command runs its operation itself; its palette row names that command (`page.<plugin>.<name>`).',
} satisfies { readonly [Tag in PaletteAction['_tag']]: (action: Extract<PaletteAction, { _tag: Tag }>) => PaletteCommand | string }

/** The command a palette row runs, or why this row has none: the row is one the controller cannot be asked to run. */
const rowCommand = (action: PaletteAction): PaletteCommand | string => Match.valueTags(action, rowBindings)

/** A palette row with the command it runs: the same pair a WebMCP call for it sends. */
export interface BoundPaletteRow extends PaletteRow {
  readonly command: PaletteCommand
}

/**
 * The rows bound to the commands they run: a row whose action no command covers is not listed, because nothing on the
 * page -- a key, a WebMCP call, a replay -- could reach it.
 */
const boundRows = (rows: ReadonlyArray<PaletteRow>): ReadonlyArray<BoundPaletteRow> =>
  rows.flatMap(row => {
    const command = rowCommand(row.action)
    return typeof command === 'string' ? [] : [{ ...row, command }]
  })

/** One key the page answers outside a field, and the command it runs. */
export interface WebKeyBinding {
  /** The key in the shell's grammar: `Mod+K`, `Escape`. */
  readonly keys: string
  /** Only while the frame shows this; absent means always. */
  readonly when?: (snapshot: UiSnapshot) => boolean
  readonly command: string
}

/** The page's commands, the bindings that reach them, and the ids they go by: one namespace, so a driver reads them here. */
export class WebCommands {
  /** The command id of a shell action: `page.<name>`, which is also the WebMCP tool's name. */
  static readonly id = pageCommandId

  /** The commands the page offers, from the actions it declares. */
  static readonly of = commandsOf

  /** The command a palette row or a WebMCP call stands for. */
  static readonly binding = bindingOf

  /** The palette's rows, each bound to the command it runs. */
  static readonly rows = boundRows

  /** The command one generated island row runs. */
  static readonly islandBinding = islandOf

  /**
   * The keys the shell answers, bound to commands: the ones that depend on the frame here, then the ones that always run
   * (`key-bindings.ts`). ⌘K closes the palette while it is the open overlay -- a command that opens an open palette
   * changes nothing, so the closing binding comes first and `key` takes the first one the frame allows -- and Escape
   * closes the palette or the picker, then the phone drawer, which Escape reaches from the button that opened it.
   */
  static readonly keys: ReadonlyArray<WebKeyBinding> = [
    { keys: 'Mod+K', when: snapshot => snapshot.overlays.some(overlay => overlay.id === WebOverlays.palette), command: pageCommandId('overlays.dismiss') },
    {
      keys: 'Escape',
      when: snapshot => snapshot.overlays.some(overlay => overlay.id === WebOverlays.palette || overlay.id === WebOverlays.picker),
      command: pageCommandId('overlays.dismiss'),
    },
    { keys: 'Escape', when: snapshot => snapshot.overlays.some(overlay => overlay.id === WebOverlays.drawer), command: pageCommandId('menu.toggle') },
    // Replay mode (NLE and YouTube frame-step keys): `,` and `.` step, Escape goes back to live once no overlay is open.
    { keys: ',', when: listed(WebItems.replay), command: pageCommandId('replay.previous') },
    { keys: '.', when: listed(WebItems.replay), command: pageCommandId('replay.next') },
    { keys: 'Escape', when: snapshot => listed(WebItems.replay)(snapshot) && snapshot.overlays.length === 0, command: pageCommandId('replay.close') },
    ...WebKeys.bindings,
  ]

  /** The command a key press runs on this frame: the first binding for the key whose `when` holds, as the page answers it. */
  static readonly key = (snapshot: UiSnapshot, keys: string): WebKeyBinding | undefined =>
    WebCommands.keys.find(binding => binding.keys === keys && (binding.when === undefined || binding.when(snapshot)))
}
