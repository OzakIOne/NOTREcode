import * as NodeServices from '@effect/platform-node/NodeServices'
import { it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { expect } from 'vitest'
import { Gates } from '../../gates/gates.ts'

const before = `import { Effect } from 'effect'

export const makeBrowserSupervisor = (options: { readonly limit?: number } = {}) =>
  Effect.gen(function* () {
    return options.limit ?? 1
  })

export const readRows = <A>(rows: ReadonlyArray<A>): Effect.Effect<ReadonlyArray<A>, never> =>
  Effect.gen(function* () {
    return rows
  })

export const loadAsync = async () => 1

export const startLoop = (): Effect.Effect<void> | undefined =>
  Effect.gen(function* () {
    yield* Effect.void
  })
`

const after = `import { Effect } from 'effect'

export const makeBrowserSupervisor = Effect.fn('browser supervisor make')(function* (options: { readonly limit?: number } = {}) {
    return options.limit ?? 1
  })

export const readRows = Effect.fn('rows read')(function* <A>(rows: ReadonlyArray<A>): Effect.fn.Return<ReadonlyArray<A>, never> {
    return rows
  })

export const loadAsync = async () => 1

export const startLoop = (): Effect.Effect<void> | undefined =>
  Effect.gen(function* () {
    yield* Effect.void
  })
`

it.live(
  'oxlint --fix rewrites a plain, typed or generic generator arrow into a named Effect.fn and leaves a union return alone',
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.resolve(import.meta.dirname, '..', '..', '..')
      const scratch = yield* fs.makeTempDirectoryScoped()
      const source = path.join(scratch, 'packages', 'demo', 'src', 'units.ts')
      yield* fs.makeDirectory(path.dirname(source), { recursive: true })
      yield* fs.writeFileString(source, before)
      const config = path.join(scratch, 'oxlint.json')
      yield* fs.writeFileString(
        config,
        JSON.stringify({
          plugins: ['typescript'],
          jsPlugins: [{ name: 'notrecode', specifier: path.join(root, 'tooling/antislop/notrecode/index.mjs') }],
          categories: { correctness: 'off' },
          rules: { 'notrecode/no-effect-gen-arrow': 'error' },
        }),
      )
      yield* Gates.runCommand({ command: path.join(root, 'node_modules/.bin/oxlint'), args: ['--config', config, '--fix', source], cwd: root, timeout: '30 seconds' })
      expect(yield* fs.readFileString(source)).toBe(after)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  30_000,
)
