import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, Option, Schema } from 'effect'
import { ApprovalMode } from './approvals.ts'
import { resolveSetting } from './config-resolve.ts'

const decodeMode = Schema.decodeUnknownEffect(Schema.Struct({ mode: Schema.String }))

/**
 * The approval mode for the caller's scope: what `operation` (the approvals plugin's own read, named by the plugin that
 * asks) answers when it is loaded (thread, project, then installation), else the effective `approvals.mode` through `config.resolve`, else `ask`.
 */
export const effectiveMode = Effect.fn('approval mode read')(
  function* (operation: string) {
    const kernel = yield* Kernel
    const registered = yield* Effect.option(kernel.operation(operation))
    if (registered._tag === 'None') return Option.getOrElse(yield* resolveSetting({ key: 'approvals.mode', schema: ApprovalMode }), (): string => 'ask')
    const output = yield* kernel.invokeEncoded(operation, {})

    return (yield* decodeMode(output)).mode
  },
  Effect.orElseSucceed(() => 'ask'),
)
