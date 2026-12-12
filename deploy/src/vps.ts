import * as NodeServices from '@effect/platform-node/NodeServices'
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import { type ProfileOptions, Runtime, server } from '@maocode/runtime'
import { Effect, Layer } from 'effect'

/** Logs what the installation is and where it listens, once the server is bound; the process then stays up. */
const announce = Layer.effectDiscard(
  Effect.gen(function* () {
    const runtime = yield* Runtime
    const info = yield* runtime.info
    yield* Effect.logInfo(`maocode VPS listening on ${info.server?.url ?? 'no server'} (home ${info.home}, sqlite ${info.sqlite})`)
  }),
)

/**
 * The VPS profile: the runtime's `server` profile (kernel, SQLite on Node, built-ins, transport) on `NodeServices`.
 * Configuration and secrets come from the environment and `<NOTRECODE_HOME>/config.json`, as for every runtime entry.
 * `project: null` by default: a server installation serves its own threads, not the repository it was started from.
 */
export const vpsLayer = (options: ProfileOptions = {}) =>
  announce.pipe(Layer.provideMerge(server({ ...options, project: options.project ?? null })), Layer.provide(NodeServices.layer))

if (import.meta.main) vpsLayer().pipe(Layer.launch, NodeRuntime.runMain)
