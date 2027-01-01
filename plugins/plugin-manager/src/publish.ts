import type { PluginManifest } from '@notrecode/runtime'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import { admitSource } from './admission.ts'
import type { PublishIndexEntry, PublishPlan } from './contracts.ts'
import { installCommand } from './install-command.ts'
import { Sources } from './sources.ts'
import { Store } from './store.ts'

const gitHint = 'Check that git is installed and that the folder is a repository.'

/** One git question whose refusal is an answer, not a failure: no repository, no remote, no such tag. */
const ask = (cwd: string, ...args: ReadonlyArray<string>) => Sources.runCommand({ command: 'git', args, cwd, hint: gitHint }).pipe(Effect.option)

/** `owner/repo` from any GitHub remote form: `git@github.com:o/r.git`, `https://github.com/o/r(.git)`, `ssh://git@github.com/o/r`. */
const githubRepository = (url: string): string | null => {
  const match = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/u.exec(url.trim())
  return match === null ? null : `${match[1]}/${match[2]}`
}

type Check = PublishPlan['checks'][number]

const check = (options: { readonly check: string; readonly ok: boolean; readonly detail: string; readonly fix: string }): Check => ({
  check: options.check,
  ok: options.ok,
  detail: options.detail,
  fix: options.ok ? null : options.fix,
})

/** A registry file this build reads: version 1 with a list of entries it keeps as written. */
const CatalogFile = Schema.Struct({
  version: Schema.Literals([1, 2]),
  plugins: Schema.Array(Schema.Json),
  packs: Schema.optionalKey(Schema.Array(Schema.Json)),
})
const decodeCatalog = Schema.decodeUnknownOption(Schema.fromJsonString(CatalogFile))
const decodeEntryId = Schema.decodeUnknownOption(Schema.Struct({ id: Schema.String }))

/** What the release adds to a registry: the hash the install will check, and the manifest a reader can compare it with. */
const entryOf = (options: {
  readonly manifest: { readonly id: string; readonly name?: string | undefined; readonly description?: string | undefined }
  readonly source: string
  readonly version: string
  readonly integrity: string
  readonly repository: string
  readonly tag: string
  readonly subdirectory: string
}): PublishIndexEntry => ({
  id: options.manifest.id,
  name: options.manifest.name ?? options.manifest.id,
  description: options.manifest.description ?? '',
  source: options.source,
  version: options.version,
  integrity: options.integrity,
  manifest: `https://raw.githubusercontent.com/${options.repository}/${options.tag}/${options.subdirectory === '' ? '' : `${options.subdirectory}/`}notrecode.plugin.json`,
  // A monorepo layout: the source is the repository, the plugin lives in a subdirectory, and the install needs both.
  path: options.subdirectory === '' ? null : options.subdirectory,
})

/**
 * Adds or updates one entry in the catalog file the publisher named. Without `write` nothing is touched, so
 * `notre plugins publish --index registry.json` is a preview; a file that exists but is not a version 1 catalog is
 * refused, never overwritten.
 */
const writeIndex = Effect.fn('plugin publish index')(function* (options: {
  readonly file: string
  readonly write: boolean
  readonly entry: PublishIndexEntry | null
}) {
  const fs = yield* FileSystem.FileSystem
  if (options.entry === null)
    return yield* Store.failed(
      'a registry entry needs a GitHub remote to install from',
      'Put the plugin on GitHub first (`gh repo create <id> --public --source . --push`), then publish the entry.',
    )
  const exists = yield* fs.exists(options.file)
  const current = exists ? decodeCatalog(yield* fs.readFileString(options.file)) : Option.some({ version: 2 as const, plugins: [], packs: [] })
  if (Option.isNone(current))
    return yield* Store.failed(
      `${options.file} is not a notrecode.catalog.json (version 1 or 2)`,
      'Point --index at a catalog file, or let this create one: a file that exists must be a catalog, so a typo never overwrites something else.',
    )
  const entries = current.value.plugins
  const idOf = (value: Schema.Json) => Option.getOrNull(decodeEntryId(value))?.id
  const at = entries.findIndex(value => idOf(value) === options.entry?.id)
  const plugins: ReadonlyArray<Schema.Json> = at === -1 ? [...entries, options.entry] : entries.map((value, index) => (index === at ? options.entry : value))
  // Always written as version 2 so the entry's `path` is never dropped by a reader; the packs a file already holds stay.
  if (options.write) yield* fs.writeFileString(options.file, `${JSON.stringify({ version: 2, plugins, packs: current.value.packs ?? [] }, null, 2)}\n`)

  return {
    file: options.file,
    action: options.write ? (at === -1 ? ('added' as const) : ('updated' as const)) : ('preview' as const),
    plugins: plugins.length,
  }
})

/**
 * Whether the release carries the source a person edits (plans/work/plugin-source.md, point 4): the tree at `commit`,
 * unpacked into a folder of its own and read as files. It is the tree a tag publishes, never the working folder, so an
 * ignored file or a build nobody committed cannot stand in for the source. A refusal keeps `admitSource`'s own words and
 * names the command that retries the publish.
 */
const admitRelease = Effect.fn('plugin publish source')(function* (options: {
  /** The repository's top folder: `git archive` reads its tree-ish from there and filters by the folder it runs in. */
  readonly top: string
  readonly commit: string
  readonly subdirectory: string
  readonly manifest: PluginManifest
  readonly retry: string
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const work = yield* fs.makeTempDirectory({ prefix: 'notrecode-publish-' })
  const archive = path.join(work, 'tree.tar')
  const root = path.join(work, 'tree')

  return yield* Effect.gen(function* () {
    yield* Sources.runCommand({
      command: 'git',
      args: ['archive', '--format=tar', `--output=${archive}`, options.subdirectory === '' ? options.commit : `${options.commit}:${options.subdirectory}`],
      cwd: options.top,
      hint: 'Commit the plugin folder first (`git add` and `git commit`): a tag publishes what its commit holds.',
    })
    yield* fs.makeDirectory(root, { recursive: true })
    yield* Sources.runCommand({ command: 'tar', args: ['-xf', archive, '-C', root], cwd: work, hint: 'Check that tar is installed.' })
    const report = yield* admitSource({ root, manifest: options.manifest })
    if (!report.admitted) return yield* Store.failed(report.message, `${report.hint} Commit the source, then retry with \`${options.retry}\`.`)

    return report
  }).pipe(
    Effect.ensuring(fs.remove(work, { recursive: true, force: true }).pipe(Effect.orElseSucceed(() => undefined))),
    Store.orFail('Check the plugin folder, git, tar and this installation’s temporary folder, then retry.'),
  )
})

/**
 * Publishing on GitHub (plans/work/marketplace-plan.md D6): a plugin in a public repository is installable as
 * `github:owner/repo#tag` with no registry, account or token. The plan reads the manifest the install would read, the
 * remote, the tree and the tag; `push` creates and pushes the tag only when every other check holds.
 */
const plan = Effect.fn('plugin publish plan')(function* (options: {
  readonly path: string | undefined
  readonly cwd: string
  readonly push: boolean
  readonly index?: string | undefined
  readonly write?: boolean | undefined
}) {
  const path = yield* Path.Path
  const fs = yield* FileSystem.FileSystem
  // Real, so its path inside the repository compares with what git prints (macOS temp directories are links).
  const directory = yield* fs
    .realPath(path.resolve(options.cwd, options.path ?? '.'))
    .pipe(Effect.mapError(() => Store.failed(`${options.path ?? options.cwd} does not exist`, 'Pass the plugin folder, or run this from inside it.')))
  const manifest = yield* Sources.readManifest(directory)
  const version = manifest.version ?? '0.0.0'
  const tag = `v${version}`
  const top = yield* ask(directory, 'rev-parse', '--show-toplevel')
  const remote = Option.isNone(top) ? Option.none<string>() : yield* ask(directory, 'remote', 'get-url', 'origin')
  const repository = Option.getOrNull(Option.map(remote, githubRepository))
  const status = Option.isNone(top) ? Option.none<string>() : yield* ask(directory, 'status', '--porcelain', '--', '.')
  const tagged = Option.isNone(top) ? Option.none<string>() : yield* ask(directory, 'tag', '--list', tag)
  const hasTag = Option.match(tagged, { onNone: () => false, onSome: text => text === tag })
  const clean = Option.match(status, { onNone: () => false, onSome: text => text === '' })
  const subdirectory = Option.match(top, { onNone: () => '', onSome: root => path.relative(root, directory) })
  const toplevel = Option.getOrNull(top)
  /** The commit a tag would name: the one this publish reviews, and the only one it pushes. */
  const head = Option.isNone(top) ? null : Option.getOrNull(yield* ask(directory, 'rev-parse', 'HEAD'))
  const taggedCommit = hasTag ? Option.getOrNull(yield* ask(directory, 'rev-parse', `${tag}^{commit}`)) : null
  const retry = `notre plugins publish${options.path === undefined ? '' : ` --path ${options.path}`}`
  // A tag is read before it is written: one that already names another commit is refused, never moved, because that
  // commit is what a later install would fetch under the version this release claims.
  if (head !== null && taggedCommit !== null && taggedCommit !== head)
    return yield* Store.failed(
      `${tag} already points at ${taggedCommit}, not at ${head}, the commit this publish read`,
      `Review ${taggedCommit} (\`git show ${taggedCommit}\`), or bump the version in the manifest and run \`${retry}\`. If nobody installed from ${tag} yet, move it: \`git tag -f ${tag} ${head}\`.`,
    )
  const report = head === null || toplevel === null ? null : yield* admitRelease({ top: toplevel, commit: head, subdirectory, manifest, retry })
  const source = repository === null ? null : `github:${repository}#${tag}`
  const install = source === null ? null : installCommand({ source, path: subdirectory })
  const checks: ReadonlyArray<Check> = [
    check({ check: 'manifest', ok: true, detail: `${manifest.id} ${version}, entry ${manifest.entry}`, fix: '' }),
    check({
      check: 'github',
      ok: repository !== null,
      detail: Option.match(top, {
        onNone: () => 'not a git repository',
        onSome: () => Option.getOrElse(remote, () => 'no origin remote'),
      }),
      fix: Option.isNone(top)
        ? `git init && git add . && git commit -m "${manifest.id} ${version}" && gh repo create ${manifest.id} --public --source . --push`
        : `gh repo create ${manifest.id} --public --source . --push`,
    }),
    check({
      check: 'clean',
      ok: clean,
      detail: clean ? 'nothing uncommitted' : 'uncommitted changes',
      fix: `commit them first: git add . && git commit -m "${manifest.id} ${version}"`,
    }),
    // The source check is the one that never passes on a plan: a tree without it is refused before this list exists.
    ...(report === null ? [] : [check({ check: 'source', ok: true, detail: report.message, fix: '' })]),
    check({ check: 'tagged', ok: hasTag, detail: hasTag ? `${tag} exists` : `no ${tag} tag yet`, fix: 'notre plugins publish --push' }),
  ]
  const blocking = checks.filter(each => !each.ok && each.check !== 'tagged')
  /** Tags exactly the commit this plan reviewed and pushes that tag; never whatever the folder holds by then. */
  const publish = (commit: string) =>
    Effect.gen(function* () {
      if (!hasTag)
        yield* Sources.runCommand({
          command: 'git',
          args: ['tag', '-a', tag, '-m', `${manifest.id} ${version}`, commit],
          cwd: directory,
          hint: 'Check that you may write tags in this repository.',
        })
      yield* Sources.runCommand({
        command: 'git',
        args: ['push', 'origin', tag],
        cwd: directory,
        hint: 'Check your access to the GitHub repository (gh auth status) and retry.',
      })

      return true
    }).pipe(Effect.withSpan('plugin publish', { attributes: { plugin: manifest.id, tag } }))
  const pushed = options.push && blocking.length === 0 && head !== null ? yield* publish(head) : false

  const integrity = yield* Store.contentHash(directory)
  const entry = source === null || repository === null ? null : entryOf({ manifest, source, version, integrity, repository, tag, subdirectory })
  const written =
    options.index === undefined ? null : yield* writeIndex({ file: path.resolve(options.cwd, options.index), write: options.write === true, entry })

  const firstFix = blocking[0]?.fix
  const next =
    firstFix !== undefined && firstFix !== null
      ? `Fix first: ${firstFix}`
      : pushed || hasTag
        ? `Published: share \`${install}\`.`
        : `Ready: \`notre plugins publish --push\` tags ${tag} and pushes it; then share \`${install}\`.`
  return {
    id: manifest.id,
    version,
    directory,
    repository,
    tag,
    source,
    install,
    entry,
    index: written,
    checks: checks.map(each => (each.check === 'tagged' && pushed ? { ...each, ok: true, detail: `${tag} pushed`, fix: null } : each)),
    pushed,
    next,
  } satisfies PublishPlan
})

export class Publish {
  static readonly plan = plan
}
