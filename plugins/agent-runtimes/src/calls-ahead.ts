import { Kernel } from '@notrecode/kernel/kernel-service'
import { type ApprovalMode, GuardedCall, isFullAccess } from '@notrecode/tools-core/contracts'
import { Effect, Equal, Option, Schema } from 'effect'

/** A NOTREcode call as the program wrote it: which operation, and what it gave it. */
interface WrittenCall {
  readonly operation: string
  readonly input: Schema.Json
}

interface OpenCall extends WrittenCall {
  readonly callId: string
}

const decodeForwarded = Schema.decodeUnknownOption(Schema.Struct({ operation: Schema.String, input: Schema.optionalKey(Schema.Json) }))

/** `tools.call` stands for the operation it names. */
const written = (tool: string, input: Schema.Json): WrittenCall =>
  tool === 'tools.call'
    ? Option.match(decodeForwarded(input), {
        onNone: () => ({ operation: tool, input }),
        onSome: call => ({ operation: call.operation, input: call.input ?? {} }),
      })
    : { operation: tool, input }

const same = (left: WrittenCall, right: WrittenCall) => left.operation === right.operation && Equal.equals(left.input, right.input)

/**
 * The calls a wrapped program wrote in one go. It makes them one after another, so the second would ask only once the first
 * is answered: read ahead, they are asked about together. An answer holds once for each call that was on the card, with the
 * input it was shown with; any other call asks for itself.
 */
export const callsAhead = () => {
  const open = new Map<string, OpenCall>()
  const answered = new Map<string, string | null>()
  /** The calls a card already named, or that asked on their own. */
  const asked = new Set<string>()

  return {
    wrote: (event: { readonly callId: string; readonly tool: string; readonly input: Schema.Json }) => {
      open.set(event.callId, { callId: event.callId, ...written(event.tool, event.input) })
    },
    ended: (callId: string) => {
      open.delete(callId)
      answered.delete(callId)
      asked.delete(callId)
    },
    /** The answer an earlier card gave this call, taken once: who said yes, or `null` for a no. */
    take: (call: WrittenCall): { readonly by: string | null } | undefined => {
      const listed = [...open.values()].find(each => answered.has(each.callId) && same(each, call))
      const by = listed === undefined ? undefined : answered.get(listed.callId)
      if (listed === undefined || by === undefined) return undefined
      answered.delete(listed.callId)

      return { by }
    },
    /** The row of the call that asks, and the later calls of the same operation the same card can name. */
    together: Effect.fn('calls asked together')(function* (call: WrittenCall, mode: ApprovalMode | undefined) {
      const kernel = yield* Kernel
      const operation = Option.getOrUndefined(yield* Effect.option(kernel.operation(call.operation)))
      const asking = [...open.values()].find(each => !asked.has(each.callId) && same(each, call))
      // In full access only some calls ask, and the program would run a listed one that does not, also after a no.
      const asks = mode !== undefined && !isFullAccess(mode) && operation !== undefined && GuardedCall.asksEach(operation, mode)
      if (!asks || asking === undefined) return undefined
      const later = [...open.values()].filter(each => each.callId !== asking.callId && !asked.has(each.callId) && each.operation === call.operation)
      for (const each of [asking, ...later]) asked.add(each.callId)

      return later.length === 0 ? undefined : { callId: asking.callId, later }
    }),
    /** Keeps the answer of a card for the later calls it named. */
    answer: (calls: ReadonlyArray<OpenCall>, by: string | null) => {
      for (const call of calls) answered.set(call.callId, by)
    },
  }
}
