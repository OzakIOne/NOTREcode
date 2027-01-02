import { pageDefaultBindings, pageRefusedStrokes } from '@notrecode/runtime-contracts/shortcuts'

export interface StrokeRefusal {
  readonly message: string
  readonly hint: string
}

const pageDefaultKeys = new Set(pageDefaultBindings.map(binding => binding.keys))

/** Why the page refuses a stroke to a person, or undefined when it is free to bind. */
export const strokeRefusal = (stroke: string): StrokeRefusal | undefined => {
  if (!pageRefusedStrokes.includes(stroke)) return undefined
  if (pageDefaultKeys.has(stroke))
    return {
      message: `${stroke} is a page default key, which this version keeps for its own command.`,
      hint: 'Choose another key; replacing the page defaults arrives with Settings › Keyboard shortcuts in a later update.',
    }
  return {
    message: `${stroke} is kept by the page or the browser.`,
    hint: "Choose another key, or an Alt chord; the page keeps Escape, Mod+., Mod+Enter, Alt+Enter, Shift+Enter and the browser's own chords.",
  }
}
