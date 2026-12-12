import { Host } from '@maocode/host'
import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { GateCache } from '../../../tooling/gate-cache/cache.ts'
import { registryInputs } from '../../../tooling/gate-cache/inputs.ts'
import { ScratchFailure } from './instance.ts'

/**
 * Every operation the software can serve, read through the real CLI the way `docs/src/collect.ts` reads it for the
 * reference: `mao ops --json` lists only the contracts a boot loaded, so an off-by-default built-in (presence, checks,
 * questions…) would be invisible. Each call runs on a fresh, empty home with every built-in switched on, from an empty
 * directory, with an empty environment: the result depends on the checkout only.
 */
const cliJson = <S extends Schema.Top>(options: { readonly args: ReadonlyArray<string>; readonly schema: S; readonly config?: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const host = yield* Host
    const root = path.resolve(path.dirname(yield* path.fromFileUrl(new URL(import.meta.url))), '..', '..', '..')
    const command = `mao ${options.args.join(' ')}`
    const failed = (message: string) =>
      new ScratchFailure({
        message: `${command}: ${message}`,
        hint: `Run \`node apps/cli/src/main.ts ${options.args.join(' ')}\` in an empty NOTRECODE_HOME and fix what it reports.`,
      })
    const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-verify-registry-' }).pipe(Effect.mapError(error => failed(error.message)))
    if (options.config !== undefined)
      yield* fs.writeFileString(path.join(home, 'config.json'), options.config).pipe(Effect.mapError(error => failed(error.message)))
    const handle = yield* spawner
      .spawn(
        ChildProcess.make(host.execPath, [path.join(root, 'apps', 'cli', 'src', 'main.ts'), ...options.args], {
          cwd: home,
          stdin: 'ignore',
          env: { NOTRECODE_HOME: home, HOME: home, NO_COLOR: '1' },
          extendEnv: false,
        }),
      )
      .pipe(Effect.mapError(error => failed(error.message)))
    const [code, stdout, stderr] = yield* Effect.all(
      [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
      {
        concurrency: 3,
      },
    ).pipe(Effect.mapError(error => failed(error.message)))
    if (Number(code) !== 0) return yield* failed(`exited ${code}: ${stderr.trim().split('\n').slice(-3).join(' | ')}`)
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(options.schema))(stdout).pipe(Effect.mapError(error => failed(error.message.slice(0, 400))))
  }).pipe(Effect.scoped, Effect.withSpan('registry read', { attributes: { command: options.args.slice(0, 2).join(' ') } }))

const Listing = Schema.Array(Schema.Struct({ id: Schema.String }))
const Plugins = Schema.Array(Schema.Struct({ id: Schema.String, kind: Schema.String }))
const Tools = Schema.Struct({ tools: Schema.Array(Schema.Struct({ operation: Schema.String })) })

/** The operation ids the feature map must cover. */
export class Registry {
  /** The static contracts plus every unary operation a boot with every built-in on serves, sorted and unique. */
  static readonly operations = Effect.fn('registry operations')(function* () {
    const plugins = yield* cliJson({ args: ['plugins', 'list', '--json'], schema: Plugins })
    const config = JSON.stringify({
      plugins: { builtin: Object.fromEntries(plugins.filter(plugin => plugin.kind === 'builtin').map(plugin => [plugin.id, { enabled: true }])) },
    })
    const [contracts, served] = yield* Effect.all(
      [
        cliJson({ args: ['ops', '--json'], schema: Listing, config }),
        cliJson({ args: ['ops', 'run', 'tools.list', '{"scope":"all"}', '--json'], schema: Tools, config }),
      ],
      { concurrency: 2 },
    )
    return [...new Set([...contracts.map(entry => entry.id), ...served.tools.map(tool => tool.operation)])].sort()
  })

  /** A listing saved from `mao ops --json` (or any `[{ "id": … }]`): how a test asks "what if the registry grew". */
  static readonly fromFile = Effect.fn('registry from file')(function* (file: string) {
    const fs = yield* FileSystem.FileSystem
    const text = yield* fs
      .readFileString(file)
      .pipe(Effect.mapError(error => new ScratchFailure({ message: `${file}: ${error.message}`, hint: 'Check --registry.' })))
    const listing = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Listing))(text).pipe(
      Effect.mapError(
        error => new ScratchFailure({ message: `${file} is not an operation listing: ${error.message}`, hint: 'Pass `[{ "id": "<operation>" }, …]`.' }),
      ),
    )
    return listing.map(entry => entry.id)
  })

  /**
   * The same listing, skipping the boot when the sources that decide it are unchanged since the last green read: three
   * CLI processes, seconds, against one hash of the registry inputs. `root` is the checkout whose sources are hashed.
   */
  static readonly operationsCached = Effect.fn('registry operations cached')(function* (options: { readonly root: string; readonly noCache: boolean }) {
    return yield* GateCache.value({
      scope: { gate: 'map registry', root: options.root, globs: registryInputs, noCache: options.noCache },
      schema: Schema.Array(Schema.String),
      compute: Registry.operations(),
    })
  })
}
