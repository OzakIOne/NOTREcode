import { Caller, type CallerShape, type CliFailure, defineCliCommand, failure, isoTime, Output, render } from '@maocode/cli-plugin'
import { Effect, Schema } from 'effect'
import { capabilitiesList } from '../contracts.ts'

/**
 * `runtime.info.home` names this installation's own home: the federation refusal used to read the installation file before
 * booting anything, which a plugin cannot do (`@maocode/runtime` depends on every built-in), so the home comes from the
 * runtime the command already runs in.
 */
const RuntimeHome = Schema.Struct({ home: Schema.String })

const homeOf = (caller: CallerShape) =>
  caller.invokeEncoded('runtime.info', {}).pipe(
    Effect.flatMap(output =>
      Schema.decodeUnknownEffect(RuntimeHome)(output).pipe(
        Effect.mapError(() =>
          failure('runtime.info answered a shape this command does not know', 'Update the CLI so its contracts match the runtime, then retry.'),
        ),
      ),
    ),
    Effect.map(found => found.home),
  )

/**
 * The one refusal when federation is off. It names this installation's own home (so it is right under `MAOCODE_HOME`, not
 * a hardcoded `~/.maocode`), the one command that turns federation on, and how the other person gets the id `--with`
 * wants: QA 2026-11-26, C4.2 named `~/.maocode/config.json` and stopped there.
 */
const federationOff = (directory: string) =>
  failure(
    'federation is not enabled in this installation',
    `Turn it on with \`mao config set federation.enabled true\` (this installation's home: ${directory}), then \`mao serve\` so the other installation can reach you. That teammate gets their id from \`mao federation id\` on their machine; pass it as \`--with\`.`,
  )

/**
 * The two answers that mean "the federation plugin is not loaded here": an in-process kernel has no operation by that id
 * (`ResolutionError` kind `UnknownOperation`), and a server refuses an id it does not serve as unexposed (it reports an
 * unknown operation exactly like an unexposed one, so a caller cannot probe the registry). The plain sentence names
 * neither, so the cause it keeps on `detail` is what a caller can read. Any other failure is real.
 */
const federationUnavailable = (error: CliFailure) => {
  const detail = error.detail ?? ''
  if (!detail.includes('capabilities.list')) return false
  return error.code === 'not_found' ? detail.includes('UnknownOperation') : detail.includes('is not exposed by this server')
}

/** Capabilities other installations granted a participant whose key lives here, with the current host. */
const remoteList = () =>
  Effect.gen(function* () {
    const caller = yield* Caller
    const out = yield* Output
    const held = yield* Effect.result(caller.invoke(capabilitiesList, {}))
    if (held._tag === 'Failure') {
      if (!federationUnavailable(held.failure)) return yield* Effect.fail(held.failure)
      return yield* Effect.fail(federationOff(yield* homeOf(caller)))
    }
    yield* render(
      held.success,
      held.success.length === 0
        ? out.line(
            'no remote threads; ask another installation for an invitation and run `mao accept <invitation>`. You need a participant key here: `mao ops run identities.ensure \'{"name":"you"}\'`.',
          )
        : Effect.forEach(
            held.success,
            capability => out.line(`${capability.resource}\t${capability.host}\t${capability.operations.join(',')}\t${isoTime(capability.expiresAt)}`),
            { discard: true },
          ),
    )
  })

/** Threads another installation shared with a participant whose key lives here: the capabilities this installation holds. */
export const listRemoteThreads = defineCliCommand({ args: Schema.Struct({}), flags: Schema.Struct({}), run: remoteList })
