import { assert, describe, it } from '@effect/vitest'
import { Effect, Exit, Layer, Logger } from 'effect'
import { local } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

/**
 * A setting for a built-in plugin this build no longer ships (or a name one letter off a real one) is left in a file. The
 * start goes on without it and logs one warning per id: the plugin, the file it is written in, a did-you-mean and the
 * command that removes it. Boot is the same in the installation, the project and the active profile.
 */
const locations = [
  { where: 'installation file', profile: undefined },
  { where: 'project file', profile: undefined },
  { where: 'saved profile', profile: 'work' },
] as const

const leftover = [
  { id: 'gone-plugin', suggestion: undefined },
  { id: 'budget', suggestion: 'budgets' },
] as const

/** Boots the local runtime on `dirs` with `env`, and returns whether the start went on and every warning it logged. */
const bootWarnings = (dirs: { readonly home: string; readonly project: string }, env: Record<string, string>) =>
  Effect.gen(function* () {
    const warnings: Array<string> = []
    const logger = Logger.make(options => {
      if (options.logLevel === 'Warn') warnings.push(String(options.message))
    })
    const boot = yield* Effect.exit(
      Layer.build(local({ project: dirs.project, pluginLoad: 'off' }).pipe(Layer.provide(environment({ NOTRECODE_HOME: dirs.home, ...env })))),
    ).pipe(Effect.scoped, Effect.provideService(Logger.CurrentLoggers, new Set([logger])))

    return { started: Exit.isSuccess(boot), warnings }
  })

describe('a leftover plugins.builtin id', () => {
  for (const location of locations)
    for (const stale of leftover)
      it.effect(
        `boots, warns and names ${stale.id} in the ${location.where}`,
        () =>
          Effect.gen(function* () {
            const dirs = yield* scratch
            const entry = { [stale.id]: { enabled: true } }
            const file =
              location.where === 'installation file'
                ? dirs.installationFile
                : location.where === 'project file'
                  ? dirs.projectFile
                  : `${dirs.home}/profiles/work.json`
            // A project file is read only once its project is trusted: trust is set in the installation file, as config.test.ts does.
            if (location.where === 'project file') yield* dirs.writeJson(dirs.installationFile, { trust: { default: 'trusted', reaskOnChange: false } })
            const document = { plugins: { builtin: entry } }
            // A saved profile is a whole profile document: its settings sit under `config`, with its format, version and name.
            yield* dirs.writeJson(
              file,
              location.profile === undefined ? document : { format: 'notrecode.profile', version: 1, name: location.profile, config: document },
            )
            const { started, warnings } = yield* bootWarnings(dirs, location.profile === undefined ? {} : { NOTRECODE_PROFILE: location.profile })
            assert.isTrue(started, 'the start goes on')
            const line = warnings.find(message => message.includes(stale.id))
            assert.isDefined(line, `a warning names ${stale.id}: ${warnings.join(' | ')}`)
            assert.include(line, file, 'the warning names the file the id is written in')
            assert.include(
              line,
              `notre config unset plugins.builtin.${stale.id} --scope ${location.profile === undefined ? (location.where === 'project file' ? 'project' : 'installation') : 'profile'}`,
            )
            if (stale.suggestion !== undefined) assert.include(line, `Did you mean ${stale.suggestion}?`)
          }).pipe(Effect.scoped, Effect.provide(platform)),
        // A full local boot takes 10 to 20 s on a loaded fleet host: the default 10 s timeout failed it, not the start.
        60_000,
      )

  it.effect(
    'a base profile the active one extends names that profile in its command, not the active one',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const base = `${dirs.home}/profiles/base.json`
        const document = { plugins: { builtin: { budget: { enabled: true } } } }
        yield* dirs.writeJson(base, { format: 'notrecode.profile', version: 1, name: 'base', config: document })
        yield* dirs.writeJson(`${dirs.home}/profiles/work.json`, { format: 'notrecode.profile', version: 1, name: 'work', extends: 'base' })
        const { started, warnings } = yield* bootWarnings(dirs, { NOTRECODE_PROFILE: 'work' })
        assert.isTrue(started, 'the start goes on')
        const line = warnings.find(message => message.includes('budget'))
        assert.isDefined(line, `a warning names budget: ${warnings.join(' | ')}`)
        assert.include(line, base, 'the warning names the base profile file the id is written in')
        // `--profile` is the global flag that makes a named profile the active one: the command writes that profile's own file.
        assert.include(line, 'notre --profile base config unset plugins.builtin.budget --scope profile')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    60_000,
  )
})
