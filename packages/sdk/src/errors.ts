import { ApprovalRequired, InvalidInput, OperationDenied, OperationFailed, PlanDrift, ResolutionError, type InvokeError, type WireError } from '@maocode/kernel'
import { Disconnected, ProtocolError, Unauthenticated } from '@maocode/transport/client'
import { Predicate } from 'effect'

export { ApprovalRequired, InvalidInput, OperationDenied, OperationFailed, PlanDrift, ResolutionError } from '@maocode/kernel'
export { Disconnected, ProtocolError, Unauthenticated } from '@maocode/transport/client'

/** What any SDK call can fail with besides the operation's own typed error. */
export type SdkError = InvokeError | Disconnected | Unauthenticated | ProtocolError

/** What a call by id can fail with: the operation's own error arrives encoded inside `OperationFailed`. */
export type EncodedCallError = WireError | Disconnected | Unauthenticated | ProtocolError

const hasHint = (error: unknown): error is { readonly hint: string } => Predicate.hasProperty(error, 'hint') && typeof error.hint === 'string'

/**
 * The recovery path for an error a call rejected with: the operation's own `hint` when it carries one (most domain
 * errors do), otherwise what to change for a kernel or transport error. Never `undefined`, so a caller can always print it.
 */
export const errorHint = (error: unknown): string => {
  if (hasHint(error)) return error.hint
  if (error instanceof OperationDenied)
    return error.by === 'transport'
      ? `The server does not expose that operation to this token: add it with \`mao config set server.expose '["@default","${error.operationId}"]'\`, or call it in-process with connectLocal.`
      : `${error.by} refused ${error.operationId}: ${error.reason}. Run operations.explain on ${error.operationId} to see the guard, and change its config or ask a human.`
  if (error instanceof ApprovalRequired)
    return `${error.operationId} needs a human approval (${error.reason}): approve the parked run with runs.approve, or relax approvals.mode.`
  if (error instanceof ResolutionError)
    return `${error.operationId} cannot be resolved (${error.kind}): enable the plugin that defines it (plugins.list, plugins.enable) or check the operation id with tools.list.`
  if (error instanceof InvalidInput)
    return `Fix the input of ${error.operationId}: ${error.message}. Its JSON Schema is in tools.list (or \`mao ops describe ${error.operationId}\`).`
  if (error instanceof PlanDrift) return 'The pinned behavior is gone (plugins changed): re-pin the run, or reload the plugins it started with.'
  if (error instanceof OperationFailed)
    return hasHint(error.error)
      ? error.error.hint
      : `${error.operationId} failed; the encoded error is in \`error\`. Check the operation's error Schema in tools.list.`
  if (error instanceof Unauthenticated)
    return `The server refused the token (${error.reason}): use a token listed in server.tokens of the server's config.json.`
  if (error instanceof Disconnected) return `The server is unreachable (${error.message}): check that \`mao serve\` runs at that address and retry.`
  if (error instanceof ProtocolError) return `The client and server disagree on a contract (${error.message}): upgrade @maocode/sdk to the server's version.`
  return 'Unexpected failure: rerun with the error logged and report it with its stack.'
}

const isEncodedCallError = (error: unknown): error is EncodedCallError =>
  error instanceof OperationDenied ||
  error instanceof ApprovalRequired ||
  error instanceof ResolutionError ||
  error instanceof InvalidInput ||
  error instanceof PlanDrift ||
  error instanceof OperationFailed ||
  error instanceof Disconnected ||
  error instanceof Unauthenticated ||
  error instanceof ProtocolError

/** A remote call by id fails with the operation's raw encoded error; wrap it like the kernel's encoded boundary does. */
export const asEncodedCallError =
  (operationId: string) =>
  (error: unknown): EncodedCallError =>
    isEncodedCallError(error) ? error : new OperationFailed({ operationId, error })
