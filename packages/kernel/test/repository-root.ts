import { Effect, type PlatformError, Path } from 'effect'

/**
 * The repository a `<repo>/<group>/<package>/<dir>/<file>.ts` module lives in: a suite under `<package>/test` or a test
 * helper under `<package>/src`. Its own module, free of Vitest and the parser, so a helper package a plain script also
 * imports (`@notrecode/web-testing`) reads the checkout without a dependency on the app it locates.
 */
export const repositoryRootOf = (importMetaUrl: string): Effect.Effect<string, PlatformError.PlatformError | PlatformError.BadArgument, Path.Path> =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const file = yield* path.fromFileUrl(new URL(importMetaUrl))

    return path.dirname(path.dirname(path.dirname(path.dirname(file))))
  })
