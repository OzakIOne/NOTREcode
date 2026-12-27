import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Disconnected, ProtocolError, Unauthenticated } from '@notrecode/transport'
import { Effect, FileSystem, Schema } from 'effect'
import { build } from 'vite'
import { layoutActions } from '@notrecode/docklayout/actions'
import { webViteConfig } from '../src/vite-config.ts'
import { pageActions } from '../src/web/shell-actions.ts'
import { buildTimeout, productionBuild } from './production-build.ts'

const root = new URL('..', import.meta.url).pathname

/** One error and one operation a page uses, next to one of each that nothing imports. */
const contract = `
import { Effect, FileSystem, Schema } from 'effect'
import { defineOperation } from '@notrecode/kernel/operation'

export class Shown extends Schema.TaggedError()('Shown', {
  message: Schema.String,
  hint: Schema.String.pipe(Schema.withConstructorDefault(Effect.succeed('hint of the used error'))),
}) {}
export class Unused extends Schema.TaggedError()('Unused', {
  message: Schema.String,
  hint: Schema.String.pipe(Schema.withConstructorDefault(Effect.succeed('hint of the unused error'))),
}) {}

const Name = Schema.Trimmed.check(Schema.isMaxLength(5, { message: 'message of the used limit' }))
const UnusedName = Schema.Trimmed.check(Schema.isMaxLength(5, { message: 'message of the unused limit' }))

export const rename = defineOperation({
  id: 'shown-texts.rename',
  kind: 'mutation',
  description: 'description of the used operation',
  input: Schema.Struct({ name: Name.annotateKey({ description: 'description of the used field' }) }),
  output: Schema.Void,
  error: Shown,
})
export const unused = defineOperation({
  id: 'shown-texts.unused',
  kind: 'mutation',
  description: 'description of the unused operation',
  input: Schema.Struct({ name: UnusedName }),
  output: Schema.Void,
  error: Unused,
})
`

/** What the page's own commands ask for: page tools and the command menu read these schemas in the browser. */
const commands = `
import { Schema } from 'effect'
import { layoutActions } from '@notrecode/docklayout/actions'
import { pageActions } from './src/web/shell-actions.ts'

export const inputs = Object.fromEntries([...layoutActions, ...pageActions()].map(action => [action.name, Schema.toJsonSchemaDocument(action.input)]))
`

const page = `
import { Exit, Schema } from 'effect'
import { rename, Shown } from './shown-texts-contract.ts'

export const hint = new Shown({ message: 'no' }).hint
export const description = rename.description
export const refusal = String(Schema.decodeUnknownExit(rename.input)({ name: 'too long' }))
export const accepted = Exit.isSuccess(Schema.decodeUnknownExit(rename.input)({ name: 'short' }))
`

const sources = new Map([
  [`${root}shown-texts-page.js`, page],
  [`${root}shown-texts-contract.ts`, contract],
  [`${root}shown-texts-commands.js`, commands],
])

/** One of the entries above, bundled with the plugin the real page's config marks its contracts with, and what it exports. */
const bundled = Effect.fn('page bundled')(function* (entry: string) {
  const code = yield* Effect.promise(() => bundle(entry))
  const ran = yield* Effect.promise(() => import(`data:text/javascript,${encodeURIComponent(code)}`))

  return { code, ran }
})

const bundle = async (entry: string) => {
  const marks = (webViteConfig({ root }).plugins ?? []).filter(
    plugin => plugin !== null && typeof plugin === 'object' && 'name' in plugin && plugin.name === 'notrecode:pure-contract-calls',
  )
  const built = await build({
    root,
    configFile: false,
    logLevel: 'error',
    plugins: [
      ...marks,
      {
        name: 'shown-texts',
        enforce: 'pre',
        resolveId: id => [...sources.keys()].find(path => path.endsWith(id.replace(/^\./u, ''))),
        load: id => sources.get(id),
      },
    ],
    build: {
      write: false,
      minify: false,
      lib: { entry: `${root}${entry}`, formats: ['es'] },
      rolldownOptions: { output: { codeSplitting: false } },
    },
  })
  const output = [built].flat()[0]
  return output !== undefined && 'output' in output ? output.output[0].code : ''
}

describe('texts the page shows', () => {
  it.effect(
    'the page keeps the hint and the limit of what it uses, and drops the help text of operations and their fields and what nothing imports',
    () =>
      Effect.gen(function* () {
        const { code, ran } = yield* bundled('shown-texts-page.js')
        assert.strictEqual(ran.hint, 'hint of the used error')
        assert.isUndefined(ran.description, 'the server keeps an operation’s help text')
        assert.include(ran.refusal, 'message of the used limit')
        assert.isTrue(ran.accepted)
        for (const text of [
          'hint of the unused error',
          'message of the unused limit',
          'description of the used operation',
          'description of the used field',
          'description of the unused operation',
        ]) {
          assert.notInclude(code, text, 'a call missing from pure-contract-calls.ts keeps it')
        }
      }),
    buildTimeout,
  )

  it.effect(
    'the page’s own commands keep the help text of every field they ask for',
    () =>
      Effect.gen(function* () {
        const { ran } = yield* bundled('shown-texts-commands.js')
        const written = Object.fromEntries([...layoutActions, ...pageActions()].map(action => [action.name, Schema.toJsonSchemaDocument(action.input)]))
        assert.isAbove(JSON.stringify(written).split('"description":').length, 30, 'the commands describe their fields')
        assert.deepStrictEqual(ran.inputs, written, 'a page tool reads its input from the page: name the module in `pageTexts` (pure-contract-calls.ts)')
      }),
    buildTimeout,
  )

  // Every other form, palette argument, page tool and command help reads the server's answer (`operations.contracts`,
  // `tools.list`, `config.schema`), which keeps the texts.
  it.effect(
    'nothing else in the built page describes a schema it holds itself',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const files = yield* productionBuild
        const ids = new Set(files.flatMap(file => (file.kind === 'chunk' ? file.modules.map(({ id }) => id.split('?')[0] ?? id) : [])))
        const own = [...ids].filter(id => id.endsWith('.ts') && !id.includes('/node_modules/') && !id.startsWith('\0'))
        const describing = yield* Effect.filter(own, id =>
          Effect.map(fs.readFileString(id), text => /(?<!`)\b(?:toJsonSchemaDocument|toStandardJSONSchemaV1|toRepresentation)\(/u.test(text)),
        )
        assert.deepStrictEqual(describing.map(id => id.replace(/^.*\/(?=(?:apps|packages|plugins)\/)/u, '')).toSorted(), [
          // Whether a command asks for anything: the names of its required fields, no text.
          'apps/web/src/web/views/quick-action-binding.ts',
          // The commands of a plugin that brings its own page code, written in that code.
          'packages/runtime-contracts/src/page-commands.ts',
          // The contract that is compared with the server's, which leaves the texts out.
          'packages/transport/src/contract-documents.ts',
          // The page's own commands, whose texts stay (the test above).
          'plugins/webmcp/src/bridge.ts',
        ])
      }).pipe(Effect.provide(NodeServices.layer)),
    buildTimeout,
  )

  it.effect(
    'the built page still carries what it says when the connection drops, is refused or does not match',
    () =>
      Effect.gen(function* () {
        const files = yield* productionBuild
        const code = files.flatMap(file => (file.kind === 'chunk' ? [file.text] : [])).join('\n')
        const shown = [new Disconnected({ message: '' }).hint, new Unauthenticated({ reason: '' }).hint, new ProtocolError({ message: '' }).hint]
        for (const hint of shown) {
          // The minifier picks its own quotes, so the longest stretch without one is looked for.
          const stretch = hint.split(/['"`]/u).toSorted((a, b) => b.length - a.length)[0] ?? hint
          assert.include(code, stretch, 'a text a person reads was dropped from the page')
        }
      }),
    buildTimeout,
  )
})
