import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { parseSync, Visitor } from 'oxc-parser'

/** YumCSS 0.1.0 folds private constants, but not imports or even constants exported from the calling module. */
const missedBindings = (file: string, text: string) => {
  const program = parseSync(file, text).program
  const exposed = new Set<string>()
  for (const statement of program.body) {
    if (statement.type === 'ImportDeclaration') for (const specifier of statement.specifiers) exposed.add(specifier.local.name)
    if (statement.type !== 'ExportNamedDeclaration' || statement.source) continue
    for (const specifier of statement.specifiers) if (specifier.local.type === 'Identifier') exposed.add(specifier.local.name)
    if (statement.declaration?.type === 'VariableDeclaration')
      for (const variable of statement.declaration.declarations) if (variable.id.type === 'Identifier') exposed.add(variable.id.name)
  }
  const found: Array<string> = []
  new Visitor({
    CallExpression: node => {
      const callee = node.callee
      if (
        (callee.type === 'Identifier' && callee.name === 'css') ||
        (callee.type === 'MemberExpression' &&
          callee.object.type === 'Identifier' &&
          callee.object.name === 'css' &&
          !callee.computed &&
          callee.property.type === 'Identifier' &&
          callee.property.name === 'class')
      ) {
        for (const arg of node.arguments)
          if (arg.type === 'Identifier' && exposed.has(arg.name)) found.push(`${file}:${text.slice(0, arg.start).split('\n').length} ${arg.name}`)
      }
    },
  }).visit(program)
  return found
}

describe('YumCSS style bindings', () => {
  it('catches aliases, exported declarations and later exports, not private constants', () => {
    const source = `import { style as row } from './styles.ts'
export const seat = {}
const local = {}, other = {}
css(row); css.class(local, seat); css.class(other); css.class({})
export { other }`
    assert.deepStrictEqual(missedBindings('view.ts', source), ['view.ts:4 row', 'view.ts:4 seat', 'view.ts:4 other'])
  })

  it.effect('keeps style objects private to the view so the extractor emits their rules', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const repository = path.resolve(import.meta.dirname, '../../..')
      const plugins = yield* fs.readDirectory(path.join(repository, 'plugins'))
      const islands = yield* Effect.filter(
        plugins.map(name => `plugins/${name}/src/ui`),
        root => fs.exists(path.join(repository, root)),
      )
      const offenders: Array<string> = []
      for (const root of ['apps/web/src', 'packages/design/src', 'packages/docklayout/src', 'packages/web-plugin/src', ...islands]) {
        const files = yield* fs.readDirectory(path.join(repository, root), { recursive: true })
        for (const relative of files) {
          if (!/\.[cm]?[jt]sx?$/u.test(relative)) continue
          const file = path.join(root, relative)
          const text = yield* fs.readFileString(path.join(repository, file))
          if (text.includes('css')) offenders.push(...missedBindings(file, text))
        }
      }
      assert.deepStrictEqual(offenders, [], 'Inline the style or keep it in a non-exported constant beside css.class or css.')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
