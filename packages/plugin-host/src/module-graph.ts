import { Effect, Schema, Scope } from 'effect'

/**
 * The module loader one source directory needs but this process cannot provide: Vite is not installed, or it refused the
 * directory. The message carries the recovery step, since it is what a reload reports as `Kept`.
 */
export class ModuleGraphFailed extends Schema.TaggedError<ModuleGraphFailed>()('ModuleGraphFailed', {
  reason: Schema.String,
  hint: Schema.String,
}) {
  override get message() {
    return `${this.reason}. ${this.hint}`
  }
}

/** What a plugin file's module may hold, whichever loader read it; the host decides which export is a plugin. */
export interface PluginModuleLike {
  readonly default?: unknown
  readonly check?: unknown
  readonly isolated?: unknown
  readonly [name: string]: unknown
}

/** One source directory's modules: every import runs the file as it is on disk now, once its helpers are invalidated. */
export interface ModuleGraph {
  /** Imports one plugin file through the graph. The module is the file's current content, helpers included. */
  readonly import: (file: string) => Effect.Effect<PluginModuleLike, ModuleGraphFailed>
  /**
   * Drops every module this graph read, so the next import runs the files as they are on disk now instead of the ones it
   * loaded the first time. Called before importing a plugin whose content or graph changed; the host only re-imports
   * those, so a plugin that did not change keeps the module it was loaded from.
   */
  readonly invalidate: Effect.Effect<void>
}

export interface ModuleGraphOptions {
  /** The plugin source directory Vite serves: a plugin file's relative imports resolve inside it. */
  readonly root: string
  /** Where Vite keeps its transform cache; never inside the source directory a person edits. */
  readonly cacheDir: string
  /**
   * Runs every bare import (`@maocode/kernel`, `effect`, another workspace package) through Node's own loader, so the graph
   * re-reads only the files under `root` and shares every other module with the process. `mao serve --hot` sets it: a
   * built-in package must reach the same kernel and Effect instances the server runs, and Vite would otherwise inline a
   * linked workspace package into a second copy.
   */
  readonly externalPackages?: boolean
}

/**
 * `plugins.imports: 'closure'`: plugin files loaded through Vite's server-side module runner, so a plugin's relative
 * imports are re-read when they change. Node never unloads an ES module, so under the plain loader the same edit leaves
 * the plugin answering from the helper it imported first; Vite owns that graph and can drop a module, which is the only
 * reason it is here — Node's own `${url}?v=` cache-busting cannot reach a file a plugin imports by relative path.
 *
 * Loaded through a dynamic `import('vite')` that only runs when the setting asks for it (`tooling/build-externals.ts`
 * keeps Vite out of every bundle), so a process on the plain loader pays nothing. Invalidation is explicit and
 * deterministic — the host hashes the graph, and the loader drops the modules whose content moved before importing, so
 * no watcher or save debounce decides when a version lands.
 */
export const makeModuleGraph = (options: ModuleGraphOptions): Effect.Effect<ModuleGraph, ModuleGraphFailed, Scope.Scope> =>
  Effect.gen(function* () {
    const shared = {
      root: options.root,
      cacheDir: options.cacheDir,
      appType: 'custom' as const,
      logLevel: 'silent' as const,
      // The host already watches every source, and its hash decides what reloads: a second watcher would only race it.
      server: { middlewareMode: true, watch: null },
    }
    const configuration = options.externalPackages === true ? { ...shared, configFile: false as const, ssr: { external: true as const } } : shared
    const vite = yield* Effect.tryPromise({
      try: () => import('vite'),
      catch: failure =>
        new ModuleGraphFailed({
          reason: `plugins.imports is 'closure', which loads plugin files through Vite, and Vite could not be imported: ${failure instanceof Error ? failure.message : String(failure)}`,
          hint: "Install the workspace dependencies (`pnpm install`) and run maocode from its checkout, or set plugins.imports to 'file'.",
        }),
    })
    const server = yield* Effect.tryPromise({
      try: () => vite.createServer(configuration),
      catch: failure =>
        new ModuleGraphFailed({
          reason: `Vite could not serve the plugin directory ${options.root}: ${failure instanceof Error ? failure.message : String(failure)}`,
          hint: "Fix what Vite refused (a permission, a config file it reads there), or set plugins.imports to 'file'.",
        }),
    })
    yield* Effect.addFinalizer(() => Effect.promise(() => server.close()).pipe(Effect.ignore))
    const runner = vite.createServerModuleRunner(server.environments.ssr)
    const modules = server.environments.ssr.moduleGraph
    return {
      import: (file: string) =>
        Effect.tryPromise({
          try: () => runner.import<PluginModuleLike>(file),
          catch: failure =>
            new ModuleGraphFailed({
              reason: `${file} could not be loaded through Vite's module runner: ${failure instanceof Error ? failure.message : String(failure)}`,
              hint: 'Fix that file and save it again; the plugins serving now keep serving until it loads.',
            }),
        }),
      invalidate: Effect.sync(() => modules.invalidateAll()),
    } satisfies ModuleGraph
  })
