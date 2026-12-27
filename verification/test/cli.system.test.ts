import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, expect, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/** The two entry points as a shell runs them: exit codes and output are the contract an agent and a human read. */
const run = (script: string, args: ReadonlyArray<string>, options: { readonly cwd?: string; readonly env?: Record<string, string> } = {}) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const root = path.resolve(import.meta.dirname, '..', '..')
    const handle = yield* spawner.spawn(
      ChildProcess.make((yield* Host).execPath, [path.join(root, script), ...args], {
        cwd: options.cwd ?? root,
        env: options.env ?? {},
        extendEnv: true,
        stdin: 'ignore',
      }),
    )
    const [code, stdout, stderr] = yield* Effect.all(
      [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
      {
        concurrency: 'unbounded',
      },
    )

    return { code: Number(code), stdout, stderr }
  }).pipe(Effect.scoped)

const Listing = Schema.fromJsonString(Schema.Array(Schema.Struct({ id: Schema.String })))

describe('verification entry points', () => {
  it.effect(
    '`verify:periodic` with no filter prints the check list with spend classes and exits 2 without running one',
    () =>
      Effect.gen(function* () {
        const result = yield* run('verification/src/main.ts', [])
        expect(result.code).toBe(2)
        expect(result.stderr).toMatch(/models\/deepseek-flash\s+tokens/u)
        expect(result.stderr).toMatch(/compute\/hetzner-real\s+money/u)
        expect(result.stderr).toContain('--all')
        // Nothing ran: no check line and no report path.
        expect(result.stdout).toBe('')
      }).pipe(Effect.provide(NodeServices.layer)),
    // Justified: one Node process importing every check module on a loaded machine.
    30_000,
  )

  it.effect(
    '`map --check` passes on the committed map and fails, naming the row, once the registry gains an operation',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'verify-map-' })
        const used = path.join(scratch, 'registry.json')
        const passing = yield* run('verification/src/scratch/main.ts', ['map', '--check', '--registry-out', used])
        expect(passing.stderr).toBe('')
        expect(passing.code).toBe(0)
        expect(passing.stdout).toMatch(/cover all \d+ registered operations/u)

        // The real registry the check just read, plus one operation the map has never heard of.
        const operations = yield* Schema.decodeUnknownEffect(Listing)(yield* fs.readFileString(used))
        const grown = path.join(scratch, 'grown.json')
        yield* fs.writeFileString(grown, JSON.stringify([...operations, { id: 'threads.pin' }]))
        const failing = yield* run('verification/src/scratch/main.ts', ['map', '--check', '--registry', grown])
        expect(failing.code).toBe(1)
        expect(failing.stderr).toContain('the feature map drifted from the operation registry (1 finding(s))')
        expect(failing.stderr).toContain('`threads.pin` is registered but in no row, and `map --fix` does not write it')
        expect(failing.stderr).toContain('Add it to the `threads` row')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Justified: three CLI boots with every built-in on (plugins list, ops, tools.list) on a loaded machine.
    180_000,
  )
})
