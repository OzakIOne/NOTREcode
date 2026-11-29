import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, type Scope } from 'effect'
import { type CliResult, recordOutput, runCliIn, scratch } from './harness.ts'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)), timeout)

/** One recorded command: the `$ …` line, its output, and the rendered `error:`/`hint:` lines when it failed. */
const line = (command: string, result: CliResult) =>
  [
    `$ ${command}`,
    ...(result.output.trimEnd() === '' ? [] : [result.output.trimEnd()]),
    ...(result.success || result.failure === undefined ? [] : [`error: ${result.failure.message}`, `hint: ${result.failure.hint}`]),
  ].join('\n')

/**
 * The two ways a `.maoreplay` a person was handed does not open: bytes that are not an archive at line 1, and an archive
 * written by another major version. Both have to name the file and the reason with a next step, never a decoder dump.
 */
const notRecordings = {
  garbage: 'not a .maoreplay\n',
  newer: `${JSON.stringify({ kind: 'manifest', formatVersion: '9.0' })}\n`,
} as const

describe('mao replay: the CLI player', () => {
  live(
    'a bare group prints its two verbs, and a file that is not a recording says which line or version refused it',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const at = (args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })
        const recorded: Array<string> = []
        const mao = (args: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            const result = yield* at(args)
            recorded.push(line(`mao ${args.map(arg => arg.replace(dirs.root, '<scratch>')).join(' ')}`, result))
            return result
          })

        // A bare group is its help, with both verbs a person can run from here.
        const group = yield* mao(['replay'])
        assert.isTrue(group.success)
        assert.include(group.output, 'USAGE')
        assert.match(group.output, /record {4}Run the full-screen TUI with the session recorded/u)
        assert.match(group.output, /play {6}Open a \.maoreplay in the TUI player/u)

        // A path that is not there names the file, exits 4 (a missing target) and says how to get one.
        const missing = yield* mao(['replay', 'play', dirs.file('documents.maoreplay')])
        assert.isFalse(missing.success)
        assert.strictEqual(missing.exitCode, 4)
        assert.match(missing.failure?.message ?? '', /documents\.maoreplay does not exist$/u)
        assert.match(missing.failure?.hint ?? '', /`mao replay record`/u)

        // Bytes that are not NDJSON stop at the line, not at a stack.
        const garbage = dirs.file('garbage.maoreplay')
        yield* dirs.writeFile(garbage, notRecordings.garbage)
        const malformed = yield* mao(['replay', 'play', garbage])
        assert.isFalse(malformed.success)
        assert.strictEqual(malformed.exitCode, 1)
        assert.match(malformed.failure?.message ?? '', /^That file is not a recording: line 0 — the line is not JSON/u)
        assert.match(malformed.failure?.hint ?? '', /^Line 1 of the recording is not a \.maoreplay v1 line/u)

        // A recording from another major version is refused by version, with the re-record path.
        const newer = dirs.file('newer.maoreplay')
        yield* dirs.writeFile(newer, notRecordings.newer)
        const unsupported = yield* mao(['replay', 'play', newer])
        assert.isFalse(unsupported.success)
        assert.strictEqual(unsupported.exitCode, 1)
        assert.match(unsupported.failure?.message ?? '', /^That recording uses formatVersion "9\.0", which this version of the player does not read\./u)
        assert.match(unsupported.failure?.hint ?? '', /written by another major version/u)

        // Golden rule 9: the CLI surface keeps a transcript a person can read, regenerated with MAOCODE_SCREENSHOTS=1.
        yield* recordOutput({
          name: 'replay-cli',
          command: 'mao replay (bare) / replay play <a file that is not a recording> (one session)',
          text: recorded.join('\n\n'),
          replace: [[dirs.root, '<scratch>']],
        })
      }),
    // Four one-shot CLI boots: ~2 s alone, more when the shared machine is loaded.
    60_000,
  )
})
