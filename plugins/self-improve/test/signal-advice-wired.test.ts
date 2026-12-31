import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { makeKernel } from '@notrecode/kernel/kernel'
import { modelsPlugin, scriptedModels } from '@notrecode/models'
import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { CurrentModelDecision, type ModelDecision } from '@notrecode/runtime-contracts/decision-advice'
import { SignalAdvice } from '../src/signal-advice.ts'
import { modelsInvoke, type ModelRequest } from '@notrecode/models/contracts'
import { Effect, Stream } from 'effect'
import { improvePatterns, improveRecord, improveSignals, type PatternObservation } from '../src/contracts.ts'
import { makeSelfImprovePlugin } from '../src/plugin.ts'
import { database, inThread } from './harness.ts'

/**
 * `signalAdvice: 'decide'` is wired into the classify step: the setting is what turns the judge on, and the judge is the
 * same review-model path `improve.review` uses, so a configuration that never enabled the review still gets a cheap
 * second opinion on a classification that fired. Off (its absence) keeps the heuristic final and spends nothing.
 */

/** The observation the classifier calls friction: `cd ../lead && jj new` moves another workspace's `@`. */
const wrongLanding: PatternObservation = { kind: 'wrong-landing', command: 'cd ../lead && jj new', workspace: '../lead', ownWorkspace: '.' }

const report = { kind: 'reported', key: 'session-vcs-jj', excerpt: 'moved the lead workspace’s @ from a subagent', observation: wrongLanding } as const

/** A scripted answer that records the request it read, so a test proves the call did or did not happen. */
const asked = () => {
  const requests: Array<ModelRequest> = []
  const answering = (verdict: 'signal' | 'near-miss') => (request: ModelRequest) => {
    requests.push(request)
    return { text: [JSON.stringify({ verdict })] }
  }
  return { requests, answering }
}

const userTextOf = (request: ModelRequest | undefined) =>
  (request?.messages ?? []).flatMap(message => (message.role === 'user' ? [message.content] : [])).join('\n')

describe('the classify step asks the judge when signalAdvice says decide', () => {
  it.effect('decide asks the review model once per classification and a near miss demotes the pattern', () =>
    Effect.gen(function* () {
      const judge = asked()
      const kernel = yield* makeKernel([
        makeSelfImprovePlugin({ signalAdvice: 'decide', review: { enabled: false, model: 'scripted/default' } }),
        modelsPlugin({ usage: false }),
        scriptedModels({ turns: [judge.answering('near-miss')] }),
      ])
      const recorded = yield* kernel.invoke(improveRecord, report).pipe(withInvocation(inThread('a')))
      assert.strictEqual(recorded.key, report.key)

      assert.strictEqual(judge.requests.length, 1, 'decide asks exactly once for the one classification that fired')
      assert.strictEqual(judge.requests[0]?.model, 'scripted/default', 'the judge is the review’s model, not a model of its own')
      assert.include(judge.requests[0]?.system ?? '', 'near-miss', 'the judge reads the rule it applies')
      assert.include(userTextOf(judge.requests[0]), 'cd ../lead && jj new', 'and the observation the rule fired on')
      assert.include(userTextOf(judge.requests[0]), 'wrong-landing', 'and the classification it audits')

      assert.deepStrictEqual(
        (yield* kernel.invoke(improvePatterns, {}).pipe(withInvocation(inThread('a')))).patterns,
        [],
        'a judge that answers near-miss demotes the pattern to nothing',
      )
      assert.strictEqual((yield* kernel.invoke(improveSignals, {})).events, 1, 'the event survives: advice drops a pattern, never evidence')
    }).pipe(Effect.provide(database)),
  )

  it.effect('off — and absent, its default — asks nothing and keeps the heuristic final', () =>
    Effect.gen(function* () {
      const judge = asked()
      const kernel = yield* makeKernel([
        makeSelfImprovePlugin({ review: { enabled: false, model: 'scripted/default' } }),
        modelsPlugin({ usage: false }),
        scriptedModels({ turns: [judge.answering('near-miss')] }),
      ])
      yield* kernel.invoke(improveRecord, report).pipe(withInvocation(inThread('a')))
      assert.strictEqual(judge.requests.length, 0, 'the setting off spends nothing: zero judge calls')
      assert.deepStrictEqual(
        (yield* kernel.invoke(improvePatterns, {}).pipe(withInvocation(inThread('a')))).patterns.map(pattern => pattern.kind),
        ['wrong-landing'],
        'the heuristic’s classification is stored',
      )
    }).pipe(Effect.provide(database)),
  )

  it.effect('a judge that answers signal leaves the classifier’s verdict in place', () =>
    Effect.gen(function* () {
      const keeping = asked()
      const kernel = yield* makeKernel([
        makeSelfImprovePlugin({ signalAdvice: 'decide', review: { enabled: false, model: 'scripted/default' } }),
        modelsPlugin({ usage: false }),
        scriptedModels({ turns: [keeping.answering('signal')] }),
      ])
      yield* kernel.invoke(improveRecord, report).pipe(withInvocation(inThread('a')))
      assert.strictEqual(keeping.requests.length, 1, 'the judge was asked')
      assert.deepStrictEqual(
        (yield* kernel.invoke(improvePatterns, {}).pipe(withInvocation(inThread('a')))).patterns.map(pattern => pattern.kind),
        ['wrong-landing'],
        'a signal verdict changes nothing',
      )
    }).pipe(Effect.provide(database)),
  )

  it.effect('a judge call that fails leaves the classifier’s verdict in place', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([
        makeSelfImprovePlugin({ signalAdvice: 'decide', review: { enabled: false, model: 'scripted/default' } }),
        modelsPlugin({ usage: false }),
        scriptedModels({ turns: [{ fail: 'auth' }] }),
      ])
      yield* kernel.invoke(improveRecord, report).pipe(withInvocation(inThread('b')))
      assert.deepStrictEqual(
        (yield* kernel.invoke(improvePatterns, {}).pipe(withInvocation(inThread('b')))).patterns.map(pattern => pattern.kind),
        ['wrong-landing'],
        'advice is never a gate: a failed judge call cannot drop the classification',
      )
    }).pipe(Effect.provide(database)),
  )
})

it.effect('marks only readable signal verdicts as answered without retaining the prompt', () =>
  Effect.gen(function* () {
    const samples: Array<ModelDecision> = []
    const reader = definePlugin({
      id: 'signal-reader',
      version: '0.0.0',
      setup: Effect.succeed([
        contribute(modelsInvoke).around({
          name: 'read',
          wrap: next => input =>
            Stream.unwrap(
              Effect.map(CurrentModelDecision, sample => {
                if (sample !== undefined) samples.push(sample)
                return next(input)
              }),
            ),
        }),
      ]),
    })
    const kernel = yield* makeKernel([
      reader,
      modelsPlugin({ usage: false }),
      scriptedModels({ turns: [{ text: ['{"verdict":"near-miss"}'] }, { text: ['invalid'] }] }),
    ])
    const ask = SignalAdvice.judge({ model: 'scripted/default' })({ system: 'rule', user: 'private' }).pipe(
      Effect.provideService(Kernel, kernel),
      withInvocation(inThread('a')),
    )
    yield* ask
    yield* ask
    assert.deepStrictEqual(
      samples.map(sample => sample.decidedBy),
      ['self-improve/signal', null],
    )
    assert.notInclude(JSON.stringify(samples), 'private')
  }).pipe(Effect.provide(database)),
)
