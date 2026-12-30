import { assert, describe, it } from '@effect/vitest'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { modelsPlugin, type ScriptedTurn, scriptedModels } from '@notrecode/models'
import { SecretNotFound, Secrets } from '@notrecode/runtime-contracts/secrets'
import { Deferred, Effect, Fiber, Redacted, Schema, type Scope } from 'effect'
import type { Prompt } from 'effect/ai'
import { FetchHttpClient } from 'effect/http'
import { decideAsk } from '../src/contracts.ts'
import { decidePlugin, type DecideOptions, makeJevClassifier, type ResolveSecret } from '../src/index.ts'
import { jevSite, type RecordedRequest, testKey } from './fixtures/jev.ts'

const alice: Invocation = { participant: { id: 'alice', kind: 'human' }, scope: {}, correlationId: 'test' }

/** Real timers and a real socket: `it.effect` runs on the TestClock, which never lets a fetch finish. */
const live = (name: string, body: () => Effect.Effect<void, unknown, Scope.Scope>) => it.live(name, () => Effect.scoped(body()))

/** Resolves the default alias only, as the runtime's Secrets service would from NOTRECODE_SECRET_JEV_API_KEY. */
const resolveKey: ResolveSecret = ref =>
  ref === 'secret:JEV_API_KEY'
    ? Effect.succeed(Redacted.make(testKey))
    : Effect.fail({
        message: `${ref} is not set: export NOTRECODE_SECRET_JEV_API_KEY in the server's environment`,
        hint: 'Run notre secrets set JEV_API_KEY.',
      })

const unanswered: ResolveSecret = ref => Effect.fail({ message: `${ref} is not set`, hint: 'Run notre secrets set JEV_API_KEY.' })

const asked = {
  question: 'did the release pass its checks?',
  criteria: 'typecheck, lint and the touched tests pass',
  evidence: 'checks.run receipt c0ffee: typecheck 0, lint 0, 41 tests passed',
}

/** Two distinct images: what is sent is never decoded, so short base64 stands in for the bytes. */
const red = { mediaType: 'image/png', base64: 'cmVkLXBpeGVscw==' } as const
const blue = { mediaType: 'image/jpeg', base64: 'Ymx1ZS1waXhlbHM=' } as const

/** The `assets` a recorded Jev request carried, keyed by placeholder; a request without images has none. */
const SentAssets = Schema.Struct({
  assets: Schema.optionalKey(Schema.Record(Schema.String, Schema.Struct({ type: Schema.String, format: Schema.String, data_base64: Schema.String }))),
})
const assetsOf = (request: RecordedRequest | undefined) => Object.entries(Schema.decodeUnknownSync(SentAssets)(request?.body).assets ?? {})

const failingTurn = (text: string): ScriptedTurn => ({ text: [text] })

const fakePrice = { inputPerMillion: 1_000_000, outputPerMillion: 1_000_000 }

describe('Jev classifier', () => {
  live('turns the probability into a verdict and records the call without the key or the text', () =>
    Effect.gen(function* () {
      const server = yield* jevSite
      const classifier = yield* makeJevClassifier({ config: { enabled: true, endpoint: `${server.baseUrl}/jev/pass` }, resolveSecret: resolveKey })
      const attempt = yield* classifier.ask(asked).pipe(Effect.provide(FetchHttpClient.layer))
      assert.strictEqual(attempt._tag, 'Classified')
      if (attempt._tag !== 'Classified') return
      assert.strictEqual(attempt.verdict, 'pass')
      assert.strictEqual(attempt.probability, 0.92)
      assert.isFalse(attempt.cached)
      assert.include(attempt.reason, '0.92')

      const [request] = server.requests
      assert.strictEqual(request?.authorization, `Bearer ${testKey}`)
      const body = JSON.stringify(request?.body)
      assert.include(body, 'did the release pass its checks?')
      assert.include(body, 'typecheck, lint and the touched tests pass')
      assert.include(body, 'checks.run receipt c0ffee')
      assert.include(body, '"type":"noul"')

      const [call] = classifier.calls()
      assert.deepInclude(call, { outcome: 'verdict', verdict: 'pass', probability: 0.92, inputTokens: 120, outputTokens: 8, cached: false })
      assert.isString(call?.input)
      const recorded = JSON.stringify(classifier.calls())
      assert.notInclude(recorded, testKey, 'the audit ledger never holds the key')
      assert.notInclude(recorded, 'receipt c0ffee', 'the audit ledger never holds the text')
      assert.notInclude(JSON.stringify(attempt), testKey)
    }),
  )

  live('sends images as assets named in the text, with the images header, and a call without images sends neither', () =>
    Effect.gen(function* () {
      const server = yield* jevSite
      const classifier = yield* makeJevClassifier({ config: { enabled: true, endpoint: `${server.baseUrl}/jev/pass` }, resolveSecret: resolveKey })
      const attempt = yield* classifier.ask({ ...asked, images: [red, blue] }).pipe(Effect.provide(FetchHttpClient.layer))
      assert.strictEqual(attempt._tag, 'Classified')
      yield* classifier.ask(asked).pipe(Effect.provide(FetchHttpClient.layer))

      const [withImages, textOnly] = server.requests
      assert.strictEqual(withImages?.imagesHeader, 'true')
      const assets = assetsOf(withImages)
      assert.deepStrictEqual(
        assets.map(([, asset]) => asset),
        [
          { type: 'image', format: 'png', data_base64: red.base64 },
          { type: 'image', format: 'jpeg', data_base64: blue.base64 },
        ],
      )
      const sent = JSON.stringify(withImages?.body)
      for (const [placeholder] of assets) assert.include(sent, `: ${placeholder}`, 'each placeholder sits in the text Jev reads')
      assert.include(sent, 'checks.run receipt c0ffee')

      assert.isUndefined(textOnly?.imagesHeader)
      assert.lengthOf(assetsOf(textOnly), 0)
      assert.notInclude(JSON.stringify(classifier.calls()), red.base64, 'the audit ledger never holds the image')
    }),
  )

  live('a different image is a different input: the verdict cache does not answer it', () =>
    Effect.gen(function* () {
      const server = yield* jevSite
      const classifier = yield* makeJevClassifier({ config: { enabled: true, endpoint: `${server.baseUrl}/jev/pass` }, resolveSecret: resolveKey })
      yield* classifier.ask({ ...asked, images: [red] }).pipe(Effect.provide(FetchHttpClient.layer))
      yield* classifier.ask({ ...asked, images: [blue] }).pipe(Effect.provide(FetchHttpClient.layer))
      const again = yield* classifier.ask({ ...asked, images: [red] }).pipe(Effect.provide(FetchHttpClient.layer))
      assert.lengthOf(server.requests, 2)
      assert.isTrue(again._tag === 'Classified' && again.cached)
    }),
  )

  live('a request refused with its images names the image limits and the vision model', () =>
    Effect.gen(function* () {
      const server = yield* jevSite
      const classifier = yield* makeJevClassifier({ config: { enabled: true, endpoint: `${server.baseUrl}/jev/bad-request` }, resolveSecret: resolveKey })
      const attempt = yield* classifier.ask({ ...asked, images: [red] }).pipe(Effect.provide(FetchHttpClient.layer))
      assert.strictEqual(attempt._tag, 'Abstained')
      if (attempt._tag !== 'Abstained') return
      assert.strictEqual(attempt.reason, 'status')
      assert.include(attempt.hint, '1568 px')
      assert.include(attempt.hint, 'jev-latest')
    }),
  )

  live('a low probability fails, and the threshold moves the line', () =>
    Effect.gen(function* () {
      const server = yield* jevSite
      const endpoint = `${server.baseUrl}/jev/fail`
      const strict = yield* makeJevClassifier({ config: { enabled: true, endpoint }, resolveSecret: resolveKey })
      const failed = yield* strict.ask(asked).pipe(Effect.provide(FetchHttpClient.layer))
      assert.strictEqual(failed._tag === 'Classified' ? failed.verdict : '', 'fail')
      const lenient = yield* makeJevClassifier({ config: { enabled: true, endpoint, threshold: 0.05 }, resolveSecret: resolveKey })
      const passed = yield* lenient.ask(asked).pipe(Effect.provide(FetchHttpClient.layer))
      assert.strictEqual(passed._tag === 'Classified' ? passed.verdict : '', 'pass')
    }),
  )

  live('abstains on a timeout so the caller keeps its own rule, and the call still reaches the endpoint', () =>
    Effect.gen(function* () {
      const server = yield* jevSite
      const classifier = yield* makeJevClassifier({
        config: { enabled: true, endpoint: `${server.baseUrl}/jev/slow`, timeoutMillis: 100 },
        resolveSecret: resolveKey,
      })
      const attempt = yield* classifier.ask(asked).pipe(Effect.provide(FetchHttpClient.layer))
      assert.strictEqual(attempt._tag, 'Abstained')
      if (attempt._tag !== 'Abstained') return
      assert.strictEqual(attempt.reason, 'timeout')
      // The hint names the setting `notre config set` accepts, not the config document's own path.
      assert.include(attempt.hint, 'decide.jev')
      assert.include(attempt.hint, 'timeoutMillis')
      assert.notInclude(attempt.hint, 'plugins.builtin')
      assert.lengthOf(server.requests, 1)
      assert.deepInclude(classifier.calls()[0], { outcome: 'abstained', abstain: 'timeout', verdict: null, inputTokens: null })
      // The endpoint answered only now: released so its handler ends with the test.
      yield* server.release
    }),
  )

  live('times out when headers arrive but the body stalls', () =>
    Effect.gen(function* () {
      const server = yield* jevSite
      const classifier = yield* makeJevClassifier({ config: { endpoint: `${server.baseUrl}/jev/slow-body`, timeoutMillis: 100 }, resolveSecret: resolveKey })
      const attempt = yield* classifier.ask(asked).pipe(Effect.provide(FetchHttpClient.layer), Effect.timeoutOption('500 millis'))
      yield* server.release
      assert.strictEqual(attempt._tag, 'Some')
      if (attempt._tag === 'Some') assert.strictEqual(attempt.value._tag === 'Abstained' ? attempt.value.reason : '', 'timeout')
    }),
  )

  live('abstains with the recovery hint when the key is missing, and never calls out', () =>
    Effect.gen(function* () {
      const server = yield* jevSite
      const classifier = yield* makeJevClassifier({ config: { enabled: true, endpoint: `${server.baseUrl}/jev/pass` }, resolveSecret: unanswered })
      const attempt = yield* classifier.ask(asked).pipe(Effect.provide(FetchHttpClient.layer))
      assert.strictEqual(attempt._tag, 'Abstained')
      if (attempt._tag !== 'Abstained') return
      assert.strictEqual(attempt.reason, 'missing-secret')
      assert.include(attempt.hint, 'notre secrets set JEV_API_KEY')
      assert.lengthOf(server.requests, 0, 'no key, no call')
      assert.deepInclude(classifier.calls()[0], { abstain: 'missing-secret', hint: 'Run notre secrets set JEV_API_KEY.' })
    }),
  )

  live('serves an identical input from the verdict cache and records no second call', () =>
    Effect.gen(function* () {
      const server = yield* jevSite
      const classifier = yield* makeJevClassifier({ config: { enabled: true, endpoint: `${server.baseUrl}/jev/pass` }, resolveSecret: resolveKey })
      const first = yield* classifier.ask(asked).pipe(Effect.provide(FetchHttpClient.layer))
      const second = yield* classifier.ask(asked).pipe(Effect.provide(FetchHttpClient.layer))
      assert.strictEqual(first._tag === 'Classified' ? first.cached : null, false)
      assert.strictEqual(second._tag === 'Classified' ? second.verdict : '', 'pass')
      assert.strictEqual(second._tag === 'Classified' ? second.cached : null, true)
      assert.lengthOf(server.requests, 1, 'the cache answers the second call')
      assert.lengthOf(classifier.calls(), 2, 'a cache hit is recorded too')
      assert.deepInclude(classifier.calls()[1], { cached: true, verdict: 'pass', inputTokens: null })
      yield* classifier.ask({ ...asked, evidence: 'a different receipt' }).pipe(Effect.provide(FetchHttpClient.layer))
      assert.lengthOf(server.requests, 2, 'a different input is a new call')
    }),
  )

  live('abstains on a refused status and on an answer it cannot read', () =>
    Effect.gen(function* () {
      const server = yield* jevSite
      const refused = yield* makeJevClassifier({ config: { enabled: true, endpoint: `${server.baseUrl}/jev/refused` }, resolveSecret: resolveKey })
      const rejected = yield* refused.ask(asked).pipe(Effect.provide(FetchHttpClient.layer))
      assert.strictEqual(rejected._tag === 'Abstained' ? rejected.reason : '', 'status')
      const rejectedHint = rejected._tag === 'Abstained' ? rejected.hint : ''
      assert.include(rejectedHint, 'decide.jev')
      assert.include(rejectedHint, 'credential')
      assert.notInclude(rejectedHint, 'plugins.builtin')
      const garbage = yield* makeJevClassifier({ config: { enabled: true, endpoint: `${server.baseUrl}/jev/garbage` }, resolveSecret: resolveKey })
      const unreadable = yield* garbage.ask(asked).pipe(Effect.provide(FetchHttpClient.layer))
      assert.strictEqual(unreadable._tag === 'Abstained' ? unreadable.reason : '', 'unreadable')
      const unreadableHint = unreadable._tag === 'Abstained' ? unreadable.hint : ''
      assert.include(unreadableHint, 'decide.jev')
      assert.include(unreadableHint, 'endpoint')
      assert.notInclude(unreadableHint, 'plugins.builtin')
    }),
  )

  live('enforces the budget when secret resolution overlaps', () =>
    Effect.gen(function* () {
      const server = yield* jevSite
      const gate = yield* Deferred.make<void>()
      const ready = yield* Deferred.make<void>()
      let count = 0
      const resolveSecret: ResolveSecret = () =>
        Effect.gen(function* () {
          count++
          if (count === 2) yield* Deferred.succeed(ready, undefined)
          yield* Deferred.await(gate)

          return Redacted.make(testKey)
        })
      const classifier = yield* makeJevClassifier({ config: { endpoint: `${server.baseUrl}/jev/pass`, budget: { calls: 1 } }, resolveSecret })
      const running = yield* Effect.forkChild(
        Effect.all([classifier.ask({ ...asked, evidence: 'first' }), classifier.ask({ ...asked, evidence: 'second' })], { concurrency: 'unbounded' }).pipe(
          Effect.provide(FetchHttpClient.layer),
        ),
      )
      yield* Deferred.await(ready)
      yield* Deferred.succeed(gate, undefined)
      const results = yield* Fiber.join(running)
      assert.lengthOf(server.requests, 1)
      assert.strictEqual(results.filter(result => result._tag === 'Abstained' && result.reason === 'budget').length, 1)
    }),
  )

  live('abstains once this installation has spent its budget', () =>
    Effect.gen(function* () {
      const server = yield* jevSite
      const classifier = yield* makeJevClassifier({
        config: { enabled: true, endpoint: `${server.baseUrl}/jev/pass`, budget: { calls: 1, windowMillis: 60_000 } },
        resolveSecret: resolveKey,
      })
      const first = yield* classifier.ask({ ...asked, evidence: 'first receipt' }).pipe(Effect.provide(FetchHttpClient.layer))
      assert.strictEqual(first._tag, 'Classified')
      const second = yield* classifier.ask({ ...asked, evidence: 'second receipt' }).pipe(Effect.provide(FetchHttpClient.layer))
      assert.strictEqual(second._tag === 'Abstained' ? second.reason : '', 'budget')
      const budgetHint = second._tag === 'Abstained' ? second.hint : ''
      assert.include(budgetHint, 'decide.jev')
      assert.include(budgetHint, 'budget.calls')
      assert.notInclude(budgetHint, 'plugins.builtin')
      assert.lengthOf(server.requests, 1)
    }),
  )
})

describe('decide.ask with Jev', () => {
  const withKernel = (options: {
    readonly turns: ReadonlyArray<ScriptedTurn>
    readonly prompts: Array<Prompt.Prompt>
    readonly jev: DecideOptions['jev']
    /** Leave the resolver out and provide the runtime's `Secrets` service instead, as a booted runtime does. */
    readonly throughSecretsService?: boolean
    /** The scripted judge reads images, so attachments reach it as file parts. */
    readonly vision?: boolean
    readonly use: (kernel: KernelShape) => Effect.Effect<void, unknown, Scope.Scope>
  }) =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([
        modelsPlugin(),
        scriptedModels({
          provider: 'scripted',
          models: ['judge'],
          price: fakePrice,
          vision: options.vision === true,
          turns: options.turns,
          onPrompt: prompt => options.prompts.push(prompt),
        }),
        decidePlugin(
          options.throughSecretsService === true
            ? { model: 'scripted/judge', jev: options.jev }
            : { model: 'scripted/judge', jev: options.jev, resolveSecret: resolveKey },
        ),
      ]).pipe(
        Effect.provideService(Secrets, {
          resolve: ref =>
            ref === 'secret:JEV_API_KEY'
              ? Effect.succeed(Redacted.make(testKey))
              : Effect.fail(
                  new SecretNotFound({
                    ref,
                    variable: 'NOTRECODE_SECRET_JEV_API_KEY',
                    message: `${ref} is not set`,
                    hint: 'Run notre secrets set JEV_API_KEY.',
                  }),
                ),
        }),
      )
      return yield* Effect.scoped(options.use(kernel))
    })

  live('answers with the classifier verdict and calls no model', () =>
    Effect.gen(function* () {
      const server = yield* jevSite
      const prompts: Array<Prompt.Prompt> = []
      yield* withKernel({
        turns: [failingTurn('{"verdict":"fail"}')],
        prompts,
        jev: { enabled: true, endpoint: `${server.baseUrl}/jev/pass` },
        use: kernel =>
          Effect.gen(function* () {
            const outcome = yield* kernel.invoke(decideAsk, asked).pipe(withInvocation(alice))
            assert.deepInclude(outcome, { verdict: 'pass', decidedBy: 'decide/jev', model: null, costMicros: 0 })
            assert.include(outcome.reason, 'Jev scored the evidence')
            assert.lengthOf(prompts, 0, 'the judge model is not called when the classifier answers')
          }),
      })
    }),
  )

  live('resolves the Jev key through the runtime Secrets service when no resolver is passed', () =>
    Effect.gen(function* () {
      const server = yield* jevSite
      const prompts: Array<Prompt.Prompt> = []
      yield* withKernel({
        turns: [failingTurn('{"verdict":"fail"}')],
        prompts,
        jev: { enabled: true, endpoint: `${server.baseUrl}/jev/pass` },
        throughSecretsService: true,
        use: kernel =>
          Effect.gen(function* () {
            const outcome = yield* kernel.invoke(decideAsk, asked).pipe(withInvocation(alice))
            assert.deepInclude(outcome, { verdict: 'pass', decidedBy: 'decide/jev' })
            assert.lengthOf(prompts, 0, 'the key came from Secrets, so the classifier answered')
          }),
      })
    }),
  )

  live('falls back to the judge turn when the classifier abstains', () =>
    Effect.gen(function* () {
      const server = yield* jevSite
      const prompts: Array<Prompt.Prompt> = []
      yield* withKernel({
        turns: [failingTurn('{"verdict":"fail","reason":"the receipt is missing"}')],
        prompts,
        jev: { enabled: true, endpoint: `${server.baseUrl}/jev/slow`, timeoutMillis: 100 },
        use: kernel =>
          Effect.gen(function* () {
            const outcome = yield* kernel.invoke(decideAsk, asked).pipe(withInvocation(alice))
            assert.deepInclude(outcome, { verdict: 'fail', decidedBy: 'decide/judge-turn', reason: 'the receipt is missing', model: 'scripted/judge' })
            assert.lengthOf(prompts, 1, 'the judge turn decided, as it would without the classifier')
            yield* server.release
          }),
      })
    }),
  )

  live('the judge turn sees the images when the classifier abstains', () =>
    Effect.gen(function* () {
      const server = yield* jevSite
      const prompts: Array<Prompt.Prompt> = []
      yield* withKernel({
        turns: [failingTurn('{"verdict":"pass","reason":"the screenshot shows the banner"}')],
        prompts,
        vision: true,
        jev: { enabled: true, endpoint: `${server.baseUrl}/jev/refused` },
        use: kernel =>
          Effect.gen(function* () {
            const outcome = yield* kernel.invoke(decideAsk, { ...asked, images: [red] }).pipe(withInvocation(alice))
            assert.deepInclude(outcome, { verdict: 'pass', decidedBy: 'decide/judge-turn' })
            const files = (prompts[0]?.content ?? []).flatMap(message =>
              message.role === 'user' ? message.content.flatMap(part => (part.type === 'file' ? [part.mediaType] : [])) : [],
            )
            assert.deepStrictEqual(files, ['image/png'])
          }),
      })
    }),
  )
})
