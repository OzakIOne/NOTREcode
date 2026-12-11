import { Component, Mount } from '@effect/ui'
import { ListNavigation } from '@effect/ui-kit'
import { Effect, Schema } from 'effect'
import { KeyboardList } from './keyboard-list.ts'

/** Arrow-key steps for lists whose rows hold the focus; kept apart from `keyboard-list.ts` so the palette's boot path skips it. */
export class ListKeys {
  /** The arrows, Home and End step the focus between `row`s; the listener lives on the list, so it goes with it. */
  static readonly navigate = (input: { readonly list: HTMLElement; readonly row: string }) =>
    Effect.sync(() => {
      const navigate = (event: KeyboardEvent) => {
        if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
        if (!(event.target instanceof HTMLElement) || !event.target.matches(input.row)) return
        const rows = [...input.list.querySelectorAll<HTMLElement>(input.row)].filter(item => item.getClientRects().length > 0 && !item.matches(':disabled'))
        const at = rows.indexOf(event.target)
        if (at === -1) return
        const index = ListNavigation.target(event.key, { at, last: rows.length - 1, loop: 'none' })
        const next = index === undefined ? undefined : rows[index]
        if (next === undefined) return
        event.preventDefault()
        next.focus({ preventScroll: true })
        KeyboardList.reveal(next)
      }
      input.list.addEventListener('keydown', navigate)
    })
}

export const NavigateListRows = Mount.make('NavigateListRows', { args: { row: Schema.String } }, (list: HTMLElement, { row }) =>
  ListKeys.navigate({ list, row }).pipe(Effect.as(Component.noop)),
)
