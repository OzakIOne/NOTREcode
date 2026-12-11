import { Command, Component, Mount } from '@effect/ui'
import { HtmlCommand } from '@effect/ui/html'
import { Effect, Schema, Stream } from 'effect'

const nearest = { block: 'nearest', inline: 'nearest', behavior: 'instant' } as const

/** One way every list keeps the row the keys are on in view: scroll just enough, at once, never past the list. */
export class KeyboardList {
  static readonly reveal = (row: Element | null | undefined) => row?.scrollIntoView?.(nearest)

  /** Focus a row a list's model moved to, then scroll it into view the same way. */
  static readonly focusRow = (ref: Parameters<typeof HtmlCommand.Focus.make>[0]['ref']) =>
    [
      HtmlCommand.Focus.make({ ref, options: { preventScroll: true } }).pipe(Command.asNoop),
      HtmlCommand.ScrollIntoView.make({ ref, options: nearest }).pipe(Command.asNoop),
    ] as const
}

export const RevealListRow = Command.make('RevealListRow', { args: { id: Schema.String } }, ({ id }) =>
  Effect.sync(() => KeyboardList.reveal(globalThis.document?.getElementById(id))),
)

/** Reveal the committed highlight without transferring focus from the list's input. */
export const RevealActiveListRow = Mount.make('RevealActiveListRow', { args: { id: Schema.String } }, (list: Element, initial, changes) =>
  Stream.runForEach(Stream.concat(Stream.make(initial), changes), ({ id }) =>
    Effect.callback<void>(resume => {
      if (id === '') return resume(Effect.void)
      const frame = requestAnimationFrame(() => {
        const row = list.ownerDocument.getElementById(id)
        if (row !== null && list.contains(row)) KeyboardList.reveal(row)
        resume(Effect.void)
      })
      return Effect.sync(() => cancelAnimationFrame(frame))
    }),
  ).pipe(Effect.as(Component.noop)),
)
