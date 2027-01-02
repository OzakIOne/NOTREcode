import { carriesBuiltinSources, fetchBuiltinSource, releaseBuiltinSource } from '@notrecode/runtime/builtin-source'
import { sourceRawUrlPattern } from '@notrecode/runtime-contracts/build-stamp'
import * as Digest from 'effect/crypto/Digest'
import { Effect, FileSystem, Option, Path, type PlatformError } from 'effect'
import { FetchHttpClient } from 'effect/http'
import type { PluginEditableSource } from './contracts.ts'

/** What a source read leaves when it cannot name a folder: the refusal's own words, then the next step it named. */
const unknown = (error: { readonly message: string; readonly hint: string }): PluginEditableSource => ({
  kind: 'unknown',
  directory: null,
  entry: null,
  note: `${error.message} ${error.hint}`,
})

/**
 * Where a release's built-in plugin keeps its own source (plans/work/plugin-source.md, step 3.5): a release ships a
 * built-in's code and none of its files, so the folder holds the package's files at the commit that release records,
 * checked against the index its build wrote — the same index and the same checked fetch `plugins.edit.start` drafts
 * from, never a second one. One folder per plugin and commit under the installation, outside discovery and cleanup: a
 * second read answers it without asking again, and what an agent changed there is still there.
 *
 * Only `fetch` downloads or writes: a page or a list reads a plugin's anatomy, and a read neither goes to the network
 * nor makes a folder. A folder that is there is answered either way; with no folder and no `fetch`, the note names the
 * one command that fetches it.
 *
 * `None`: this build carries no index, a run from sources, which holds those files itself (the checkout answers).
 */
export const releaseSourceOf = Effect.fn('release source of')(function* (options: {
  readonly home: string
  readonly id: string
  /** `plugins.builtin.plugin-manager.config.builtinSource.url`: a fork or a mirror names its own address. */
  readonly url?: string | undefined
  /** `plugins.anatomy`'s `fetchSource`: the one thing that may fetch, and the only thing that may write. */
  readonly fetch: boolean
}): Effect.fn.Return<Option.Option<PluginEditableSource>, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path | Digest.Digest> {
  if (!carriesBuiltinSources()) return Option.none()
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const read = yield* Effect.result(releaseBuiltinSource({ plugin: options.id }))
  if (read._tag === 'Failure') return Option.some(unknown(read.failure))
  const commit = read.success.sourceCommit
  const parent = path.join(options.home, 'builtin-sources', options.id)
  const folder = path.join(parent, commit.slice(0, 12))
  if (!(yield* fs.exists(folder))) {
    if (!options.fetch)
      return Option.some({
        kind: 'unknown',
        directory: null,
        entry: null,
        note: `A release ships ${options.id}'s code and none of its files: run \`notre plugins anatomy ${options.id} --fetch-source\` to fetch the files of commit ${commit.slice(0, 12)} and check them against this release's index.`,
      })
    yield* fs.makeDirectory(parent, { recursive: true })
    // A folder of this call's own, unique, beside the target: a fetch killed half way leaves one nobody reads, and the
    // target is only ever a folder whose every file arrived and matched, renamed into place in one step.
    const staging = yield* fs.makeTempDirectory({ directory: parent })
    const placed = yield* Effect.gen(function* () {
      const fetched = yield* Effect.result(
        fetchBuiltinSource({ plugin: options.id, entry: read.success, url: options.url ?? sourceRawUrlPattern, into: staging }).pipe(
          Effect.provide(FetchHttpClient.layer),
        ),
      )
      if (fetched._tag === 'Failure') return { refusal: fetched.failure } as const
      // Two reads at once both fetched: the one that gets here first keeps the target, the other drops its own folder.
      if (!(yield* fs.exists(folder))) yield* fs.rename(staging, folder).pipe(Effect.orElseSucceed(() => undefined))

      return { refusal: undefined } as const
    }).pipe(
      // Whatever ends this — a refusal, an interruption, a failure — only this call's own folder goes.
      Effect.ensuring(Effect.ignore(fs.remove(staging, { recursive: true }))),
    )
    if (placed.refusal !== undefined) return Option.some(unknown(placed.refusal))
    if (!(yield* fs.exists(folder)))
      return Option.some(
        unknown({
          message: `the files of ${options.id} were fetched, but ${folder} could not be written`,
          hint: `Check that ${parent} is writable and has room, then run \`notre plugins anatomy ${options.id} --fetch-source\` again.`,
        }),
      )
  }
  const entry = 'src/plugin.ts'

  return Option.some({
    kind: 'builtin',
    directory: folder,
    entry: (yield* fs.exists(path.join(folder, entry))) ? entry : null,
    note: `The files of ${options.id} at commit ${commit.slice(0, 12)}, checked when they were fetched against the index this release's build wrote: read them here, and \`notre plugins edit start ${options.id}\` copies them into a draft you change.`,
  })
})
