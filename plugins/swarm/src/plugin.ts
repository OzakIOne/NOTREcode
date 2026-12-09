import { backlogGet } from '@maocode/backlog/contracts'
import { contribute, definePlugin, Kernel, type KernelShape, whenLoaded } from '@maocode/kernel'
import { vcsLog } from '@maocode/workspace-jj/contracts'
import { workstreamNodes } from '@maocode/workstream/contracts'
import { Context, Effect, Layer, Option, Schema } from 'effect'
import { Digest } from 'effect/crypto'
import { defaultSwarmAgents, operations, SwarmOptions, swarmPlan, SwarmRefused, type SwarmPacket, SwarmPacketRecord } from './contracts.ts'
import { exposures } from './exposures.ts'
import { SwarmPlan } from './plan.ts'

/** The bytes a digest hashes: UTF-8 text, so the encoding is the same on every runtime. */
const encoder = new TextEncoder()

/** The canonical JSON of the packet the digest covers: field order fixed by the Schema, equal data is equal bytes. */
const encodeCanonical = Schema.encodeSync(Schema.toCodecJson(SwarmPacketRecord))

/** A failure another plugin answered, read for the one line a refusal can show without its whole cause. */
const FailureShape = Schema.Struct({ _tag: Schema.optionalKey(Schema.String), message: Schema.optionalKey(Schema.String) })
const decodeFailure = Schema.decodeUnknownOption(FailureShape)

const describeFailure = (error: unknown): string => {
  const named = Option.getOrUndefined(decodeFailure(error))
  if (named === undefined) return 'the read failed'
  return named.message ?? named._tag ?? 'the read failed'
}

/**
 * Swarm (`swarm.*`). S1 ships the plan only: a packet is validated and planned, and nothing is started. The live reads
 * are the repository's landing tip (`vcs.log`), the backlog item (`backlog.get`) and the work ids (`workstream.nodes`),
 * each a query another plugin owns; the plan itself is pure. The plugin is off until an installation enables it
 * (`plugins.builtin.swarm.enabled`).
 */
export const swarmPlugin = (options: SwarmOptions = {}) =>
  definePlugin({
    id: 'swarm',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      const settings = yield* Schema.decodeUnknownEffect(SwarmOptions)(options)
      const maxAgents = settings.maxAgents ?? defaultSwarmAgents
      // A digest hashes the packet's canonical bytes: WebCrypto when the runtime provides it, the same implementation the
      // plugin host records content hashes with otherwise.
      const provided = yield* Effect.serviceOption(Digest.Digest)
      const digest = Option.isSome(provided) ? provided.value : Context.get(yield* Layer.build(Digest.layerWebCrypto), Digest.Digest)

      /** The backlog item a packet names, read once; a missing or unreadable one refuses the packet by name. */
      const readItem = (kernel: KernelShape, itemId: string) =>
        kernel.invoke(backlogGet, { id: itemId }).pipe(
          Effect.map(detail => ({ id: detail.item.id, title: detail.item.title })),
          Effect.mapError(
            error =>
              new SwarmRefused({
                message: `the packet names backlog item ${itemId}, which could not be read: ${describeFailure(error)}`,
                hint: 'Check the id with `mao backlog list`, or drop `itemId` from the packet: a swarm attaches to an item that exists.',
              }),
          ),
        )

      /** The work ids the packet serves, refused together when a work file holds none of them. */
      const readWork = (kernel: KernelShape, repository: string, ids: ReadonlyArray<string>) =>
        kernel.invoke(workstreamNodes, { root: repository }).pipe(
          Effect.flatMap(read => {
            const missing = ids.filter(id => !read.nodes.some(node => node.id === id))
            if (missing.length > 0)
              return Effect.fail(
                new SwarmRefused({
                  message: `no work file of ${repository} holds ${missing.join(', ')}`,
                  hint: 'Check each id (`^id` on a checklist line, `id:` in front matter): `mao workstream nodes` lists what the work files hold.',
                }),
              )
            const byId = new Map(read.nodes.map(node => [node.id, node]))
            return Effect.succeed(
              ids.flatMap(id => {
                const node = byId.get(id)
                return node === undefined ? [] : [{ id: node.id, kind: node.kind, title: node.title, path: node.path }]
              }),
            )
          }),
          Effect.mapError(error =>
            error instanceof SwarmRefused
              ? error
              : new SwarmRefused({
                  message: `the work ids could not be read in ${repository}: ${describeFailure(error)}`,
                  hint: 'Check that the workstream plugin is enabled and the repository holds `plans/`, then plan again.',
                }),
          ),
        )

      /** The landing bookmark's live tip, or the refusal that says the packet is stale or the bookmark unreadable. */
      const liveTip = (kernel: KernelShape, input: SwarmPacket) =>
        kernel.invoke(vcsLog, { root: input.repository, revset: input.landing, limit: 1 }).pipe(
          Effect.flatMap(read => {
            const head = read.revisions.at(0)
            if (head === undefined)
              return Effect.fail(
                new SwarmRefused({
                  message: `landing ${input.landing} names no revision in ${input.repository}`,
                  hint: `Create it (\`jj bookmark create ${input.landing} -r ${input.base}\`) or name the bookmark the swarm lands on.`,
                }),
              )
            if (head.conflict)
              return Effect.fail(
                new SwarmRefused({
                  message: `landing ${input.landing} is conflicted`,
                  hint: `Resolve the bookmark's conflict (\`jj bookmark set ${input.landing} -r <revision>\`), then plan again.`,
                }),
              )
            if (head.commitId !== input.base)
              return Effect.fail(
                new SwarmRefused({
                  message: `the packet is stale: landing ${input.landing} is at ${head.commitId}, not ${input.base}`,
                  hint: `Plan again against ${head.commitId} (base ${head.commitId}), or move \`${input.landing}\` back to ${input.base}: a packet planned on another tip lands on files nobody planned.`,
                }),
              )
            return Effect.succeed(head.commitId)
          }),
          Effect.mapError(error =>
            error instanceof SwarmRefused
              ? error
              : new SwarmRefused({
                  message: `landing ${input.landing} could not be read in ${input.repository}: ${describeFailure(error)}`,
                  hint: 'Check the repository path and the bookmark name, or plan again with `--repository <path> --landing <bookmark>`.',
                }),
          ),
        )

      const plan = (input: SwarmPacket) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const refusal = SwarmPlan.refusalOf(input, maxAgents)
          if (refusal !== null) return yield* refusal
          const shape = SwarmPlan.plannedOf(input)
          // The live reads come after the packet's own refusals: nothing is read for a packet that cannot run anyway.
          yield* liveTip(kernel, input)
          const item = input.itemId === undefined ? null : yield* readItem(kernel, input.itemId)
          const work = input.workItems === undefined || input.workItems.length === 0 ? [] : yield* readWork(kernel, input.repository, input.workItems)
          const hash = yield* digest.digestHex(Digest.sha256, encoder.encode(JSON.stringify(encodeCanonical(shape.packet))))
          return {
            ...shape.packet,
            digest: hash,
            layers: [...shape.layers],
            startOrder: [...shape.startOrder],
            estimate: shape.estimate,
            item,
            work,
          }
        }).pipe(
          Effect.withSpan('swarm plan', {
            attributes: { tasks: input.tasks.length, maxAgents },
          }),
        )

      return [contribute(swarmPlan).impl({ name: 'packet', strength: 'default', run: plan }), whenLoaded(exposures)]
    }),
  })
