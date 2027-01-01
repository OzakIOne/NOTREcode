import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { classes } from '@notrecode/web-plugin/design'
import { codeSpan } from '@notrecode/web-plugin/markdown-blocks'
import { pageOperations } from '@notrecode/web-plugin/page-sources'
import { Effect, Schema } from 'effect'
import { operationsPanel } from '../ui-metadata.ts'

/**
 * An operation id an answer writes as inline code (`runs.list`, `agent.interrupt`), as DSH draws a code-surface reference
 * (dshfiles chat `inline-references.tsx`): the same code span, in the accent, opening the Operations panel on that
 * operation. A slot item of `markdown.inline:code`, drawn only for operation-shaped spans; one the page's enabled plugins
 * do not serve (`pageOperations`: `foo.ts`, a removed operation) stays code.
 *
 * The boot list names only the ids a page can call (`ui.operations`), while the Operations panel shows every operation,
 * those served in-process only too. An id missing from the list is looked up once (`operations.explain`, the read the
 * panel makes when the row opens), and the answer is kept for the page, so the boot answer does not grow for the chips.
 */

export const Message = UiSchema.TaggedEnum({
  /** The span's text, and whether the page serves an operation of that id. */
  Params: { id: Schema.String, known: Schema.Boolean },
  Clicked: {},
})

/** What the lookup answered for an id the boot list does not name, for the page's life: the generation rarely changes. */
const looked = new Map<string, boolean>()

export class ReadParams extends Command.Service<ReadParams>()('operation-chip/ReadParams', { args: {}, success: Message }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* IslandParams
      const client = yield* KernelClient

      return () => {
        const id = params['value'] ?? ''
        if (id === '') return Effect.succeed(Message.Params({ id, known: false }))
        if (pageOperations.serves([id])) return Effect.succeed(Message.Params({ id, known: true }))
        const kept = looked.get(id)
        if (kept !== undefined) return Effect.succeed(Message.Params({ id, known: kept }))

        return client.invokeById('operations.explain', { operation: id }, { readOnly: true, keep: true }).pipe(
          Effect.match({ onSuccess: () => true, onFailure: () => false }),
          Effect.tap(known => Effect.sync(() => looked.set(id, known))),
          Effect.map(known => Message.Params({ id, known })),
        )
      }
    }),
  )
}

const styles = {
  chip: css.class({
    borderWidth: 0,
    color: 'accent-ink',
    lineHeight: 'inherit',
    cursor: 'pointer',
    textUnderlineOffset: '2px',
    _hover: { textDecoration: 'underline' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '1px' },
  }),
}

const Model = Schema.Struct({ id: Schema.String, known: Schema.Boolean })

const Def = Html.component({ name: 'OperationChip', model: Model, message: Message, events: IslandEvents })

export const OperationChipNoDeps = Def.make({
  init: $ => $.set({ id: '', known: false }).run(ReadParams.make()),
  update: {
    Params: ($, { id, known }) => $.evolve({ id, known }),
    Clicked: $ => $.emit(IslandEvents.OpenPanel({ kind: operationsPanel.id, params: { operation: $.model.id } })),
  },
  view: (h, model) =>
    model.known
      ? h.button
          .attr('type', 'button')
          .class(classes(codeSpan, styles.chip))
          .attr('data-operation-chip', model.id)
          .attr('data-tip', 'Open in Operations')
          .attr('aria-label', `Operation ${model.id}: open in Operations`)
          .on('click', Message.Clicked())
          .children(model.id)
      : h.code.class(codeSpan).children(model.id),
})

export const OperationChip = OperationChipNoDeps.pipe(Component.provide([ReadParams.layer], { local: true }))

export default { component: OperationChip, events: IslandEvents } satisfies IslandModule
