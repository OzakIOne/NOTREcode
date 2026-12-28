import { Schema } from 'effect'

/**
 * One turn as a thread panel's rail counts it (`apps/web` `turnsOf`): a message a person sent, and what answered it until
 * the next one. The panel publishes the rail's own list here, so a view that jumps to a turn lists exactly the turns its
 * rail draws instead of counting the messages again (one concern, one system: the rail already groups them).
 */
export const TurnRef = Schema.Struct({
  /** The place of the message that opened the turn: what a jump shows (`timeline.message.reveal`), loaded on the page or not. */
  seq: Schema.Number,
  /** The person's words, one line, clipped, as the rail's card names the turn. */
  title: Schema.String,
  /** The start of what answered it, clipped, `''` while nothing did. */
  preview: Schema.String,
  /** What the turn did, in DSH's words: `Edited files`, `Ran commands`, `Used tools`, `Answered`, `Error`, `Asked a question`. */
  kind: Schema.String,
})
export type TurnRef = typeof TurnRef.Type

/** The rail's name for a person's message that carried no words (files or a command alone). */
const unnamed = 'User message'

/**
 * What a jump list calls a turn: the person's words, or the start of what answered a message that carried none. A turn
 * whose answer is still empty keeps the rail's name, so a row is never blank.
 */
export const turnName = (turn: TurnRef): string => (turn.title === unnamed && turn.preview !== '' ? turn.preview : turn.title)

/** The turns each thread panel drew last, by panel id. */
const panels = new Map<string, { readonly thread: string; readonly turns: ReadonlyArray<TurnRef> }>()

/**
 * The turns a thread panel publishes for its own islands: the composer's statistics popover lists them and jumps to one
 * (`plugins/usage` `thread-meter`). Keyed by panel id, not one page-wide value, so two thread tabs never read each
 * other's turns: a panel that shows a thread lists its own rail's turns, not the ones of the first panel showing it. A
 * panel draws on every update, and a reader takes the list when it opens, so a write needs no diffing.
 */
export const turnList = {
  /**
   * The turns that panel drew last while it showed that thread, oldest first as the rail draws them; empty while the
   * panel shows another thread, or before its first draw.
   */
  of: ({ panel, thread }: { readonly panel: string; readonly thread: string }): ReadonlyArray<TurnRef> => {
    const shown = panels.get(panel)
    return shown !== undefined && shown.thread === thread ? shown.turns : []
  },
  leave: (panel: string, thread: string): void => {
    if (panels.get(panel)?.thread === thread) panels.delete(panel)
  },
  /** Publishes what that panel's rail counts now. */
  publish: ({ thread, turns, panel }: { readonly panel: string; readonly thread: string; readonly turns: ReadonlyArray<TurnRef> }): void => {
    panels.set(panel, { thread, turns })
  },
}
