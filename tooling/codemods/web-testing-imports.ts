#!/usr/bin/env node
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Array, Console, Effect, FileSystem, Path, Schema, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

const usage = `node tooling/codemods/web-testing-imports.ts [--write]

Rewrites every import of the web test harness's old modules (apps/web/test/{dev-session,served-app,paired-page}.ts) to
the package that holds them, @notrecode/web-testing, merging it into the file's own import of that package when it has
one. Without --write it changes nothing and prints each file it would rewrite with its old and new import lines.`

class CodemodFailed extends Schema.TaggedError<CodemodFailed>()('CodemodFailed', { message: Schema.String, hint: Schema.String }) {}

/** The modules the harness left behind: each was a forward of the package's own names. */
const oldModules = ['dev-session', 'served-app', 'paired-page'].map(name => `apps/web/test/${name}.ts`)

const packageName = '@notrecode/web-testing'

const importLine = /^import (type )?\{([^}]*)\} from '([^']+)'\n/gmu

interface Rewrite {
  readonly file: string
  readonly before: ReadonlyArray<string>
  readonly after: string
  readonly text: string
}

/** One import statement's names, `type` marks kept per name so a merged statement keeps them. */
const namesOf = (typeOnly: boolean, list: string) =>
  list
    .split(',')
    .map(name => name.trim())
    .filter(name => name !== '')
    .map(name => (typeOnly && !name.startsWith('type ') ? `type ${name}` : name))

const bare = (name: string) => name.replace(/^type /u, '')

/** The file with every import of an old module, and its own import of the package, folded into one statement. */
const rewrite = (options: { readonly file: string; readonly text: string; readonly resolve: (specifier: string) => string }): Rewrite | undefined => {
  const taken: globalThis.Array<string> = []
  const before: globalThis.Array<string> = []
  let first = -1
  const text = options.text.replaceAll(importLine, (statement, typeOnly: string | undefined, list: string, specifier: string, offset: number) => {
    const old = specifier.startsWith('.') && oldModules.includes(options.resolve(specifier))
    if (!old && specifier !== packageName) return statement
    if (old) before.push(statement.trimEnd())
    taken.push(...namesOf(typeOnly !== undefined, list))
    if (first !== -1) return ''
    first = offset
    return '\u0000'
  })
  if (Array.isReadonlyArrayEmpty(before)) return undefined
  // A name imported both as a type and as a value keeps the value import, which covers the type.
  const values = new Set(taken.filter(name => !name.startsWith('type ')))
  const unique = [...new Set(taken.filter(name => !name.startsWith('type ') || !values.has(bare(name))))].toSorted((one, other) =>
    bare(one).localeCompare(bare(other), 'en', { sensitivity: 'base' }),
  )
  const allTypes = unique.every(name => name.startsWith('type '))
  const after = allTypes ? `import type { ${unique.map(bare).join(', ')} } from '${packageName}'` : `import { ${unique.join(', ')} } from '${packageName}'`

  return { file: options.file, before, after, text: text.replace('\u0000', `${after}\n`) }
}

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const args = yield* (yield* Stdio.Stdio).args
  if (args.includes('--help')) return yield* Console.log(usage)
  const write = args.includes('--write')
  const root = path.resolve(import.meta.dirname, '../..')
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  // The tracked files, as jj lists them: an ignored copy or a node_modules tree is never rewritten.
  const listed = yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(ChildProcess.make('jj', ['file', 'list', '--no-pager'], { cwd: root, stdin: 'ignore' }))
      const [code, output] = yield* Effect.all([handle.exitCode, handle.stdout.pipe(Stream.decodeText, Stream.mkString)], { concurrency: 'unbounded' })
      if (Number(code) !== 0) return yield* new CodemodFailed({ message: `jj file list exited ${code}`, hint: 'Run this from a notrecode jj workspace.' })

      return output
    }),
  )
  const files = listed
    .split('\n')
    .filter(file => file.endsWith('.ts') && !oldModules.includes(file))
    .toSorted()
  const rewrites = yield* Effect.forEach(
    files,
    file =>
      Effect.map(fs.readFileString(path.join(root, file)), text =>
        rewrite({ file, text, resolve: specifier => path.relative(root, path.resolve(root, path.dirname(file), specifier)) }),
      ),
    { concurrency: 32 },
  )
  const changed = rewrites.filter(each => each !== undefined)
  for (const each of changed) yield* Console.log(`${each.file}\n${each.before.map(line => `  - ${line}`).join('\n')}\n  + ${each.after}`)
  if (write) yield* Effect.forEach(changed, each => fs.writeFileString(path.join(root, each.file), each.text), { concurrency: 32, discard: true })

  return yield* Console.log(`${write ? 'rewrote' : 'would rewrite'} ${changed.length} file(s)${write ? '' : '; run again with --write to apply'}`)
})

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)))
