/**
 * The person gate: one rule for every step that belongs to a person. A person acting for themselves takes it; the
 * owner's own agent in full access takes it too, and the owner is told what it did and how to undo it; everyone else is
 * refused with the step to ask for. A mark that `stays` a person's is refused to the agent also in full access.
 */
import { contributeEach, Verdict } from '@notrecode/kernel/contribution'
import { callerIsPerson, CallerGrant, CurrentInvocation, type Participant, Participants, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { defineOperation, type PersonOnlyMark, type PersonOnlyStays } from '@notrecode/kernel/operation'
import { isStreamingOperation } from '@notrecode/kernel/operation-kind'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Clock, Context, Effect, Option, Schema } from 'effect'
import { effectiveMode } from './approval-mode.ts'
import { ApprovalModes } from './approvals.ts'
import { isGuestSubject } from './guests.ts'
import { NotificationKinds, type ProducedNotificationKind } from './notifications.ts'

/** The caller in the words of a refusal: a person's name on a call somebody else makes for them is not that person. */
const named = (participant: Participant) =>
  participant.kind === 'human' ? `a call on behalf of someone, as "${participant.id}",` : `${participant.kind} "${participant.id}"`

/**
 * Whether the caller may decide something for the installation: accept, approve, close, apply. A person acting for
 * themselves who has a name here; a guest is a person too, and decides nothing for the others.
 */
export const callerDecides: Effect.Effect<boolean> = Effect.map(
  Effect.all([Effect.service(CurrentInvocation), callerIsPerson]),
  ([{ participant }, person]) => person && !isGuestSubject(participant.id),
)

/**
 * The operations the gate asks who the owner is, who created the thread, which approval mode is set and who wrote the
 * turn. The plugin that answers `approvals.fullAccessAgent` names them; this file never does.
 */
export interface TurnOperations {
  readonly membersMe: string
  readonly threadsGet: string
  readonly approvalsGetMode: string
  /** The person the thread's turn runs for, and whether only that person wrote what it reads (`agent.turn.person`). */
  readonly turnPerson: string
}

const isAgentKind = (participant: Participant) => participant.kind === 'agent' || participant.kind === 'mcp'

/**
 * The installation's owner, or the thread's creator, started this turn itself: the direct `onBehalfOf` is a person acting
 * for nobody else, with no installation, not a guest. Membership says who the installation's owner is; the thread's
 * `createdBy` says who created the thread. With no membership plugin only the local participant counts. Anything unknown
 * reads as not the owner.
 */
const ownerStartedTurn = Effect.fn('person gate turn owner check')(function* (participant: Participant, turn: TurnOperations) {
  const direct = participant.onBehalfOf
  if (direct === undefined || !Participants.actsAsPerson(direct)) return false
  if (direct.installation !== undefined || isGuestSubject(direct.id) || direct.id === 'unknown:turn-person') return false
  const kernel = yield* Kernel
  // SAFETY: the membership output is read only for its `installationOwner` flag; any other shape counts as not the owner.
  const membership = yield* Effect.option(kernel.operation(turn.membersMe))
  // Without membership only the local participant is the owner; the thread's creator still counts.
  const owner = Option.isNone(membership)
    ? direct.id === 'local'
    : yield* kernel.invokeEncoded(turn.membersMe, {}).pipe(
        // SAFETY: `installationOwner` is checked as `=== true`, so a missing or other value reads as not the owner.
        Effect.map(output => (output as { readonly installationOwner?: unknown }).installationOwner === true),
        Effect.orElseSucceed(() => false),
      )
  if (owner) return true
  const threadId = (yield* CurrentInvocation).scope.thread
  if (threadId === undefined) return false

  // SAFETY: `createdBy.id` is compared with `===`, so a missing creator never matches the participant.
  return yield* kernel.invokeEncoded(turn.threadsGet, { thread: threadId }).pipe(
    Effect.map(thread => (thread as { readonly createdBy?: { readonly id?: unknown } }).createdBy?.id === direct.id),
    Effect.orElseSucceed(() => false),
  )
})

/**
 * Whether only the turn's person wrote what the turn reads: a message someone else wrote since the turn began, or one
 * that cannot be read, reads as no. Read in the thread the call is made in.
 */
const onlyTurnPersonWrote = Effect.fn('person gate turn author check')(function* (turn: TurnOperations, direct: Participant) {
  const threadId = (yield* CurrentInvocation).scope.thread
  if (threadId === undefined) return false
  const kernel = yield* Kernel
  return yield* kernel.invokeEncoded(turn.turnPerson, { threadId }).pipe(
    Effect.map(answer => {
      // SAFETY: `_tag` and `onlyPerson` are read as unknown and compared with `===`, so any other shape reads as not allowed.
      const { _tag, onlyPerson, person } = answer as { readonly _tag?: unknown; readonly onlyPerson?: unknown; readonly person?: Partial<Participant> }

      return _tag === 'Person' && onlyPerson === true && person?.id === direct.id && person.kind === direct.kind && person.installation === undefined
    }),
    Effect.orElseSucceed(() => false),
  )
})

/**
 * Whether the caller is the owner's own agent in full access: an agent or MCP client, the approval mode full access,
 * the turn started by the installation's owner or the thread's creator, and only they wrote what the turn reads. A mail,
 * a trigger, a guest, another member or an unknown person is not. A helper another agent started counts when its
 * delegation chain roots in the owner's own turn.
 */
const fullAccess = Effect.fn('person gate full access check')(function* (participant: Participant, turn: TurnOperations) {
  if (!isAgentKind(participant)) return false
  const mode = yield* effectiveMode(turn.approvalsGetMode)
  if (!ApprovalModes.isFullAccess(mode)) return false
  if (!(yield* ownerStartedTurn(participant, turn))) return false

  return participant.onBehalfOf !== undefined && (yield* onlyTurnPersonWrote(turn, participant.onBehalfOf))
})

/**
 * Whether the caller is the owner's own agent in full access, as the plugin that owns the approval mode answers it
 * (`PersonGate.fullAccess` with its operations). Without one, no agent is: every person's step stays a person's.
 */
export const personGateFullAccess = defineOperation({
  id: 'approvals.fullAccessAgent',
  kind: 'query',
  seam: true,
  description:
    'Whether the caller of this call is the owner’s own agent in full access: the turn started by the installation’s owner or the thread’s creator, and only they wrote it. Internal: the person gate asks it before it lets an agent take a person’s step.',
  input: Schema.Struct({}),
  output: Schema.Boolean,
})

/** Who is deciding: a person themselves, the owner's own agent in full access, or neither. */
export type PersonGateAnswer = 'person' | 'full-access' | 'refused'

/** What `approvals.fullAccessAgent` answers; no kernel, no answerer, or a failed one, is no. */
const askFullAccess = Effect.gen(function* () {
  const found = yield* Effect.serviceOption(Kernel)
  if (Option.isNone(found)) return false
  const kernel = found.value
  const registered = yield* Effect.option(kernel.operation(personGateFullAccess.id))
  if (Option.isNone(registered)) return false

  return yield* kernel.invoke(personGateFullAccess, {}).pipe(Effect.orElseSucceed(() => false))
})

/** Why a `stays` mark is refused to the owner's agent also in full access, in the words of the refusal. */
const staysReason = {
  'another-person': 'it decides for another person',
  'leaves-machine': 'it sends something off this machine',
  money: 'it spends money',
} as const satisfies Record<PersonOnlyStays, string>

const refusal = (participant: Participant, operation: string, mark: PersonOnlyMark, answer: PersonGateAnswer) =>
  answer === 'full-access' && mark.stays !== undefined
    ? `${named(participant)} cannot call ${operation}: only a person may, also in full access, because ${staysReason[mark.stays]}. Ask the person to ${mark.step}.`
    : `${named(participant)} cannot call ${operation}: only a person may. Ask the person to ${mark.step}.`

/** The notice the owner gets when their agent took a person's step in full access, with how to undo it. */
const personGateActedKind = NotificationKinds.define({
  id: 'person-gate.acted',
  title: 'Your agent took a step that is yours',
  look: { icon: 'shield', label: 'Full access' },
  version: 1,
  producer: 'tools-core',
  severity: 'info',
  payload: Schema.Struct({
    operation: Schema.String.check(Schema.isMaxLength(200)),
    agent: Schema.String.check(Schema.isMaxLength(200)),
  }),
})

/** The kind the center accepts from this producer, registered by the tools-core catalog entry. */
export const personGateNotificationKinds: ReadonlyArray<ProducedNotificationKind> = [
  { kind: personGateActedKind, owner: { id: 'tools-core', kind: 'service', installation: null } },
]

const gateProducer: Participant = { id: 'tools-core', kind: 'service' }

/** Tells the owner that `participant` ran `operation` in full access, and how to undo it. Never the call's input. */
const tellOwner = Effect.fn('person gate notice publish')(function* (participant: Participant, operation: string, mark: PersonOnlyMark) {
  const kernel = yield* Effect.serviceOption(Kernel)
  if (Option.isNone(kernel)) return
  const { correlationId, scope } = yield* CurrentInvocation
  const subject = { kind: 'operation', id: operation.slice(0, 200), ...(scope.thread === undefined ? {} : { thread: scope.thread }) }
  yield* NotificationKinds.publish({
    kind: personGateActedKind,
    payload: { operation: operation.slice(0, 200), agent: participant.id.slice(0, 200) },
    audience: { _tag: 'Owner' },
    eventId: `${operation}:${correlationId}`.slice(0, 200),
    subject,
    title: `Your agent ran ${operation} in full access`,
    body: `It did what you would: ${mark.step}. To undo it: ${mark.undo}.`,
    occurredAt: yield* Clock.currentTimeMillis,
  }).pipe(
    withInvocation({ participant: gateProducer, scope, correlationId: `person-gate:${correlationId}` }),
    Effect.provideService(CallerGrant, undefined),
    Effect.provideService(Kernel, kernel.value),
  )
})

/** Set while a marked operation runs: a marked call it makes in turn (a cockpit write through its forge seam) is the same step. */
const InsideMarked = Context.Reference<boolean>('notrecode/PersonGateInsideMarked', { defaultValue: () => false })

/** One step a hand-written check guards: the words a mark would carry and the operation it belongs to. */
export interface PersonGateStep extends PersonOnlyMark {
  readonly operation: string
}

const isGuestCaller = Effect.map(CurrentInvocation, ({ participant }) => isGuestSubject(participant.id))

/** Whether a step that just succeeded was the owner's agent in full access taking it, outside a marked operation. */
const tellsOwner = Effect.gen(function* () {
  if (yield* InsideMarked) return false

  return (yield* PersonGate.decides) === 'full-access'
})

/** Whether the caller may take `step`: a person (not a guest when the step refuses guests), or the owner's agent in full access unless it `stays`. */
const allows = Effect.fn('person gate allows')(function* (step: PersonGateStep) {
  const answer = yield* PersonGate.decides
  if (answer === 'person') return step.guests !== 'refused' || !(yield* isGuestCaller)

  return answer === 'full-access' && step.stays === undefined
})

/** The refusal of `step` to the caller, with the reason a `stays` step is refused also in full access and the step to ask for. */
const refusalOf = Effect.fn('person gate refusal')(function* (step: PersonGateStep) {
  const { participant } = yield* CurrentInvocation
  if (isGuestSubject(participant.id)) return `a guest cannot call ${step.operation}: only a person of this installation may. Ask the person to ${step.step}.`

  return refusal(participant, step.operation, step, yield* PersonGate.decides)
})

/**
 * The shared gate. `decides` answers who is deciding. For a step no mark can name (a field of the input, one row of
 * many) a hand-written check asks `require` (an admit verdict) or `allows` with `refusal` (its own error), and after the
 * step succeeded calls `tell`: a mark does both by itself. Each allows a person and the owner's own agent in full access
 * unless the step `stays` a person's, and refuses everyone else with the step to ask for.
 */
export class PersonGate {
  /** Whether the owner's own agent in full access makes this call, read through `turn`: what `approvals.fullAccessAgent` answers. */
  static readonly fullAccess = fullAccess

  static readonly decides: Effect.Effect<PersonGateAnswer> = Effect.gen(function* () {
    const { participant } = yield* CurrentInvocation
    if (Participants.actsAsPerson(participant)) return 'person'
    const agent = yield* askFullAccess

    return agent ? 'full-access' : 'refused'
  })

  static readonly allows = allows

  static readonly refusal = refusalOf

  static readonly require = Effect.fn('person gate require')(function* (step: PersonGateStep) {
    return (yield* allows(step)) ? Verdict.allow : Verdict.deny(yield* refusalOf(step))
  })

  /**
   * Tells the owner that their agent took `step` in full access, after it succeeded. Nobody else's call tells: not a
   * person's, not an agent's call a person approved, and not one inside a marked operation, whose own notice covers it.
   * Publishing never fails the step.
   */
  static readonly tell = Effect.fn('person gate tell')(function* (step: PersonGateStep) {
    if (!(yield* tellsOwner)) return
    yield* tellOwner((yield* CurrentInvocation).participant, step.operation, step)
  })

  /**
   * Runs the work of a hand-checked step so that the person's steps it takes in turn tell nobody: the step's own `tell`
   * afterwards covers them, as a mark's notice covers the marked calls inside it. It decides nothing.
   */
  static readonly covering = <A, E, R>(work: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => Effect.provideService(work, InsideMarked, true)
}

/**
 * Admits an operation marked `personOnly` for a person acting for themselves (`callerIsPerson`) and for the owner's own
 * agent in full access unless the mark `stays`; refuses every other caller with the step the mark names. One
 * contribution of the core plugin for all of them: a mark is enough, and no plugin that implements one can leave it out.
 */
const personOnlyGuard = contributeEach({
  select: operation => operation.personOnly !== undefined,
  build: operation => ({
    phase: 'admit',
    name: 'person-only',
    guard: () => {
      // SAFETY: `select` accepts only operations whose `personOnly` mark is set.
      const mark = operation.personOnly as PersonOnlyMark

      return PersonGate.require({ operation: operation.id, ...mark })
    },
  }),
})

/** Marks the run of a unary marked operation, so the notice of a marked call inside it is left to the outer one. */
const personOnlyOuter = contributeEach({
  select: operation => operation.personOnly !== undefined && !isStreamingOperation(operation),
  build: () => ({
    phase: 'around',
    name: 'person-only-outer',
    // SAFETY: `select` accepts only unary operations, whose `next` answers an Effect.
    wrap: next => input => Effect.provideService(next(input) as Effect.Effect<unknown, unknown, Kernel>, InsideMarked, true),
  }),
})

/** The fields of a marked call's input the notice reads: `dryRun` and the mark's opt-in field. */
const CallFields = Schema.Record(Schema.String, Schema.Unknown)
type CallFields = typeof CallFields.Type
const decodeCallFields = Schema.decodeUnknownOption(CallFields)

/**
 * Whether a call's input opted in to the change its mark names: a `dryRun: true` call never does, and a mark with no
 * opt-in field otherwise always changes.
 */
const optedIn = (mark: PersonOnlyMark, fields: CallFields): boolean => {
  if (fields['dryRun'] === true) return false

  return mark.optIn === undefined || fields[mark.optIn] === true
}

/**
 * Tells the owner after a marked operation changed something for their agent in full access. A read, a preview (the
 * mark's opt-in field not set) and a marked call inside another marked one tell nobody: only the outer one tells.
 */
const personOnlyNotice = contributeEach({
  select: operation => operation.personOnly !== undefined && operation.kind !== 'query' && operation.kind !== 'subscription',
  build: operation => ({
    phase: 'observe',
    name: 'person-only-notice',
    tap: event =>
      event._tag !== 'Succeeded'
        ? Effect.void
        : Effect.gen(function* () {
            // SAFETY: `select` accepts only operations whose `personOnly` mark is set.
            const mark = operation.personOnly as PersonOnlyMark
            const fields = Option.getOrElse(decodeCallFields(event.input), () => ({}))
            if (!optedIn(mark, fields) || !(yield* tellsOwner)) return
            yield* tellOwner((yield* CurrentInvocation).participant, operation.id, mark)
          }),
  }),
})

/** The gate and its notice, as the core runtime plugin contributes them. */
export const personOnlyContributions = [personOnlyGuard, personOnlyOuter, personOnlyNotice] as const

/** The gate alone, for a kernel built without the core plugin that carries it (a plugin's own tests). */
export const personOnlyPlugin = definePlugin({ id: 'person-only', version: '1.0.0', operations: [], setup: Effect.succeed([...personOnlyContributions]) })
