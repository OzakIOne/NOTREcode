/**
 * What this build of NOTREcode is: its version, and the commit and commit time `apps/cli/build.ts` stamps into a bundle.
 * Import-free, so the CLI's entry inlines it and `notre --version` loads no chunk; `system.version` reads the same values.
 */
declare global {
  /**
   * Injected by `apps/cli/build.ts` through rolldown's `transform.define`, which replaces `globalThis.NOTRE_SOURCE_COMMIT`
   * with the checkout's `git rev-parse HEAD`: what a bug report needs to name the build. Undeclared when `notre` runs from
   * sources, or when a tarball build had no Git metadata.
   */
  var NOTRE_SOURCE_COMMIT: string | undefined
  /** The same build's commit time (`git log -1 --format=%cI`), when `NOTRE_SOURCE_COMMIT` is stamped. */
  var NOTRE_SOURCE_TIME: string | undefined
}

/** The release version: a release bumps it here (`chore(release): version x.y.z`). */
export const notrecodeVersion = '0.2.0'

/** The repository releases are published from: a commit's page is `<sourceRepository>/commit/<sha>`. */
export const sourceRepository = 'https://github.com/astahmer/notrecode'
