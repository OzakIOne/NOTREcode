import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { PreviewCard } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { TextKit } from '@notrecode/runtime-contracts/text'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { Connection, KernelClient } from '@notrecode/web-plugin/client'
import { classes, idText } from '@notrecode/web-plugin/design'
import { codeSpan } from '@notrecode/web-plugin/markdown-blocks'
import { chipStyles } from '@notrecode/web-plugin/reference-chip'
import { Clock, Effect, Option, Predicate, Schema } from 'effect'
import { HeldRun, type RunDetail, RunState, runsGet } from '../contracts.ts'
import { runsPanel } from '../ui-metadata.ts'
import { runMarkOf, runShortId } from './run-states.ts'

/**
 * A run id an answer writes as inline code (a bare UUID no thread answered), drawn as Linear draws an issue mention and
 * GitHub a check: the state's mark first, then what the run is — the title of the thread it drove, or its kind when it is
 * a run of the thread being read — never the raw id, which moves to the hover card with the kind, state, age and the
 * failure's first line. With no name to show, the mark and the id's first eight characters. A click opens the Runs panel
 * on it. A slot item of `markdown.inline:code`; the timeline offers a UUID here only once it is known to be no thread. An
 * id `runs.get` finds no run for stays code. The card reads the run again as it opens, so a running mark never goes stale.
 */

const Found = Schema.Struct({
  kind: Schema.String,
  state: RunState,
  threadId: Schema.NullOr(Schema.String),
  reason: Schema.NullOr(Schema.String),
  updatedAt: Schema.Number,
  held: Schema.optionalKey(HeldRun),
  /** The title of the thread the run drove, when it is another thread's and that thread answered; `''` otherwise. */
  title: Schema.String,
  /** When this read answered: the age is measured from it. */
  readAt: Schema.Number,
})
type Found = typeof Found.Type

export const Message = UiSchema.TaggedEnum({
  /** The id the timeline handed over and the thread being read. */
  Params: { runId: Schema.String, reading: Schema.String },
  Resolved: { found: Found },
  Missing: {},
  Clicked: {},
  RequestedOpen: {},
  RequestedClose: {},
})

export class ReadParams extends Command.Service<ReadParams>()('run-chip/ReadParams', { args: {}, success: Message }) {
  static readonly layer = this.toLayer(
    Effect.map(IslandParams, params => () => Effect.succeed(Message.Params({ runId: params['value'] ?? '', reading: params['threadId'] ?? '' }))),
  )
}

// Inline UUIDs can name messages or threads. Remember only a confirmed miss on this page's connection.
// Bound its lifetime too, since a caller can supply a run id before the run starts.
const missing = new WeakMap<KernelClient['Service'], Map<string, number>>()

export const readChipRun = Effect.fn('run chip read')(function* (client: KernelClient['Service'], runId: string) {
  const page = Connection.of(client)
  const absent = missing.get(page) ?? new Map<string, number>()
  missing.set(page, absent)
  const now = yield* Clock.currentTimeMillis
  const until = absent.get(runId)
  if (until !== undefined && until > now) return Option.none<RunDetail>()
  absent.delete(runId)

  return yield* client.invoke(runsGet, { runId }).pipe(
    Effect.tapError(error =>
      Effect.sync(() => {
        if (!Predicate.isTagged(error, 'RunNotFound')) return
        const oldest = absent.keys().next()
        if (absent.size >= 1000 && !oldest.done) absent.delete(oldest.value)
        absent.set(runId, now + 60_000)
      }),
    ),
    Effect.option,
  )
})

const ThreadTitle = Schema.Struct({ title: Schema.String })

/**
 * The run behind the id (`runs.get`), and the title of the thread it drove when that is not the thread being read, by
 * operation id so the threads plugin stays an optional peer. Any refusal of the run reads as "no such run".
 */
export class Resolve extends Command.Service<Resolve>()('run-chip/Resolve', { args: { runId: Schema.String, reading: Schema.String }, success: Message }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ runId, reading }) =>
        Effect.gen(function* () {
          const run = yield* readChipRun(client, runId)
          if (Option.isNone(run)) return Message.Missing()
          const other = run.value.threadId !== null && run.value.threadId !== reading ? run.value.threadId : null
          const title =
            other === null
              ? ''
              : yield* client.invokeById('threads.get', { thread: other }).pipe(
                  Effect.flatMap(Schema.decodeUnknownEffect(ThreadTitle)),
                  Effect.map(thread => thread.title),
                  Effect.orElseSucceed(() => ''),
                )
          const readAt = yield* Clock.currentTimeMillis

          return Message.Resolved({
            found: {
              kind: run.value.kind,
              state: run.value.state,
              threadId: run.value.threadId,
              reason: run.value.reason,
              updatedAt: run.value.updatedAt,
              ...(run.value.held === undefined ? {} : { held: run.value.held }),
              title,
              readAt,
            },
          })
        })
    }),
  )
}

const styles = {
  glyph: css.class({ flex: 'none' }),
  positioner: css.class({ margin: 0, padding: 0, border: 0, backgroundColor: 'transparent', overflow: 'visible', outline: 'none' }),
  popup: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.5,
    maxWidth: 'min(420px, 92vw)',
    paddingBlock: 1,
    paddingInline: 1.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    color: 'fg',
    boxShadow: 'popover',
    fontSize: 'sm',
  }),
  line: css.class({ margin: 0 }),
  meta: css.class({ margin: 0, color: 'fg-muted' }),
  reason: css.class({ margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
}

const Model = Schema.Struct({ runId: Schema.String, reading: Schema.String, found: Schema.NullOr(Found), open: Schema.Boolean })
type Model = typeof Model.Type

const Def = Html.component({ name: 'RunChip', model: Model, message: Message, events: IslandEvents })

/** What the run is: its kind when it is the read thread's own (or no thread's), its thread's title, else nothing. */
const nameOf = (model: Model, found: Found): string => (found.threadId === null || found.threadId === model.reading ? found.kind : found.title)

const cardBody = <M>(h: Html.H<M>, model: Model, found: Found) => {
  const mark = runMarkOf(found)
  const reason = found.reason?.split('\n')[0]?.trim() ?? ''
  return [
    h.p.class(classes(styles.line, idText)).attr('data-run-card-id', '').children(model.runId),
    h.p.class(styles.meta).children(`${found.kind} · ${mark.word} · ${TextKit.age({ now: found.readAt, at: found.updatedAt, style: 'detail' })}`),
    (found.held?.why ?? reason) !== '' &&
      h.p
        .class(classes(styles.reason, mark.reasonTone))
        .attr('data-run-card-reason', '')
        .children(found.held?.why ?? reason),
  ]
}

export const RunChipNoDeps = Def.make({
  init: $ => $.set({ runId: '', reading: '', found: null, open: false }).run(ReadParams.make()),
  update: {
    Params: ($, { runId, reading }) => (runId === '' ? $ : $.evolve({ runId, reading }).run(Resolve.make({ runId, reading }))),
    Resolved: ($, { found }) => $.evolve({ found }),
    // A run already drawn keeps its chip when a later read fails: only a first read that finds nothing leaves code.
    Missing: $ => $,
    Clicked: $ => $.evolve({ open: false }).emit(IslandEvents.OpenPanel({ kind: runsPanel.id, params: { runId: $.model.runId } })),
    RequestedOpen: $ => $.evolve({ open: true }).run(Resolve.make({ runId: $.model.runId, reading: $.model.reading })),
    RequestedClose: $ => $.evolve({ open: false }),
  },
  view: (h, model) => {
    const found = model.found
    if (found === null) return h.code.class(codeSpan).children(model.runId)
    const mark = runMarkOf(found)
    const name = nameOf(model, found)
    const label = name === '' ? runShortId(model.runId) : name
    return PreviewCard(h, {
      key: 'run-card',
      props: { open: model.open, side: 'top', align: 'start', sideOffset: 6, collisionPadding: 8 },
      onEmit: { RequestedOpen: () => Message.RequestedOpen(), RequestedClose: () => Message.RequestedClose(), Settled: () => undefined },
      view: card =>
        h.span.children(
          card
            .trigger({ element: h.a })
            .attr('role', 'link')
            .attr('tabindex', '0')
            .attr('data-run-chip', model.runId)
            .attr('data-run-state', found.state)
            .attr('aria-label', `${label}, ${mark.word} run: open in Runs`)
            .class(chipStyles.chip)
            .on('click', Message.Clicked())
            .on('keydown', ({ key }) => (key === 'Enter' ? Message.Clicked() : undefined))
            .children(
              h.span.class(classes(styles.glyph, mark.tone)).attr('aria-hidden', 'true').children(mark.glyph),
              h.span.class(chipStyles.label).children(label),
            ),
          card.portal(h.div)?.children(
            card.positioner(h.div.class(styles.positioner)).children(
              card
                .popup(h.div.class(styles.popup))
                .attr('data-run-card', model.runId)
                .children(...cardBody(h, model, found)),
            ),
          ),
        ),
    })
  },
})

/** The chip on Effect UI: its reads take this instance's id and thread (`local`), never a sibling chip's. */
export const RunChip = RunChipNoDeps.pipe(Component.provide([ReadParams.layer, Resolve.layer], { local: true }))

export default { component: RunChip, events: IslandEvents } satisfies IslandModule
