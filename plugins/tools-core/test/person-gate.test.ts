import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation, type Invocation, type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { personGateFullAccess } from '@notrecode/runtime-contracts/person-only'
import { agentTurnPerson } from '@notrecode/runtime-contracts/turn-admission'
import { Effect, Schema } from 'effect'
import { approvalsPlugin } from '../src/index.ts'

const owner: Participant = { id: 'owner', kind: 'human' }
const member: Participant = { id: 'member', kind: 'human' }
const guest: Participant = { id: 'guest:visitor', kind: 'human' }

/** Who the installation's owner is: the person the call is made for, when that is `owner`. */
const membersMe = defineOperation({
  id: 'members.me',
  kind: 'query',
  input: Schema.Struct({}),
  output: Schema.Struct({ installationOwner: Schema.Boolean }),
})
/** Every thread here was created by someone who is none of the callers, so only the owner counts. */
const threadsGet = defineOperation({
  id: 'threads.get',
  kind: 'query',
  input: Schema.Struct({ thread: Schema.String }),
  output: Schema.Struct({ createdBy: Schema.Struct({ id: Schema.String }) }),
})

/** Whose turn each thread is in: the thread named after its person, written only by them. */
const turns = new Map<string, Participant>([
  ['T-owner', owner],
  ['T-member', member],
  ['T-guest', guest],
])

const roster = definePlugin({
  id: 'fixture-roster',
  version: '1.0.0',
  operations: [membersMe, threadsGet, agentTurnPerson],
  setup: Effect.succeed([
    contribute(membersMe).impl({
      name: 'fixed',
      run: () => Effect.map(CurrentInvocation, ({ participant }) => ({ installationOwner: participant.onBehalfOf?.id === owner.id })),
    }),
    contribute(threadsGet).impl({ name: 'fixed', run: () => Effect.succeed({ createdBy: { id: 'someone-else' } }) }),
    contribute(agentTurnPerson).impl({
      name: 'fixed',
      run: ({ threadId }) => {
        const person = turns.get(threadId)
        return Effect.succeed(person === undefined ? { _tag: 'NoTurn' as const } : { _tag: 'Person' as const, person, onlyPerson: true, runId: 'R1' })
      },
    }),
  ]),
})

const agentFor = (onBehalfOf: Participant, thread?: string): Invocation => ({
  participant: { id: 'notes-agent', kind: 'agent', onBehalfOf },
  scope: thread === undefined ? {} : { thread },
  correlationId: 'person-gate',
})

const answers = (mode: 'ask' | 'full-access', invocation: Invocation) =>
  Effect.gen(function* () {
    const kernel = yield* makeKernel([approvalsPlugin({ defaultMode: mode }), roster])
    return yield* kernel.invoke(personGateFullAccess, {}).pipe(withInvocation(invocation))
  })

describe('approvals.fullAccessAgent answered by the approvals plugin', () => {
  it.effect('is the owner’s own agent in full access, in the thread whose turn the owner wrote', () =>
    Effect.scoped(
      Effect.gen(function* () {
        assert.isTrue(yield* answers('full-access', agentFor(owner, 'T-owner')))
        assert.isFalse(yield* answers('ask', agentFor(owner, 'T-owner')), 'outside full access')
      }),
    ),
  )

  it.effect('is nobody else', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const ownersAgent = agentFor(owner, 'T-owner').participant
        const refused: ReadonlyArray<readonly [string, Invocation]> = [
          ['a guest’s turn', agentFor(guest, 'T-guest')],
          ['another member’s turn', agentFor(member, 'T-member')],
          ['a helper another agent started', agentFor(ownersAgent, 'T-owner')],
          [
            'a service acting for the owner’s agent',
            { participant: { id: 'scheduler', kind: 'service', onBehalfOf: ownersAgent }, scope: { thread: 'T-owner' }, correlationId: 'person-gate' },
          ],
          ['a call with no thread', agentFor(owner)],
          ['a thread with no turn', agentFor(owner, 'T-none')],
        ]
        for (const [name, invocation] of refused) assert.isFalse(yield* answers('full-access', invocation), name)
      }),
    ),
  )
})
