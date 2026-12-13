/** The shortcut modifier the shell answers on this platform: ⌘ on macOS, Ctrl elsewhere (`${modKey}+k` opens the palette). */
export const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'
