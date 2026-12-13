import { assert } from '@effect/vitest'
import { Effect, FileSystem, type PlatformError, Path, Schema } from 'effect'
import { parseSync, Visitor } from 'oxc-parser'
import { repositoryRootOf } from './repository-root.ts'

/**
 * Node globals a browser does not have. `process`, `Buffer` and `require` are the ones a Node import brings along.
 */
const globalNames: ReadonlySet<string> = new Set(['process', 'Buffer', 'require'])

/**
 * The Node globals a module's *code* uses, from the AST: this repository's prose names many things "in this process",
 * and a property named `process` is not the global.
 */
export const nodeGlobalsOf = (source: string, file: string): ReadonlyArray<string> => {
  const identifiers: Array<unknown> = []
  const names: Array<string> = []
  const nonGlobals = new Set<unknown>()
  const visitor = new Visitor({
    Identifier: node => {
      if (!globalNames.has(node.name)) return
      identifiers.push(node)
      names.push(node.name)
    },
    Property: node => nonGlobals.add(node.key),
    MemberExpression: node => {
      if (!node.computed) nonGlobals.add(node.property)
    },
  })
  visitor.visit(parseSync(file, source).program)
  const found = new Set<string>()
  for (const [index, identifier] of identifiers.entries()) {
    const name = names[index]
    if (name !== undefined && !nonGlobals.has(identifier)) found.add(name)
  }
  return [...found]
}

/** Every specifier a module loads at run time: type-only imports are erased and cannot pull a Node module into a page. */
export const specifiersOf = (source: string, file: string): ReadonlyArray<string> => {
  const specifiers: Array<string> = []
  const push = (specifier: string) => {
    if (specifier !== '') specifiers.push(specifier)
  }
  const visitor = new Visitor({
    ImportDeclaration: node => {
      if (node.importKind !== 'type') push(node.source.value)
    },
    ExportNamedDeclaration: node => {
      if (node.exportKind !== 'type' && node.source !== null) push(node.source.value)
    },
    ExportAllDeclaration: node => {
      if (node.exportKind !== 'type') push(node.source.value)
    },
    ImportExpression: node => {
      if (node.source.type === 'Literal' && typeof node.source.value === 'string') push(node.source.value)
    },
  })
  visitor.visit(parseSync(file, source).program)
  return specifiers
}

interface WorkspaceIndex {
  readonly directory: string
  readonly exports: ReadonlyMap<string, string>
}

const PackageManifest = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  exports: Schema.optionalKey(Schema.Union([Schema.String, Schema.Record(Schema.String, Schema.Json)])),
})

/** `@notrecode/x` and `@notrecode/x/sub` → the workspace package's directory, from its own `package.json` `name`. */
const workspaceIndex = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const index = new Map<string, WorkspaceIndex>()
    for (const group of ['packages', 'plugins', 'apps', 'deploy']) {
      const entries = yield* fs.readDirectory(path.join(root, group)).pipe(Effect.orElseSucceed(() => []))
      for (const entry of entries) {
        const directory = path.join(root, group, entry)
        const raw = yield* fs.readFileString(path.join(directory, 'package.json')).pipe(Effect.orElseSucceed(() => ''))
        if (raw === '') continue
        const manifest = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(PackageManifest))(raw).pipe(Effect.orElseSucceed(() => undefined))
        if (manifest === undefined || manifest.name === undefined) continue
        const exports = new Map<string, string>()
        if (typeof manifest.exports === 'string') exports.set('.', manifest.exports)
        else if (manifest.exports !== undefined)
          for (const [key, value] of Object.entries(manifest.exports)) if (typeof value === 'string') exports.set(key, value)
        index.set(manifest.name, { directory, exports })
      }
    }

    return index
  })

export interface ImportGraph {
  readonly modules: ReadonlyArray<string>
  readonly specifiers: ReadonlyArray<{ readonly from: string; readonly specifier: string }>
  readonly externals: ReadonlyArray<string>
}

/** Every module this repository owns behind `entry`, with the specifier that reached each one and the bare imports. */
const browserSafeGraph = (options: {
  /** The module a page imports, as an absolute path. */
  readonly entry: string
  /** The repository the entry's `@notrecode/*` imports resolve in. */
  readonly repository: string
}): Effect.Effect<ImportGraph, PlatformError.PlatformError | PlatformError.BadArgument, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const index = yield* workspaceIndex(options.repository)
    const firstExisting = (candidates: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        for (const candidate of candidates) if (yield* fs.exists(candidate)) return candidate

        return candidates[0] ?? ''
      })
    const modules = new Set<string>()
    const specifiers: Array<{ readonly from: string; readonly specifier: string }> = []
    const externals = new Set<string>()
    const queue = [options.entry]
    while (queue.length > 0) {
      const module = queue.pop()
      if (module === undefined || modules.has(module)) continue
      modules.add(module)
      const source = yield* fs.readFileString(module)
      for (const specifier of specifiersOf(source, module)) {
        specifiers.push({ from: module, specifier })
        if (specifier.startsWith('.')) {
          const resolved = path.resolve(path.dirname(module), specifier)
          queue.push(yield* firstExisting([resolved, `${resolved}.ts`, path.join(resolved, 'index.ts')]))
          continue
        }
        const segments = specifier.split('/')
        const name = specifier.startsWith('@') ? segments.slice(0, 2).join('/') : segments[0]
        const workspace = name === undefined ? undefined : index.get(name)
        if (name === undefined || workspace === undefined) {
          externals.add(specifier)
          continue
        }
        const rest = specifier.slice(name.length + 1)
        const target = workspace.exports.get(rest === '' ? '.' : `./${rest}`) ?? workspace.exports.get('.')
        if (target === undefined) {
          externals.add(specifier)
          continue
        }
        queue.push(path.join(workspace.directory, target))
      }
    }

    return { modules: [...modules].sort(), specifiers, externals: [...externals].sort() } satisfies ImportGraph
  })

export interface BrowserSafeOptions {
  /** The module a page imports, as an absolute path. */
  readonly entry: string
  /** Bare specifiers the browser build may resolve. Add one only with the reason it is browser-safe. */
  readonly allowed: ReadonlySet<string>
  /** Packages a plausible edit would pull in that need Node: the platform layer, the socket library, the server ones. */
  readonly nodeOnly: ReadonlySet<string>
  /** The repository the entry lives in; defaults to this kit's own, which is the repository under test. */
  readonly repository?: string
}

/**
 * Fails on the first thing a browser cannot run behind `entry`: a `node:` builtin, a Node-only package, a bare import
 * nobody reviewed, or a Node global used in code. Vite only warns "externalized for browser compatibility" and the page
 * breaks at run time, so each browser-pruned entry carries this guard. Returns the graph, so a caller can also pin a
 * module that must stay out of it.
 */
export const assertBrowserSafe = (
  options: BrowserSafeOptions,
): Effect.Effect<ImportGraph, PlatformError.PlatformError | PlatformError.BadArgument, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const repository = options.repository ?? (yield* repositoryRootOf(new URL(import.meta.url).href))
    const graph = yield* browserSafeGraph({ entry: options.entry, repository })

    assert.isAtLeast(graph.modules.length, 1, 'the walk found no modules: check the entry path')
    for (const { from, specifier } of graph.specifiers) {
      assert.notMatch(specifier, /^node:/u, `${path.relative(repository, from)} imports ${specifier}, which a browser cannot load`)
      assert.isFalse(options.nodeOnly.has(specifier), `${path.relative(repository, from)} imports ${specifier}, which needs Node`)
    }
    assert.deepStrictEqual(
      graph.externals.filter(external => !options.allowed.has(external)),
      [],
      'unreviewed browser imports: add each to the allowlist with why it is browser-safe',
    )
    for (const module of graph.modules) {
      assert.deepStrictEqual(
        nodeGlobalsOf(yield* fs.readFileString(module), module),
        [],
        `${path.relative(repository, module)} uses a Node global a browser does not have`,
      )
    }

    return graph
  })
