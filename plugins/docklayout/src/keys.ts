import { tabKeys } from '@notrecode/runtime-contracts/layout'
import type { KeyCommand, LayoutMessage } from './ui/model.ts'

/** Modifier state, as a keyboard event carries it. */
export interface Modifiers {
  readonly shiftKey: boolean
  readonly ctrlKey: boolean
  readonly altKey: boolean
  readonly metaKey: boolean
}

/** The keyboard commands, as data the palette and the help sheet can list. All use Ctrl+Alt so typing never triggers one. */
export const keyBindings: ReadonlyArray<{ readonly command: KeyCommand; readonly installed?: string; readonly keys: string; readonly title: string }> = [
  { command: 'focusNext', keys: 'Ctrl+Alt+]', title: 'Focus next group' },
  { command: 'focusPrevious', keys: 'Ctrl+Alt+[', title: 'Focus previous group' },
  { command: 'nextTab', keys: 'Ctrl+Alt+PageDown', title: 'Next tab' },
  { command: 'previousTab', keys: 'Ctrl+Alt+PageUp', title: 'Previous tab' },
  { command: 'splitRight', keys: 'Ctrl+Alt+\\', title: 'Split right' },
  { command: 'splitDown', keys: 'Ctrl+Alt+-', title: 'Split down' },
  { command: 'moveLeft', keys: 'Ctrl+Alt+Shift+ArrowLeft', title: 'Move tab to a new group on the left' },
  { command: 'moveRight', keys: 'Ctrl+Alt+Shift+ArrowRight', title: 'Move tab to a new group on the right' },
  { command: 'moveUp', keys: 'Ctrl+Alt+Shift+ArrowUp', title: 'Move tab to a new group above' },
  { command: 'moveDown', keys: 'Ctrl+Alt+Shift+ArrowDown', title: 'Move tab to a new group below' },
  ...tabKeys,
  { command: 'maximize', keys: 'Ctrl+Alt+Enter', title: 'Maximize or restore group' },
  { command: 'float', keys: 'Ctrl+Alt+F', title: 'Float or dock group' },
  { command: 'toggleLeft', keys: 'Ctrl+Alt+B', title: 'Show or hide the left sidebar' },
  { command: 'toggleRight', keys: 'Ctrl+Alt+Shift+B', title: 'Show or hide the right sidebar' },
  { command: 'toggleBottom', keys: 'Ctrl+Alt+J', title: 'Show or hide the bottom panel' },
  { command: 'focus', keys: 'Ctrl+Alt+Z', title: 'Focus panel: the focused panel alone' },
]

const plain = {
  BracketRight: 'focusNext',
  BracketLeft: 'focusPrevious',
  PageDown: 'nextTab',
  PageUp: 'previousTab',
  Backslash: 'splitRight',
  Minus: 'splitDown',
  KeyW: 'closeTab',
  Enter: 'maximize',
  NumpadEnter: 'maximize',
  KeyF: 'float',
  KeyB: 'toggleLeft',
  KeyJ: 'toggleBottom',
  KeyZ: 'focus',
} satisfies Readonly<Record<string, KeyCommand>>

const shifted = {
  KeyT: 'reopenTab',
  ArrowLeft: 'moveLeft',
  ArrowRight: 'moveRight',
  ArrowUp: 'moveUp',
  ArrowDown: 'moveDown',
  KeyB: 'toggleRight',
} satisfies Readonly<Record<string, KeyCommand>>

/** A key map read by physical key code: a code the map does not bind is simply not a command. */
const commandIn = (map: Readonly<Record<string, KeyCommand>>, code: string): KeyCommand | undefined => map[code]

/**
 * The command a key press runs, if any. It reads the physical key (`code`): with Alt held, macOS reports a typed
 * character in `key` (Option+] is "‘"), which would make the bindings layout- and platform-dependent.
 */
export const commandFor = (code: string, modifiers: Modifiers, installed?: { apple: boolean; tabs: boolean }): KeyCommand | undefined => {
  if (installed && !modifiers.altKey && modifiers.metaKey === installed.apple && modifiers.ctrlKey !== installed.apple) {
    if (code === 'KeyW' && !modifiers.shiftKey && installed.tabs) return 'closeTab'
    if (code === 'KeyT' && modifiers.shiftKey) return 'reopenTab'
  }
  if (!modifiers.ctrlKey || !modifiers.altKey || modifiers.metaKey) return undefined
  return commandIn(modifiers.shiftKey ? shifted : plain, code)
}

/** Ctrl+Alt+1…9: the saved layout at that place in name order (Arc's Ctrl+1, Ctrl+2 between spaces). */
const layoutIndexFor = (code: string, modifiers: Modifiers): number | undefined => {
  const digit = /^Digit([1-9])$/u.exec(code)?.[1]
  return digit === undefined || !modifiers.ctrlKey || !modifiers.altKey || modifiers.shiftKey || modifiers.metaKey ? undefined : Number(digit)
}

const appleGlyphs: ReadonlyArray<readonly [string, string]> = [
  ['Ctrl+', '⌃'],
  ['Alt+', '⌥'],
  ['Shift+', '⇧'],
  ['Enter', '↵'],
  ['ArrowLeft', '←'],
  ['ArrowRight', '→'],
  ['ArrowUp', '↑'],
  ['ArrowDown', '↓'],
]

/** A binding as a menu prints it beside its entry: Apple keyboards' glyphs (`⌃⌥\`), the typed names elsewhere. */
const keyLabel = (options: { readonly keys: string; readonly apple: boolean }) =>
  options.apple ? appleGlyphs.reduce((label, [name, glyph]) => label.replace(name, glyph), options.keys) : options.keys

/**
 * Names the key beside each entry of a layout menu a key runs (owner round 33, Linear's menus), from this table: the
 * entry's group action is its command, Dock is Float's. Written as `data-wb-keys`, which the menu's style prints.
 */
const entryKeys = (mark: readonly [name: string, value: string]): string | undefined => {
  const command =
    mark[0] === 'data-wb-action'
      ? mark[1] === 'dock'
        ? 'float'
        : mark[1]
      : mark[0] === 'data-wb-dock-toggle'
        ? mark[1] === 'left'
          ? 'toggleLeft'
          : 'toggleRight'
        : undefined
  const binding = keyBindings.find(each => each.command === command)
  return binding === undefined ? undefined : keyLabel({ keys: binding.keys, apple: /mac|iphone|ipad/iu.test(`${navigator.platform} ${navigator.userAgent}`) })
}

const labelMenu = (menu: Element) => {
  for (const item of menu.querySelectorAll('[data-wb-action], [data-wb-dock-toggle]')) {
    const name = item.hasAttribute('data-wb-action') ? 'data-wb-action' : 'data-wb-dock-toggle'
    const keys = entryKeys([name, item.getAttribute(name) ?? ''])
    if (keys !== undefined) item.setAttribute('data-wb-keys', keys)
  }
}

/** The keys a layout menu prints beside its entries, and the saved layout a Ctrl+Alt+digit switches to. */
export class KeyHints {
  static readonly label = keyLabel
  static readonly labelMenu = labelMenu
  /** The keys printed beside the entry its mark names (`['data-wb-action', 'focus']`), when a key runs it. */
  static readonly entry = entryKeys
  static readonly layoutIndex = layoutIndexFor
}

/** What the layout shows that Escape leaves. */
export interface KeyState {
  readonly tabs?: boolean
  readonly menuOpen: boolean
  readonly focused: boolean
  readonly closing: boolean
}

const editable = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]') !== null)

/** Escape answers the close question first, then an open layout menu, then focus. */
const escaped = (state: KeyState): LayoutMessage | undefined => {
  if (state.closing) return { _tag: 'CancelledClose' }
  if (state.menuOpen) return { _tag: 'ToggledMenu', menu: null }
  return state.focused ? { _tag: 'Pressed', command: 'focus' } : undefined
}

/** A closed popover keeps its dialog in the page (the notification bell does). */
const popoverClosed = (element: Element) => {
  const popover = element.closest('[popover]')
  return popover !== null && !popover.matches(':popover-open')
}

const dialogShown = (element: Element) =>
  !popoverClosed(element) && (element.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) ?? !element.hasAttribute('hidden'))

/** An open dialog, sheet or question: a tab key waits until it is answered. */
const dialogOpen = () =>
  document.querySelector('dialog[open]') !== null || [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].some(dialogShown)

/**
 * What a key press on the page asks of the layout. A field keeps its keys (the composer's Enter and Escape), except the
 * two tab keys; ⌘ and Ctrl alone are read for those two only, in the installed window (⌘K stays the shell's).
 */
const messageFor = (event: KeyboardEvent, state: KeyState): LayoutMessage | undefined => {
  if (event.defaultPrevented) return undefined
  if (event.key === 'Escape') return editable(event.target) ? undefined : escaped(state)
  const tabKey = event.code === 'KeyW' || event.code === 'KeyT'
  const installed = tabKey && window.matchMedia('(display-mode: standalone)').matches
  const command = commandFor(event.code, event, installed ? { apple: /mac/iu.test(navigator.platform), tabs: state.tabs === true } : undefined)
  if (tabKey && command !== undefined && (state.closing || dialogOpen())) {
    // Left to the platform, the key would close the whole window with its tabs behind the dialog.
    if (installed) event.preventDefault()
    return undefined
  }
  if (editable(event.target) && command !== 'closeTab' && command !== 'reopenTab') return undefined
  if (command !== undefined) return { _tag: 'Pressed', command }
  const index = layoutIndexFor(event.code, event)
  return index === undefined ? undefined : { _tag: 'ChosePreset', name: '', index }
}

/** The layout's answer to a key press, loaded with the key table. */
export class KeyPress {
  static readonly messageFor = messageFor
}
