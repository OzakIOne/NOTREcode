import { Config, Effect, Option, Path } from 'effect'

/**
 * The project directory a command acts on: `NOTRECODE_PROJECT` when set (tests, scripts, a shell alias), else `MAO_PROJECT`
 * (exported into an agent turn's shell, so a nested `mao` acts on the turn's project even from a thread workspace), else
 * the current directory: `Path.resolve` of a relative path starts from the working directory.
 */
export const projectPath = Effect.gen(function* () {
  const path = yield* Path.Path
  const configured = yield* Config.option(Config.String('NOTRECODE_PROJECT'))
  const fromTurn = yield* Config.option(Config.String('MAO_PROJECT'))
  return path.resolve(
    Option.getOrElse(
      Option.orElse(configured, () => fromTurn),
      () => '.',
    ),
  )
})
