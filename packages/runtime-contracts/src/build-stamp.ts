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
  /**
   * The `builtin-sources.json` this build wrote, defined into the bundle by `apps/cli/build.ts` from the same commit as
   * `NOTRE_SOURCE_COMMIT`: which folder each built-in package came from, its version, and the sha256 of every file of
   * that folder. Undefined when `notre` runs from sources, which holds those files itself, and in a tarball build with
   * no Git metadata. A binary has no folder beside it to read, so it carries this rather than a path.
   */
  var NOTRE_BUILTIN_SOURCES: string | undefined
}

/** The release version: a release bumps it here (`chore(release): version x.y.z`). */
export const notrecodeVersion = '0.2.0'

/** The repository releases are published from: a commit's page is `<sourceRepository>/commit/<sha>`. */
export const sourceRepository = 'https://github.com/astahmer/notrecode'

/**
 * The same repository's files at a commit, as the URL pattern a release fetches built-in source with: `{commit}` is
 * replaced by the release's `sourceCommit` and `{path}` by a repository-relative path (`plugins/inspect/src/index.ts`).
 * A setting (`plugins.builtinSource.url`) may name another one, for a fork or a mirror.
 */
export const sourceRawUrlPattern = `${sourceRepository.replace('//github.com/', '//raw.githubusercontent.com/')}/{commit}/{path}`
