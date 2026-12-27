import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { OnboardingEvaluation } from '@notrecode/runtime'
import { Effect, Schema } from 'effect'
import { browserUseBuiltin } from '../src/builtin.ts'
import { BrowserUse } from '../src/contracts.ts'
import { chrome, owner, site } from './harness.ts'

/** The guided set-up in Settings, Plugins: which steps are ticked, and the one next step in words. */
const { onboarding } = browserUseBuiltin.manifest

const found = Effect.fn('set-up found')(function* (options: Parameters<typeof chrome>[0]) {
  const { kernel } = yield* chrome(options)
  const status = yield* kernel.invoke(BrowserUse.status, {}).pipe(withInvocation(owner))

  return { ready: status.ready, next: status.next ?? '', done: onboarding.filter(step => OnboardingEvaluation.isDone(step, status)).map(({ id }) => id) }
})

describe('the set-up of Browser use', () => {
  it.effect('ticks each step when it is done, and names the one that is next', () =>
    Effect.gen(function* () {
      const wrongVersion = yield* found({ sites: [], page: { version: '0.6.0', connected: false } })
      assert.deepStrictEqual(wrongVersion.done, [])
      assert.include(wrongVersion.next, 'npm install -g @opencode/browse@0.5.2')

      const noChrome = yield* found({ sites: [], page: { connected: false } })
      assert.deepStrictEqual(noChrome.done, ['browse'])
      assert.include(noChrome.next, 'browse install --agent none')

      const noSite = yield* found({ sites: [] })
      assert.deepStrictEqual(noSite.done, ['browse', 'extension'])
      assert.isFalse(noSite.ready)
      assert.include(noSite.next, 'Settings, Plugins, Browser use')

      assert.deepStrictEqual(yield* found({ sites: [site] }), { ready: true, next: '', done: ['browse', 'extension', 'sites'] })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('leaves every step to the person: only the site is set from the page, and nothing is installed for them', () =>
    Effect.sync(() => {
      assert.isTrue(onboarding.every(step => step.unattended === 'leave'))
      assert.deepStrictEqual(
        onboarding.flatMap(step => ('action' in step ? [step.action.operation] : [])),
        ['config.set'],
      )
      const accepts = Schema.is(browserUseBuiltin.config)
      assert.isTrue(accepts({ sites: [site] }))
      assert.isFalse(accepts({ sites: ['shop.example'] }))
      assert.isFalse(accepts({ sites: ['*'] }))
    }),
  )
})
