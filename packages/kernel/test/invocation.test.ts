import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { CurrentInvocation, type Participant, Participants, withInvocation } from '../src/invocation.ts'
import { agent, human } from './invocation.ts'

describe('the shared invocation fixtures', () => {
  it('gives a person the scope, correlation id and participant shape the hand-written literals had', () => {
    assert.deepStrictEqual(human('alice'), {
      participant: { id: 'alice', kind: 'human' },
      scope: {},
      correlationId: 'corr-alice',
    })
  })

  it('keeps a scope and a correlation id a test chose', () => {
    assert.deepStrictEqual(human('local', { scope: { thread: 't-1' }, correlationId: 'note-style' }), {
      participant: { id: 'local', kind: 'human' },
      scope: { thread: 't-1' },
      correlationId: 'note-style',
    })
  })

  it('adds only the keys a caller set, so a compared participant stays the two fields a test wrote', () => {
    const person = human('mine')
    assert.deepStrictEqual(Object.keys(person.participant), ['id', 'kind'], 'no undefined installation or onBehalfOf')
    assert.strictEqual(person.participant.installation, undefined)
  })

  it('records the person an agent runs a turn for', () => {
    assert.deepStrictEqual(agent('claude', { onBehalfOf: human('alice').participant }).participant, {
      id: 'claude',
      kind: 'agent',
      onBehalfOf: { id: 'alice', kind: 'human' },
    })
  })

  it('keeps a device installation with the person it identifies', () => {
    assert.deepStrictEqual(agent('did:key:z6Mk-phone', { onBehalfOf: human('mine', { installation: 'did:key:zPair' }).participant }).participant, {
      id: 'did:key:z6Mk-phone',
      kind: 'agent',
      onBehalfOf: { id: 'mine', kind: 'human', installation: 'did:key:zPair' },
    })
  })
})

describe('a call a plugin makes as part of what it was asked', () => {
  const callerOf = (participant: Participant) =>
    Effect.service(CurrentInvocation).pipe(
      Effect.map(invocation => invocation.participant),
      Participants.asPartOf('landing'),
      withInvocation({ participant, scope: { thread: 't1' }, correlationId: 'part' }),
    )

  it.effect('an agent’s runs as the plugin, for the agent; a person’s and a service’s stay theirs', () =>
    Effect.gen(function* () {
      const alice = human('alice').participant
      const builder = agent('builder', { onBehalfOf: alice }).participant
      assert.deepStrictEqual(yield* callerOf(builder), { id: 'landing', kind: 'service', onBehalfOf: builder })
      for (const own of [alice, { id: 'queue', kind: 'service' }, { id: 'mail', kind: 'service', onBehalfOf: builder }] satisfies ReadonlyArray<Participant>)
        assert.deepStrictEqual(yield* callerOf(own), own, own.id)
    }),
  )
})
