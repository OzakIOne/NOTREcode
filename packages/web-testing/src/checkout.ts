import { repositoryRootOf } from '@notrecode/kernel-test/repository-root'
import { Effect, Path } from 'effect'

/**
 * The checkout's own entry points a browser test starts: the web app's dev entry, build and artifacts, and the CLI's
 * source entry and bundle build.
 * They are located from the repository this package sits in (`repositoryRootOf`, shared with `@notrecode/kernel-test`),
 * not through `import.meta.resolve('@notrecode/web/package.json')`: the web app's own tests import this package, so a
 * dependency on the app would close a workspace cycle (`node --run lint:cycles`).
 */
export const checkout = Effect.gen(function* () {
  const path = yield* Path.Path
  const root = yield* Effect.orDie(repositoryRootOf(import.meta.url))
  const web = path.join(root, 'apps', 'web')

  return {
    root,
    web,
    cliMain: path.join(root, 'apps', 'cli', 'src', 'main.ts'),
    cliBuild: path.join(root, 'apps', 'cli', 'build.ts'),
    webBuild: path.join(web, 'src', 'build.ts'),
  }
})
