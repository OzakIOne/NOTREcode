import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { type Node, parseSync, Visitor } from 'oxc-parser'

/**
 * A layer that reads its panel's params (`IslandParams`, `islandParams(...)`) is provided with `{ local: true }`.
 * `Component.provide` builds a Layer passed as a value once and shares it between the instances that resolve from it,
 * so a second panel of the same kind reads the first one's params: "Open in Questions" on a thread beside an open
 * unscoped Questions tab opened unscoped (2026-12-09), two thread meters drew the first thread's figures.
 *
 * The check reads each module's top-level declarations: one whose source reads the params is a reader, and a provide
 * that names a reader, in the same module or through a relative import, must pass `local: true`. A provide by a
 * function of props or a keyed provide already builds per instance.
 */

/** A read of the params, once the host's own provides (`Layer.succeed(IslandParams, …)`, `IslandParams.of`) are set aside. */
const readsParams = (source: string) =>
  /\bIslandParams\b|\bislandParams\(/u.test(
    source
      .replaceAll(/\b(?:Layer\.succeed|provideService)\(\s*IslandParams\b/gu, '')
      .replaceAll(/\bIslandParams\.of\b/gu, '')
      .replaceAll(/import[^;]*from\s*'[^']*'/gu, ''),
  )

interface Module {
  /** Top-level names whose declaration reads the params. */
  readonly readers: ReadonlySet<string>
  /** Local name → [relative specifier, imported name]. */
  readonly imports: ReadonlyMap<string, readonly [string, string]>
  /** Top-level variable name → its initializer, to follow `Component.provide(commandLayers)`. */
  readonly variables: ReadonlyMap<string, Node>
  readonly provides: ReadonlyArray<{ readonly at: number; readonly layers: Node }>
}

/** The names a node's source mentions: enough to follow a provide to its layers, its variables and its imports. */
const identifiersIn = (text: string, node: Node): ReadonlyArray<string> => text.slice(node.start, node.end).match(/[A-Za-z_$][\w$]*/gu) ?? []

const isLocalOption = (node: Node | undefined) =>
  node?.type === 'ObjectExpression' &&
  node.properties.some(
    property =>
      property.type === 'Property' &&
      property.key.type === 'Identifier' &&
      property.key.name === 'local' &&
      property.value.type === 'Literal' &&
      property.value.value === true,
  )

const perInstance = (layers: Node) =>
  layers.type === 'ArrowFunctionExpression' ||
  layers.type === 'FunctionExpression' ||
  (layers.type === 'ObjectExpression' &&
    layers.properties.some(property => property.type === 'Property' && property.key.type === 'Identifier' && property.key.name === 'key'))

const parseModule = (file: string, text: string): Module => {
  const program = parseSync(file, text).program
  const readers = new Set<string>()
  const imports = new Map<string, readonly [string, string]>()
  const variables = new Map<string, Node>()
  for (const statement of program.body) {
    const declaration = statement.type === 'ExportNamedDeclaration' || statement.type === 'ExportDefaultDeclaration' ? statement.declaration : statement
    if (declaration === null || declaration === undefined) continue
    if (declaration.type === 'ImportDeclaration' && declaration.source.value.startsWith('.'))
      for (const specifier of declaration.specifiers)
        if (specifier.type === 'ImportSpecifier')
          imports.set(specifier.local.name, [
            declaration.source.value,
            specifier.imported.type === 'Identifier' ? specifier.imported.name : specifier.imported.value,
          ])
    const reads = readsParams(text.slice(declaration.start, declaration.end))
    if (declaration.type === 'ClassDeclaration' && declaration.id !== null && reads) readers.add(declaration.id.name)
    if (declaration.type === 'FunctionDeclaration' && declaration.id !== null && reads) readers.add(declaration.id.name)
    if (declaration.type === 'VariableDeclaration')
      for (const declarator of declaration.declarations) {
        if (declarator.id.type !== 'Identifier' || declarator.init === null) continue
        variables.set(declarator.id.name, declarator.init)
        if (readsParams(text.slice(declarator.init.start, declarator.init.end))) readers.add(declarator.id.name)
      }
  }
  // The service tag is what a host provides, not a layer that reads it.
  readers.delete('IslandParams')
  const provides: Array<{ at: number; layers: Node }> = []
  new Visitor({
    CallExpression: node => {
      const callee = node.callee
      if (callee.type !== 'MemberExpression' || callee.property.type !== 'Identifier' || callee.property.name !== 'provide') return
      const object = callee.object
      const named =
        object.type === 'Identifier' ? object.name : object.type === 'MemberExpression' && object.property.type === 'Identifier' ? object.property.name : ''
      if (named !== 'Component') return
      const [first, second, third] = node.arguments
      if (first === undefined || first.type === 'SpreadElement') return
      // Curried `provide(layers, options?)`, or `provide(component, layers, options?)`.
      const curried = second === undefined || second.type === 'ObjectExpression'
      const layers = curried ? first : second
      if (layers === undefined || layers.type === 'SpreadElement') return
      if (isLocalOption(curried ? second : third) || perInstance(layers)) return
      provides.push({ at: node.start, layers })
    },
  }).visit(program)
  return { readers, imports, variables, provides }
}

/** `Component.provide` calls that share a params-reading layer between instances, as `file:line` per module. */
const sharedReaders = (files: ReadonlyMap<string, string>): ReadonlyArray<string> => {
  const parsed = new Map<string, Module>()
  const moduleOf = (file: string): Module | undefined => {
    const known = parsed.get(file)
    if (known !== undefined) return known
    const text = files.get(file)
    if (text === undefined) return undefined
    const module = parseModule(file, text)
    parsed.set(file, module)
    return module
  }
  const resolve = (from: string, specifier: string) => new URL(specifier, `file:///${from}`).pathname.slice(1)
  const offenders: Array<string> = []
  for (const [file, text] of files) {
    if (!text.includes('provide(')) continue
    const module = moduleOf(file)
    if (module === undefined) continue
    for (const provide of module.provides) {
      const seen = new Set<string>()
      const pending = [...identifiersIn(text, provide.layers)]
      let reads = false
      while (pending.length > 0 && !reads) {
        const name = pending.pop() ?? ''
        if (seen.has(name)) continue
        seen.add(name)
        if (module.readers.has(name)) reads = true
        const imported = module.imports.get(name)
        if (imported !== undefined && moduleOf(resolve(file, imported[0]))?.readers.has(imported[1]) === true) reads = true
        const init = module.variables.get(name)
        if (init !== undefined) pending.push(...identifiersIn(text, init))
      }
      if (reads) offenders.push(`${file}:${String(text.slice(0, provide.at).split('\n').length)}`)
    }
  }
  return offenders
}

const command = (name: string, reads: string) =>
  `export class ${name} extends Command.Service<${name}>()('x/${name}', { args: {}, success: M }) {
  static readonly layer = this.toLayer(Effect.gen(function* () { ${reads}; return () => Effect.void }))
}\n`

describe('panel params are read per instance', () => {
  it('flags a shared provide of a params reader, in the module or through a relative import, and nothing else', () => {
    const reader = command('ReadOpening', `const thread = (yield* IslandParams).thread`)
    const plain = command('LoadBoard', `const client = yield* KernelClient`)
    const files = new Map([
      ['p/ui/shared.ts', `${reader}${plain}export const A = X.pipe(Component.provide([ReadOpening.layer, LoadBoard.layer]))`],
      ['p/ui/local.ts', `${reader}export const A = X.pipe(Component.provide([ReadOpening.layer], { local: true }))`],
      ['p/ui/plain.ts', `${plain}export const A = X.pipe(Component.provide([LoadBoard.layer]))`],
      ['p/ui/helper.ts', `${command('ReadTwo', `const p = yield* islandParams(ThreadParams)`)}`],
      ['p/ui/imported.ts', `import { ReadTwo } from './helper.ts'\nexport const A = X.pipe(Component.provide(ReadTwo.layer))`],
      ['p/ui/spread.ts', `${reader}const layers = [ReadOpening.layer]\nexport const A = X.pipe(Component.provide([...layers]))`],
      ['p/ui/host.ts', `export const A = X.pipe(Component.provide([Layer.succeed(IslandParams, IslandParams.of(params))]))`],
      ['p/ui/props.ts', `${reader}export const A = X.pipe(Component.provide(() => ReadOpening.layer))`],
      ['p/ui/direct.ts', `${reader}export const A = Component.provide(X, ReadOpening.layer)`],
      [
        'p/ui/api.js',
        `const load = Layer.effect(Load, Effect.map(IslandParams, params => params))\nexport default api => ({ component: X.pipe(api.ui.Component.provide([load])) })`,
      ],
    ])
    assert.deepStrictEqual(sharedReaders(files), ['p/ui/shared.ts:7', 'p/ui/imported.ts:2', 'p/ui/spread.ts:5', 'p/ui/direct.ts:4', 'p/ui/api.js:2'])
  })

  it.effect('every provide of a params-reading layer in the repository builds per instance', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const repository = path.resolve(import.meta.dirname, '../../..')
      const plugins = yield* fs.readDirectory(path.join(repository, 'plugins'))
      const packages = yield* fs.readDirectory(path.join(repository, 'packages'))
      const roots = yield* Effect.filter(
        ['apps/web/src', ...plugins.flatMap(name => [`plugins/${name}/src`, `plugins/${name}/ui`]), ...packages.map(name => `packages/${name}/src`)],
        root => fs.exists(path.join(repository, root)),
      )
      const files = new Map<string, string>()
      for (const root of roots) {
        const entries = yield* fs.readDirectory(path.join(repository, root), { recursive: true })
        for (const relative of entries) {
          const file = `${root}/${relative}`
          if (!/\.(?:ts|js)$/u.test(file) || file.endsWith('.d.ts') || file.endsWith('.gen.ts') || file.includes('/node_modules/')) continue
          files.set(file, yield* fs.readFileString(path.join(repository, file)))
        }
      }
      assert.deepStrictEqual(sharedReaders(files), [], 'pass { local: true } to these Component.provide calls: their layers read the panel params')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
