import { type AnyOperation, type KernelShape, OperationDenied, type Participant, type WireError } from '@maocode/kernel'
import { Effect } from 'effect'

/**
 * Which operations a server serves. `invokeEncoded` reaches every registered operation, so each server names its own
 * set: a list of operation ids, or a predicate over the operation and the authenticated participant. Nothing else is
 * reachable.
 */
export type Exposure = ReadonlyArray<string> | ((operation: AnyOperation, participant: Participant) => boolean)

/**
 * The refusal for an operation this server does not serve. A credential's own ceiling answers with the same value for
 * an operation it may not call, so a caller cannot tell "not exposed" from "exposed, but not to this credential".
 */
const notExposed = (operationId: string) =>
  new OperationDenied({
    operationId,
    by: 'transport',
    reason: `${operationId} is not exposed by this server`,
    // The operation id and the setting key live inside the command a person pastes, never in the sentence around it.
    hint: `Add it to the exposed list with \`mao config set server.expose '["@default","${operationId}"]'\`, or call it in-process.`,
  })

/** Whether a credential's ceiling allows this operation. A credential without one is restricted only by the exposure. */
const withinCeiling = (options: { readonly ceiling: ReadonlySet<string> | undefined; readonly operationId: string }): boolean =>
  options.ceiling === undefined || options.ceiling.has(options.operationId)

/** Checked on every call against the current generation, so a predicate sees operations added by a reload. */
export const ensureExposed = (options: {
  readonly kernel: KernelShape
  readonly exposure: Exposure
  readonly operationId: string
  readonly participant: Participant
  /**
   * The credential's own ceiling (`Authenticated.ceiling`): the most it may call whatever the exposure serves. An
   * operation outside it is refused as not exposed, in the same words, so the caller learns nothing it did not know.
   */
  readonly ceiling?: ReadonlySet<string> | undefined
}): Effect.Effect<void, WireError> => {
  const exposure = options.exposure
  if (!withinCeiling({ ceiling: options.ceiling, operationId: options.operationId })) return Effect.fail(notExposed(options.operationId))
  if (typeof exposure !== 'function') return exposure.includes(options.operationId) ? Effect.void : Effect.fail(notExposed(options.operationId))
  // An unknown operation is reported like an unexposed one, so a caller cannot probe which operations exist.
  return options.kernel.operation(options.operationId).pipe(
    Effect.catchTag('ResolutionError', () => Effect.fail(notExposed(options.operationId))),
    Effect.flatMap(operation => (exposure(operation, options.participant) ? Effect.void : Effect.fail(notExposed(options.operationId)))),
  )
}
