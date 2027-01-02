import { Schema } from 'effect'

/** One recorded key stroke: Mod and/or Alt, optional Shift, then a letter or digit (`chordOf` in the page). */
export const RecordedStroke = Schema.String.check(Schema.isPattern(/^(?:(?:Mod\+)?(?:Alt\+)?(?:Shift\+)?[A-Z0-9])$/u)).check(
  Schema.makeFilter((stroke: string) => (/Mod|Alt/u.test(stroke) ? undefined : 'a single recorded key holds Mod or Alt')),
)

/** A page command id (`page.<group>.<command>`), as `PageCommand.id` spells it. */
export const PageCommandId = Schema.String.check(Schema.isPattern(/^page(\.[a-z][a-z0-9]*){2,}$/))

/** One of the keys the page answers itself: the stroke and the page command it runs. */
export interface PageDefaultBinding {
  readonly keys: string
  readonly command: string
}

/** The page's own keys, in the order `key-bindings.ts` lists them. */
export const pageDefaultBindings: ReadonlyArray<PageDefaultBinding> = [
  { keys: 'Mod+K', command: 'palette.open' },
  { keys: 'Mod+F', command: 'thread.find' },
  { keys: 'Mod+Alt+I', command: 'thread.status' },
  { keys: 'Mod+Alt+S', command: 'thread.side.focus' },
  { keys: 'Mod+Alt+Shift+S', command: 'thread.side.close' },
  { keys: '?', command: 'shortcuts.open' },
  { keys: 'G N', command: 'thread.new' },
  { keys: 'G S', command: 'settings.open' },
  { keys: 'G M', command: 'thread.messages' },
  { keys: '/', command: 'threads.search.focus' },
  { keys: 'Alt+ArrowUp', command: 'thread.previous' },
  { keys: 'Alt+ArrowDown', command: 'thread.next' },
]

/**
 * The strokes the page keeps for itself and the browser: its own defaults, the keys a browser owns, and the Escape and
 * modifier chords the page never gives away. A plugin command may not claim one, and until S2a a person may not either.
 */
export const pageRefusedStrokes: ReadonlyArray<string> = [
  ...new Set([
    ...pageDefaultBindings.map(binding => binding.keys),
    'Escape',
    'Mod+.',
    'Mod+Enter',
    'Alt+Enter',
    'Shift+Enter',
    ...['A', 'C', 'F', 'L', 'N', 'Q', 'R', 'T', 'V', 'W', 'X', 'Z'].map(key => `Mod+${key}`),
  ]),
]
