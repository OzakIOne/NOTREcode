import { Participants } from '@notrecode/kernel/invocation'
import { allowPeerOperations, capabilitiesAccept, capabilitiesList, type HeldCapability } from '@notrecode/federation/contracts'
import { contribute, type EachContribution } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { Effect, Exit } from 'effect'
import { type Profile, participantsAnnounce, participantsAvatar, participantsGet, participantsSet } from './contracts.ts'

/**
 * A peer's profile travels with its signed identity: after the caller accepts a capability on a resource here, and after
 * it edits its own profile, one signed `participants.announce` carries its name, color and avatar bytes to every host
 * that granted it one. The avatar is pushed, never fetched: a client without the bytes renders initials and color.
 *
 * The announcement is about the signed caller itself; the host stores it under the installation the capability names,
 * never under a field of the input. A failed announcement never fails the write that caused it: it stays one span event,
 * `participants announce`, with the host it tried and the outcome.
 */

/** Held capabilities one write announces to: `capabilities.list` is installation-wide, so the count is bounded. */
const maxAnnounceHosts = 50

/** Pushes one profile to the host of `resource`; a host that refuses only changes this span's outcome. */
const announce = (options: { readonly resource: string; readonly host: string; readonly profile: Effect.Effect<Profile, unknown, Kernel> }) =>
  Effect.gen(function* () {
    const outcome = yield* Effect.exit(
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const profile = yield* options.profile
        const avatar = profile.avatar === null ? null : yield* kernel.invoke(participantsAvatar, { hash: profile.avatar.hash })
        yield* Participants.asPartOf('participants')(
          kernel.invokeEncoded('peers.call', {
            resource: options.resource,
            operation: participantsAnnounce.id,
            input: { resource: options.resource, name: profile.name, color: profile.color, avatar },
          }),
        )
      }),
    )
    yield* Effect.annotateCurrentSpan({ host: options.host, outcome: Exit.isSuccess(outcome) ? 'accepted' : 'refused' })
  }).pipe(Effect.withSpan('participants announce'))

/** The caller's own profile, as this installation resolves it: every announced field comes from here. */
const ownProfile = Effect.flatMap(Kernel, kernel => kernel.invoke(participantsGet, {}))

/** What this installation holds a capability on, once per resource and bounded, so a write cannot broadcast without end. */
const heldTargets = Effect.gen(function* () {
  const kernel = yield* Kernel
  const held = yield* kernel.invoke(capabilitiesList, {}).pipe(
    // No federation plugin means no host to announce to; every other failure is reported, never skipped.
    Effect.catch(error =>
      error._tag === 'ResolutionError' && error.kind === 'UnknownOperation' ? Effect.succeed<ReadonlyArray<HeldCapability>>([]) : Effect.fail(error),
    ),
  )

  const unique = new Map(held.map(entry => [entry.resource, entry] as const))
  return [...unique.values()].slice(0, maxAnnounceHosts)
})

/** After an edit, the new profile reaches every host that granted this installation a capability. */
const announceHeld = Effect.fn('announce held')(function* (profile: Profile) {
  const targets = yield* Effect.exit(heldTargets)
  if (Exit.isFailure(targets)) {
    yield* Effect.annotateCurrentSpan({ host: 'capabilities.list', outcome: 'failed' }).pipe(Effect.withSpan('participants announce'))
    return
  }
  yield* Effect.forEach(targets.value, target => announce({ resource: target.resource, host: target.host, profile: Effect.succeed(profile) }), {
    concurrency: 1,
  })
})

/** The peer side of participant profiles: the allowlist entry its hosts check, and the two announcements that feed it. */
export const participantsPeer: ReadonlyArray<EachContribution> = [
  whenLoaded(
    allowPeerOperations({
      name: 'participants',
      entries: [{ operation: participantsAnnounce.id, resourceKind: 'thread', resourceField: 'resource', requires: 'messages.list' }],
    }),
  ),
  whenLoaded(
    contribute(capabilitiesAccept).observe({
      name: 'announce-after-accept',
      tap: event =>
        event._tag === 'Succeeded'
          ? announce({ resource: event.input.capability.capability.resource, host: event.input.host.record.url, profile: ownProfile })
          : Effect.void,
    }),
  ),
  whenLoaded(
    contribute(participantsSet).observe({
      name: 'announce-after-set',
      tap: event => (event._tag === 'Succeeded' ? announceHeld(event.output) : Effect.void),
    }),
  ),
]
