/**
 * When a slot item draws (`SlotItem.when`, plugin-ui-kit S7, after VS Code's `when` clauses): clauses over the params the
 * slot's host hands its items (`{ threadId, inPanel }` on a thread row, `{ at }` on a timeline row), every one of which
 * must hold. The shell evaluates them before it loads the item's code, so an item that has nothing to say on a row costs
 * nothing there.
 */
import type { Schema } from 'effect'
import { slotPatterns } from './slot-patterns.ts'

/** The params a slot's host hands its items: text from a view (`IslandParams`), JSON from a panel's stored params. */
type SlotParams = Readonly<Record<string, Schema.Json | undefined>>

/**
 * One clause: the param `equals` a text, is `not` it, starts with `prefix` or `matches` a regular expression. The
 * contract (`ui.ts`) refuses a clause naming none or several, and a pattern that does not compile.
 */
interface SlotWhenClause {
  readonly param: string
  readonly equals?: string
  readonly not?: string
  readonly prefix?: string
  readonly matches?: string
}

/** Whether an item with `when` draws for `params`: no `when` always draws; a missing param reads as `''`. */
export const slotWhenHolds = (options: { readonly when: ReadonlyArray<SlotWhenClause> | undefined; readonly params: SlotParams }): boolean =>
  options.when?.every(clause => {
    const value = String(options.params[clause.param] ?? '')
    if (clause.prefix !== undefined) return value.startsWith(clause.prefix)
    if (clause.matches !== undefined) return slotPatterns.get(clause.matches)?.test(value) ?? false
    return clause.equals === undefined ? value !== clause.not : value === clause.equals
  }) ?? true
