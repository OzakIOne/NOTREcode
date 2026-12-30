import type { View } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import type { ComponentName } from '../lang/catalog.ts'
import type { ActionEffect, ActionValue, BindingValue, Json, Value } from '../lang/types.ts'

/**
 * The seam every NOTREui component renders through. A renderer is a pure function of its evaluated arguments and the
 * card's presentation state: it never runs an Effect, never reads the DOM and never keeps a closure over state. Every
 * press becomes a message the card island (`card.ts`) handles, so the same renderer draws the live card, the expand
 * dialog, a read-only saved card, a scene and a test.
 */

/** What a renderer may draw: one node, several, or nothing (an argument it cannot read is left out, never thrown). */
export type Drawn<M> = View.Content<M> | ReadonlyArray<View.Content<M> | string> | string | null

export interface RenderContext<M> {
  readonly h: Html.H<M>
  /** The enclosing card title already labels this single body component. */
  readonly soleCardBody?: boolean
  /**
   * Draws a nested value: a component, a list of them, or text. `key` names the child within this node (an index or a
   * role), so presentation state stays put when siblings change. Unknown components are dropped.
   */
  readonly render: (value: Value | undefined, key: string, soleCardBody?: boolean) => ReadonlyArray<View.Content<M> | string>
  /** This node's stable path in the card (`root/2/0`): the prefix of every presentation key it uses. */
  readonly path: string
  /**
   * The card was answered in `once` mode (or is a read-only saved copy): every control is disabled. Tabs, accordions
   * and pagination keep working, so a locked card can still be read.
   */
  readonly locked: boolean
  /** Presentation state (open tab, page, search text, touched fields, slider drag) under `key`, `undefined` until set. */
  readonly ui: (key: string) => Json | undefined
  /** The message that sets presentation state. Keys are this node's `path` plus a suffix (`${ctx.path}:tab`). */
  readonly setUi: (key: string, value: Json) => M
  /**
   * The message a press sends: runs `action` when there is one, otherwise sends `fallback` as the person's reply (an
   * `Button` without an action replies its own label). `label` marks what was pressed, so the card can show the pick.
   */
  readonly act: (input: { readonly action: ActionValue | null; readonly fallback?: string | undefined; readonly label?: string | undefined }) => M
  /**
   * What `action` would do if pressed now, run against the card's current state and thrown away: a button says the
   * reply it sends and the host it opens before the press. Absent where nothing runs (a saved card): it says nothing.
   */
  readonly effects?: ((action: ActionValue) => ReadonlyArray<ActionEffect>) | undefined
  /** The message that writes an input's value through its `$var` / `@var` binding. */
  readonly bind: (binding: BindingValue, value: Json) => M
  /** The message that copies text through the page's clipboard (Code, DiffCard, Copy CSV, Link, Sources). */
  readonly copy: (text: string) => M
  /**
   * Opens a workspace file a card names (a test failure's location, a changed file): the opener's title and the message
   * that runs it. Absent where nothing opens (a saved card): the file stays plain text.
   */
  readonly openFile?: (facts: {
    readonly path: string
    readonly line?: number
    readonly change?: boolean
  }) => { readonly title: string; readonly message: M } | null
  /** Labels this card already replied with, newest last: a `Button` marks its own press, `Suggestions` the chip. */
  readonly answered: ReadonlyArray<string>
}

/** One catalog entry: draws a component from its evaluated arguments. */
export type Renderer = <M>(ctx: RenderContext<M>, args: ReadonlyArray<Value>) => Drawn<M>

/** A group of catalog entries by canonical name (`Card`, `LineChart`, …), checked with `satisfies`: a name outside `lang/catalog.ts` does not compile. */
export type Renderers = { readonly [Name in ComponentName]?: Renderer }
