import { assert, describe, it } from '@effect/vitest'
import { chatBridgeStatus } from '@maocode/chat-bridge/contracts'
import { Kernel } from '@maocode/kernel'
import { secretsSet } from '@maocode/runtime-contracts/secret-backends'
import { Effect, Layer, Redacted } from 'effect'
import { local, type ProfileOptions, type Runtime } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

/** One process lifetime on `home` with nothing in its environment: the token can only come from a secret store. */
const session = <A, E>(options: { readonly home: string; readonly profile: ProfileOptions; readonly use: Effect.Effect<A, E, Kernel | Runtime> }) =>
  options.use.pipe(Effect.provide(local(options.profile).pipe(Layer.provide(environment({ NOTRECODE_HOME: options.home })))))

/**
 * `mao secrets set DISCORD_BOT_TOKEN` stores the token in a secret store, which a plugin can read only through the
 * kernel. The chat bridge resolved it while its own generation was being set up, before any kernel answered, so a cold
 * `mao serve` reported the stored token as not set and never listened, while a hot reload of the same config worked.
 */
describe('the chat bridge built-in', () => {
  it.live('reads a bot token kept in a secret store on a cold boot', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* dirs.writeJson(dirs.installationFile, {
        plugins: {
          builtin: {
            'secret-stores': { config: { writeTo: 'file' } },
            // A closed local port: nothing here may reach Discord.
            'chat-bridge': {
              enabled: true,
              config: { discordGuild: '123456789012345678', discordChannel: '1578827168488628244', discordApi: 'http://127.0.0.1:9' },
            },
          },
        },
      })
      const profile: ProfileOptions = { project: dirs.project, pluginLoad: 'off' }
      yield* session({
        home: dirs.home,
        profile,
        use: Effect.flatMap(Kernel, kernel => kernel.invoke(secretsSet, { value: Redacted.make('bot-token-not-real'), alias: 'DISCORD_BOT_TOKEN' })),
      })
      const status = yield* session({ home: dirs.home, profile, use: Effect.flatMap(Kernel, kernel => kernel.invoke(chatBridgeStatus, {})) })
      assert.strictEqual(status.connection.problem, null, `the stored token was not read: ${status.connection.problem}`)
      assert.strictEqual(status.connection.platform, 'discord')
    }).pipe(Effect.provide(platform)),
  )
})
