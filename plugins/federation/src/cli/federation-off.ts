import { type CallerShape, failure } from '@maocode/cli-plugin'
import { Effect, Schema } from 'effect'

/**
 * `runtime.info.home` names this installation's own home: the federation refusal used to read the installation file before
 * booting anything, which a plugin cannot do (`@maocode/runtime` depends on every built-in), so the home comes from the
 * runtime the command already runs in.
 */
const RuntimeHome = Schema.Struct({ home: Schema.String })

export const homeOf = (caller: CallerShape) =>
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
 * The one refusal every federation command gives when the switch is off. It names this installation's own home (so it is
 * right under `NOTRECODE_HOME`, not a hardcoded `~/.maocode`), the one command that turns federation on, and how the other
 * person gets the id `--with` wants: QA 2026-11-26, C4.2 named `~/.maocode/config.json` and stopped there.
 */
export const federationOff = (directory: string) =>
  failure(
    'federation is not enabled in this installation',
    `Turn it on with \`mao config set federation.enabled true\` (this installation's home: ${directory}), then \`mao serve\` so the other installation can reach you. That teammate gets their id from \`mao federation id\` on their machine; pass it as \`--with\`.`,
  )
