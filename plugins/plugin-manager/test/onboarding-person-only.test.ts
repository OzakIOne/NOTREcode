import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import type { OnboardingStep } from '@notrecode/runtime'
import { Effect } from 'effect'
import { onboardingStatus } from '../src/contracts.ts'
import { Onboarding } from '../src/onboarding.ts'
import { scratch, session } from './harness.ts'

/**
 * A person-only onboarding check (ai-accounts' DSH import preview) must not run when a service, setup or doctor reads
 * the checklist: its operation refuses anyone but a person, and each refusal was recorded as friction. The step stays
 * todo for a non-person caller, and the person's own check still runs.
 */
const step: OnboardingStep = {
  id: 'place',
  title: 'Place',
  hint: 'Records where setup is.',
  check: { operation: 'onboarding.place', input: { screen: 'checked' }, path: 'screen', personOnly: true },
}

const caller = (participant: Invocation['participant']): Invocation => ({ participant, scope: {}, correlationId: 'onboarding-person-only' })

describe('person-only onboarding checks', () => {
  it.live(
    'a service caller gets the step todo without the check running, while a person runs it',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const service = yield* Onboarding.evaluateStep('demo', step, new Set(['onboarding.place'])).pipe(
              withInvocation(caller({ id: 'project', kind: 'service' })),
            )
            assert.strictEqual(service.status, 'todo')
            assert.isUndefined((yield* kernel.invoke(onboardingStatus, {})).resume, 'the service caller did not run onboarding.place')
            const relayed = yield* Onboarding.evaluateStep('demo', step, new Set(['onboarding.place'])).pipe(
              withInvocation(caller({ id: 'bob', kind: 'human', onBehalfOf: { id: 'alice', kind: 'human' } })),
            )
            assert.strictEqual(relayed.status, 'todo', 'someone acting for a person is not that person')
            const person = yield* Onboarding.evaluateStep('demo', step, new Set(['onboarding.place'])).pipe(
              withInvocation(caller({ id: 'local', kind: 'human' })),
            )
            assert.strictEqual(person.status, 'done')
            assert.strictEqual((yield* kernel.invoke(onboardingStatus, {})).resume?.screen, 'checked')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    30_000,
  )
})
