import { platformDirectory, platformOf } from '@maocode/host'
import { contributeUi } from '@maocode/runtime-contracts/ui'
import { instructionsSettingsSection } from './ui-metadata.ts'
import { contribute, definePlugin, Kernel } from '@maocode/kernel'
import { Config, Effect, Option, Path, Schema } from 'effect'
import { type InstructionDocument, InstructionsError, instructionsList, instructionsResolve, type ResolveInput } from './contracts.ts'
import { type DiscoveryOptions, type DiscoveryView, makeDiscovery, type ProjectTrust } from './discovery.ts'

export type InstructionsOptions = Partial<DiscoveryOptions>

const defaults: Omit<DiscoveryOptions, 'home' | 'globalRoots'> = {
  userFiles: [],
  fileNames: ['AGENTS.md', 'CLAUDE.md', 'CLAUDE.local.md'],
  ruleDirectories: ['.claude/rules'],
  workspaceMarkers: ['.jj', '.git'],
  maxImportDepth: 4,
  externalImports: 'deny',
  maxBytes: 1024 * 1024,
  cacheCapacity: 512,
  racyWindowMillis: 2_000,
}

/** The part of the runtime's `trust.status` report an external import reads. */
const TrustVerdict = Schema.Struct({ status: Schema.Literals(['trusted', 'untrusted', 'changed']) })
const decodeTrustVerdict = Schema.decodeUnknownOption(TrustVerdict)

/**
 * The project-trust floor `externalImports: 'trusted'` consults, through the kernel: the runtime's own `trust.status`,
 * about its own project — the repository a human trusted, not `cwd`, which is usually a subdirectory whose `.maocode/`
 * holds nothing and would therefore read as trusted. An unreadable verdict trusts nothing. A kernel with no
 * `trust.status` has no trust model at all (a plugin test, an embedding) and also trusts nothing: the import stays
 * skipped with the recovery path that opens it.
 */
const projectTrust = (): Effect.Effect<ProjectTrust, never, Kernel> =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    if (Option.isNone(yield* Effect.option(kernel.operation('trust.status')))) return () => Effect.succeed(false)
    return () =>
      kernel.invokeEncoded('trust.status', {}).pipe(
        Effect.map(report =>
          Option.match(decodeTrustVerdict(report), {
            onNone: () => false,
            onSome: verdict => verdict.status === 'trusted',
          }),
        ),
        Effect.orElseSucceed(() => false),
      )
  })

/**
 * `instructions.resolve` and `instructions.list` over the files on disk. `FileSystem` and `Path` are requirements of the
 * setup, resolved once here: a host without them does not load the plugin, rather than answering that it found no
 * instruction files. The parse cache lives in the plugin's generation, so a reload starts from fresh parses.
 */
export const instructionsPlugin = (options: InstructionsOptions = {}) =>
  definePlugin({
    id: 'instructions',
    version: '1.0.0',
    operations: [instructionsResolve, instructionsList],
    setup: Effect.gen(function* () {
      const home = options.home ?? Option.getOrUndefined(yield* Config.option(Config.String('HOME')))
      const path = yield* Path.Path
      // The user's own instructions live under the platform's config directory (`~/.config` on Linux,
      // `~/Library/Application Support` on macOS), beside the other settings a person's session keeps there.
      const userConfig = Option.getOrUndefined(yield* Config.option(Config.String('XDG_CONFIG_HOME')))
      const globalRoots =
        options.globalRoots ??
        (home === undefined
          ? []
          : [
              path.join(
                platformDirectory('config', { env: userConfig === undefined ? {} : { XDG_CONFIG_HOME: userConfig }, platform: platformOf(), user: home }),
                'maocode',
              ),
            ])
      const settings = { ...defaults, ...options, home, globalRoots }
      const { discover } = yield* makeDiscovery(settings)
      /**
       * One discovery. `externalImports: 'trusted'` asks the runtime's trust floor first; the other policies never reach
       * the kernel, and discovery asks the thunk it gets at most once, only when an import leaves the workspace.
       */
      const run = (input: ResolveInput): Effect.Effect<DiscoveryView, InstructionsError, Kernel> =>
        settings.externalImports === 'trusted' ? Effect.flatMap(projectTrust(), trust => discover(input, trust)) : discover(input)
      return [
        contributeUi({ plugin: 'instructions', entries: [instructionsSettingsSection] }),
        contribute(instructionsResolve).impl({
          name: 'files',
          run: input =>
            run(input).pipe(
              Effect.map(found => ({
                workspaceRoot: found.workspaceRoot,
                documents: found.entries.flatMap(({ entry, content }): Array<InstructionDocument> => {
                  if (content === undefined || entry.hash === undefined) return []
                  const optional: { -readonly [Key in 'applyTo' | 'matched']?: InstructionDocument[Key] } = {}
                  if (entry.applyTo !== undefined) optional.applyTo = entry.applyTo
                  if (entry.matched !== undefined) optional.matched = entry.matched
                  return [{ path: entry.path, scope: entry.scope, content, reason: entry.reason, hash: entry.hash, ...optional }]
                }),
              })),
            ),
        }),
        contribute(instructionsList).impl({
          name: 'files',
          run: input =>
            run(input).pipe(
              Effect.map(found => ({ workspaceRoot: found.workspaceRoot, entries: found.entries.map(item => item.entry), diagnostics: found.diagnostics })),
            ),
        }),
      ]
    }),
  })
