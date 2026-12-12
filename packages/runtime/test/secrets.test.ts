import { assert, describe, it } from '@effect/vitest'
import { ConfigProvider, Effect, Layer, Option, Redacted } from 'effect'
import { layerEnvSecrets, type LocatedSecret, SecretNotFound, Secrets } from '../src/index.ts'

const value = 'tok-3f9a-very-secret'

const secretsFrom = (env: Record<string, string>, mapping?: Record<string, string>) =>
  layerEnvSecrets(mapping ? { mapping } : {}).pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))))

describe('secrets', () => {
  it.effect('secret:ALIAS reads NOTRECODE_SECRET_<ALIAS>, or the variable the mapping names', () =>
    Effect.gen(function* () {
      const byConvention = yield* Effect.flatMap(Effect.service(Secrets), secrets => secrets.resolve('secret:cli_token')).pipe(
        Effect.provide(secretsFrom({ NOTRECODE_SECRET_CLI_TOKEN: value })),
      )
      assert.strictEqual(Redacted.value(byConvention), value)
      const mapped = yield* Effect.flatMap(Effect.service(Secrets), secrets => secrets.resolve('secret:ANTHROPIC')).pipe(
        Effect.provide(secretsFrom({ ANTHROPIC_API_KEY: value }, { ANTHROPIC: 'ANTHROPIC_API_KEY' })),
      )
      assert.strictEqual(Redacted.value(mapped), value)
    }),
  )

  it.effect('a resolved value never prints: string, JSON and template show <redacted>', () =>
    Effect.gen(function* () {
      const secret = yield* Effect.flatMap(Effect.service(Secrets), secrets => secrets.resolve('secret:X')).pipe(
        Effect.provide(secretsFrom({ NOTRECODE_SECRET_X: value })),
      )
      const printed = [String(secret), JSON.stringify({ secret }), `${secret}`]
      for (const text of printed) assert.notInclude(text, value)
      assert.include(printed[0], '<redacted>')
    }),
  )

  it.effect('a missing secret names the variable to set, never a value', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        Effect.flatMap(Effect.service(Secrets), secrets => secrets.resolve('secret:MISSING')).pipe(Effect.provide(secretsFrom({ OTHER: value }))),
      )
      assert.instanceOf(error, SecretNotFound)
      assert.deepInclude(error, { ref: 'secret:MISSING', variable: 'NOTRECODE_SECRET_MISSING' })
      assert.include(error.message, 'export NOTRECODE_SECRET_MISSING')
      assert.include(error.hint, 'mao secrets set MISSING')
      assert.notInclude(error.message, value)
    }),
  )
})

describe('the backend chain after the environment', () => {
  const fromChain = (lookup: (ref: string) => Effect.Effect<Option.Option<LocatedSecret>, SecretNotFound>) =>
    layerEnvSecrets({ lookup }).pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))))

  it.effect('the environment is read first: a stored key is never consulted while the variable is set', () =>
    Effect.gen(function* () {
      let asked = 0
      const secrets = yield* Effect.service(Secrets).pipe(
        Effect.provide(
          layerEnvSecrets({
            lookup: () =>
              Effect.sync(() => {
                asked += 1
                return Option.some({ value: Redacted.make('from-store'), store: 'file' })
              }),
          }).pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_SECRET_K: value } })))),
        ),
      )
      assert.strictEqual(Redacted.value(yield* secrets.resolve('secret:K')), value)
      assert.strictEqual(asked, 0)
    }),
  )

  it.effect('a key only the chain has resolves to its value, and the reference is never printed with it', () =>
    Effect.gen(function* () {
      const secrets = yield* Effect.service(Secrets).pipe(
        Effect.provide(
          layerEnvSecrets({
            lookup: () => Effect.succeed(Option.some({ value: Redacted.make(value), store: 'file' })),
          }).pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })))),
        ),
      )
      const resolved = yield* secrets.resolve('secret:K')
      assert.strictEqual(Redacted.value(resolved), value)
      assert.notInclude(JSON.stringify({ resolved }), value)
    }),
  )

  it.effect('a chain that answers none is the environment-only layer: same message, same failure', () =>
    Effect.gen(function* () {
      const secrets = yield* Effect.service(Secrets).pipe(Effect.provide(fromChain(() => Effect.succeed(Option.none()))))
      const error = yield* Effect.flip(secrets.resolve('secret:K'))
      assert.instanceOf(error, SecretNotFound)
      assert.include(error.message, 'export NOTRECODE_SECRET_K')
      assert.include(error.hint, 'mao secrets set K')
    }),
  )

  it.effect('a chain failure keeps its own hint instead of becoming a plain missing variable', () =>
    Effect.gen(function* () {
      const secrets = yield* Effect.service(Secrets).pipe(
        Effect.provide(
          fromChain(() =>
            Effect.fail(
              new SecretNotFound({
                ref: 'secret:K',
                variable: 'NOTRECODE_SECRET_K',
                message: 'secret:K could not be read from file',
                hint: 'Run `chmod 600 /home/x/.maocode/secrets/store.json`, then retry.',
              }),
            ),
          ),
        ),
      )
      const error = yield* Effect.flip(secrets.resolve('secret:K'))
      assert.include(error.message, 'could not be read from file')
      assert.include(error.hint, 'chmod 600')
    }),
  )
})
