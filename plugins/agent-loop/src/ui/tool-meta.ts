import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Clock, Effect, Schema } from 'effect'
import { ToolTiming, turnsTiming } from '../turn-summary-contracts.ts'

/**
 * How long each tool call took, beside its row (`timeline.tool.meta`), reimplementing `@dshfiles/tool-meta`'s meta line
 * (MIT, React): "1.2s", or "running" until the call ends; the start is the label's tooltip. The slot passes
 * `{ threadId, callId, status }`. Every row of a thread shares one `turns.timing` read for a few seconds, and a running
 * call reads again every 2 s until it ends. A reread never takes the read it already saw, and a row the timeline says
 * ended (`done` or `failed`) shows no cached "running": that read predates the end, so it reads again at once.
 */

const freshMillis = 3_000

interface SharedRead {
  readonly at: number
  readonly calls: Effect.Effect<ReadonlyArray<ToolTiming>, unknown>
}

/** One read per thread, shared by its rows while fresh: a timeline of 40 calls asks once, not 40 times. */
const reads = new Map<string, SharedRead>()

const sharedRead = Effect.fn('tool timing read')(function* (input: {
  readonly client: (typeof KernelClient)['Service']
  readonly threadId: string
  readonly newerThan: number
}) {
  const now = yield* Clock.currentTimeMillis
  const known = reads.get(input.threadId)
  if (known !== undefined && known.at > input.newerThan && now - known.at < freshMillis) return known
  const calls = yield* Effect.cached(input.client.invoke(turnsTiming, { threadId: input.threadId, limit: 20 }).pipe(Effect.map(output => output.calls)))
  const shared = { at: Math.max(now, input.newerThan + 1), calls }
  reads.set(input.threadId, shared)

  return shared
})

export const ToolMetaMessage = UiSchema.TaggedEnum({
  Loaded: { timing: Schema.NullOr(ToolTiming), readAt: Schema.Number, settled: Schema.Boolean },
})

/** The call's timing after `delayMs`, and when that read was made; `null` when the journal does not know it (yet). */
export class ReadTiming extends Command.Service<ReadTiming>()('tool-meta/Read', {
  args: { delayMs: Schema.Number, newerThan: Schema.Number },
  success: ToolMetaMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* IslandParams
      const client = yield* KernelClient
      const threadId = params['threadId'] ?? ''
      const callId = params['callId'] ?? ''
      const settled = params['status'] === 'done' || params['status'] === 'failed'

      return ({ delayMs, newerThan }) =>
        Effect.sleep(delayMs).pipe(
          Effect.andThen(sharedRead({ client, threadId, newerThan })),
          Effect.flatMap(shared =>
            Effect.match(shared.calls, {
              onSuccess: calls => ToolMetaMessage.Loaded({ timing: calls.find(call => call.callId === callId) ?? null, readAt: shared.at, settled }),
              onFailure: () => ToolMetaMessage.Loaded({ timing: null, readAt: shared.at, settled }),
            }),
          ),
        )
    }),
  )
}

/** The timeline says the call ended but the read does not have its end yet: the read is older than the end. */
const behind = (timing: ToolTiming | null, settled: boolean): boolean => settled && (timing === null || timing.endedAt === null)

/** A running call reads again until it ends; one the journal does not know yet is retried a few times, then dropped. */
const readsAgain = (timing: ToolTiming | null, tries: number): boolean => (timing === null ? tries < 3 : timing.endedAt === null)

const durationOf = (ms: number): string =>
  ms < 1000
    ? `${ms}ms`
    : ms < 60_000
      ? `${(ms / 1000).toFixed(1)}s`
      : `${Math.floor(ms / 60_000)}m ${String(Math.round((ms % 60_000) / 1000)).padStart(2, '0')}s`

/** What the row's meta says: the duration, or that the call still runs; `null` before it started. */
const metaOf = (timing: ToolTiming | null, settled: boolean) =>
  timing === null || timing.startedAt === null || behind(timing, settled)
    ? null
    : {
        state: timing.durationMs === null ? 'running' : 'done',
        text: timing.durationMs === null ? 'running' : durationOf(timing.durationMs),
        title: new Date(timing.startedAt).toISOString(),
      }

const ToolMetaModel = Schema.Struct({ timing: Schema.NullOr(ToolTiming), tries: Schema.Number, settled: Schema.Boolean })

const Def = Html.component({ name: 'ToolTiming', model: ToolMetaModel, message: ToolMetaMessage, events: IslandEvents })

export const ToolMetaNoDeps = Def.make({
  init: $ => $.set({ timing: null, tries: 0, settled: false }).run(ReadTiming.make({ delayMs: 0, newerThan: 0 })),
  update: {
    Loaded: ($, { timing, readAt, settled }) => {
      const tries = $.model.tries + 1
      const next = $.set({ timing, tries, settled })
      // A read behind the timeline is retried at once, then briefly while the journal catches up.
      if (behind(timing, settled)) return tries < 6 ? next.run(ReadTiming.make({ delayMs: tries === 1 ? 0 : 500, newerThan: readAt })) : next
      return readsAgain(timing, tries) ? next.run(ReadTiming.make({ delayMs: 2_000, newerThan: readAt })) : next
    },
  },
  view: (h, model) => {
    const meta = metaOf(model.timing, model.settled)
    if (meta === null) return h.span.attr('data-tool-timing', 'empty')
    return h.span.attr('data-tool-timing', meta.state).attr('data-tip', meta.title).children(meta.text)
  },
})

/** Each row reads its own slot's call (`local`); the read itself is shared per thread above. */
export const ToolMeta = ToolMetaNoDeps.pipe(Component.provide([ReadTiming.layer], { local: true }))

export default { component: ToolMeta, events: IslandEvents } satisfies IslandModule
