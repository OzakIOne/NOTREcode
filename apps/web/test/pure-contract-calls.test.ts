import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { parseSync } from 'oxc-parser'
import { pureContractCalls } from '../src/pure-contract-calls.ts'

/**
 * The `--hot` watch build runs `pureContractCalls` on every `.ts` module of every save. oxc-parser keeps every compiled
 * `Visitor` in a module-level cache, with its handlers and whatever they close over, so one visitor per file held every
 * parsed file's syntax tree: 313 MB after the first build and 313 MB more per save. One shared visitor, whose handlers
 * read a record cleared after each file, holds only the file being marked; these tests keep it that way.
 */
const handlerOf = (plugin: ReturnType<typeof pureContractCalls>) => {
  const transform = plugin.transform
  if (typeof transform !== 'object' || transform === null || !('handler' in transform)) throw new Error('no transform handler')
  const { handler } = transform
  return (code: string, id: string) => {
    // The handler never reads Vite's transform context, so an empty stand-in is enough.
    const result = handler.call({} as never, code, id, { moduleType: 'ts', rawId: id, attributes: {}, phase: 'evaluation' })
    if (result === undefined || result === null || typeof result !== 'object' || !('code' in result) || typeof result.code !== 'string') return undefined
    return result.code
  }
}

describe('pureContractCalls', () => {
  it.live('marks a generated module many times in a child with a small heap without running out of memory', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = yield* fs.makeTempDirectoryScoped()
      const probe = path.join(directory, 'probe.mjs')
      yield* fs.writeFileString(
        probe,
        [
          'const { pureContractCalls } = await import(process.argv[2])',
          'const handler = pureContractCalls().transform.handler',
          'const lines = ["import { Schema } from \'effect\'", "export const values = ["]',
          'for (let i = 0; i < 1000; i++) lines.push(`  Schema.Struct({ a${i}: Schema.String, b${i}: Schema.Number, c${i}: Schema.Boolean }),`)',
          'lines.push("]")',
          'const code = `${lines.join("\\n")}\\n`',
          'for (let i = 0; i < 50; i++) {',
          '  const marked = handler(code, "/tmp/generated.ts")',
          '  if (marked === undefined || !marked.code.includes("/* @__PURE__ */ Schema.Struct(")) throw new Error("not marked")',
          '}',
          'console.log("done")',
          '',
        ].join('\n'),
      )
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const child = yield* spawner.spawn(
        ChildProcess.make(process.execPath, ['--max-old-space-size=32', probe, path.join(import.meta.dirname, '..', 'src', 'pure-contract-calls.ts')]),
      )
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          Stream.mkString(Stream.decodeText(child.stdout)),
          Stream.mkString(Stream.decodeText(child.stderr)),
          child.exitCode.pipe(Effect.orElseSucceed(() => -1)),
        ],
        { concurrency: 'unbounded' },
      )
      assert.strictEqual(exitCode, 0, `the child ran out of memory: ${stderr.slice(-500)}`)
      assert.include(stdout, 'done')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('a file’s imports do not leak to the next, and a syntax error leaves the next unchanged', () =>
    Effect.sync(() => {
      const mark = handlerOf(pureContractCalls())
      const imported = mark("import { Schema } from 'effect'\nexport const used = Schema.Struct({ name: Schema.String })\n", 'first.ts')
      assert.include(imported ?? '', '/* @__PURE__ */ Schema.Struct(')
      assert.isUndefined(mark('const = ;\n', 'broken.ts'), 'a syntax error marks nothing')
      const local = mark("const Schema = { Struct: (value: unknown) => value }\nexport const local = Schema.Struct({ name: 'x' })\n", 'second.ts')
      assert.isUndefined(local, 'the first file’s imported Schema does not mark the second file’s local Schema')
      const after = mark("import { Schema } from 'effect'\nexport const next = Schema.Struct({ name: Schema.String })\n", 'third.ts')
      assert.include(after ?? '', '/* @__PURE__ */ Schema.Struct(', 'the shared visitor still marks after the syntax error')
    }),
  )

  it.effect('an operation and its fields lose their help texts, and every other description and annotation stays', () =>
    Effect.sync(() => {
      const mark = handlerOf(pureContractCalls())
      const code = mark(
        [
          "import { defineOperation } from '@notrecode/kernel/operation'",
          "import { Schema } from 'effect'",
          'export const read = defineOperation({',
          "  id: 'notes.read',",
          "  description: ['The operation’s text.', String(Schema.String)].join(),",
          "  input: Schema.Struct({ description: Schema.String.annotate({ description: 'The field’s text.' }) }),",
          '  output: Schema.Struct({',
          "    id: Id.check(Schema.isMaxLength(5)).annotateKey({ title: 'The id.', description: `The text of ${Id}.` }),",
          "    kept: Schema.String.annotate({ identifier: 'Kept', description: 'The second text.', default: '' }),",
          '  }),',
          '})',
          "export const last = defineOperation({ id: 'notes.last', description: 'The last text.' })",
          "export const action = { name: 'x', description: 'The action’s text.' }",
          '',
        ].join('\n'),
        'contracts.ts',
      )
      assert.notInclude(code ?? '', 'The operation’s text.')
      assert.notInclude(code ?? '', 'The last text.')
      assert.include(
        code ?? '',
        [
          "id: 'notes.read',",
          '  input: /* @__PURE__ */ Schema.Struct({ description: Schema.String }),',
          '  output: /* @__PURE__ */ Schema.Struct({',
          '    id: Id.check(/* @__PURE__ */ Schema.isMaxLength(5)),',
          "    kept: /* @__PURE__ */ Schema.String.annotate({ identifier: 'Kept', default: '' }),",
          '  }),',
        ].join('\n'),
      )
      // The last help text goes up to the brace now, so its comma goes with it: one space, not the stray comma of before.
      assert.include(code ?? '', "/* @__PURE__ */ defineOperation({ id: 'notes.last', })")
      assert.include(code ?? '', 'The action’s text.')
      const own = "import { Schema } from 'effect'\nexport const id = Schema.String.annotate({ description: 'A command’s field.' })\n"
      assert.include(mark(own, '/checkout/apps/web/src/web/shell-actions.ts') ?? '', 'A command’s field.', 'no server holds the text of a page command')
    }),
  )

  // A page build stopped on `{ [settingKindKey]: 'title-model', , }`: the last property's help text was cut up to its
  // own end, which leaves the comma that followed it behind.
  it.effect('a help text that is the last property goes with its trailing comma, so the file still parses', () =>
    Effect.sync(() => {
      const mark = handlerOf(pureContractCalls())
      const code = mark(
        [
          "import { Schema } from 'effect'",
          "export const settingKindKey = Symbol.for('notrecode.setting')",
          'export const model = Schema.String.annotate({',
          "  [settingKindKey]: 'title-model',",
          '  description:',
          "    'The text that goes.',",
          '})',
          'export const both = Schema.String.annotate({',
          "  [settingKindKey]: 'kept-kind',",
          "  description: 'One text that goes.',",
          "  title: 'Another text that goes.',",
          '})',
          'export const noComma = Schema.String.annotate({',
          "  [settingKindKey]: 'no-comma',",
          "  description: 'The only text'",
          '})',
          'export const commentAfter = Schema.String.annotate({',
          "  [settingKindKey]: 'commented',",
          "  description: 'Cut with its comma,'",
          '  // a comment between the last property and the brace',
          '})',
          '',
        ].join('\n'),
        'contracts.ts',
      )
      const marked = code ?? ''
      assert.deepStrictEqual(
        parseSync('contracts.ts', marked).errors.map(error => error.message),
        [],
        `the marked file parses: ${marked}`,
      )
      assert.notInclude(marked, 'The text that goes.')
      assert.notInclude(marked, 'One text that goes.')
      assert.notInclude(marked, 'Another text that goes.')
      assert.notInclude(marked, 'The only text')
      assert.notInclude(marked, 'Cut with its comma')
      assert.include(marked, '})', 'each call keeps its closing brace')
      for (const kept of ["'title-model'", "'kept-kind'", "'no-comma'", "'commented'"]) assert.include(marked, kept, `the other key stays: ${kept}`)
      assert.notInclude(marked, ', ,')
    }),
  )
})
