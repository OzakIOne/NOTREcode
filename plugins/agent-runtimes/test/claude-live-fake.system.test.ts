import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * `fixtures/claude-live/fake-claude.mjs`, the fake `claude` later runtime tests put on PATH, replays a recorded session:
 * it answers the stdin lines the capture holds with the CLI's recorded lines, in order, with the caller's own message
 * uuids in place of the recorded ones, and refuses a line the capture never saw (a wrong priority here).
 */

const fakeClaude = new URL('./fixtures/claude-live/fake-claude.mjs', import.meta.url)
const capture = new URL('./fixtures/claude-live/priority-next-during-running-tool.ndjson', import.meta.url)

const CaptureRecord = Schema.Struct({ dir: Schema.String, data: Schema.Json })
const decodeRecord = Schema.decodeUnknownSync(Schema.fromJsonString(CaptureRecord))
const SentUser = Schema.Struct({ type: Schema.Literal('user'), uuid: Schema.String, priority: Schema.optionalKey(Schema.String) })
const decodeSentUser = Schema.decodeUnknownSync(SentUser)

/** Runs the fake on the capture with `lines` on its stdin; its stdout lines, stderr and exit code. */
const replay = (lines: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const path = yield* Path.Path
    const program = yield* path.fromFileUrl(fakeClaude)
    const recorded = yield* path.fromFileUrl(capture)
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(
          ChildProcess.make('node', [program, '-p', '--input-format', 'stream-json'], {
            env: { FAKE_CLAUDE_CAPTURE: recorded },
            extendEnv: true,
            stdin: 'pipe',
          }),
        )
        yield* Stream.run(Stream.make(new TextEncoder().encode(lines.map(line => `${line}\n`).join(''))), child.stdin)
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [Stream.runCollect(Stream.splitLines(Stream.decodeText(child.stdout))), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
          { concurrency: 'unbounded' },
        )
        return { stdout: [...stdout].filter(line => line !== ''), stderr, exitCode: Number(exitCode) }
      }),
    )
  })

const recordedLines = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const text = yield* fs.readFileString(yield* path.fromFileUrl(capture))
  return text
    .split('\n')
    .filter(line => line !== '')
    .map(line => decodeRecord(line))
})

describe('the fake claude', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect('replays the recorded lines in order, with the live uuids in place of the recorded ones', () =>
      Effect.gen(function* () {
        const records = yield* recordedLines
        const stdin = records.flatMap(record => (record.dir === 'stdin' ? [decodeSentUser(record.data)] : []))
        const live = stdin.map(() => crypto.randomUUID())
        const written = stdin.map((message, index) => JSON.stringify({ ...message, uuid: live[index] }))
        const result = yield* replay(written)
        assert.strictEqual(result.exitCode, 0, result.stderr)
        const expected = records.flatMap(record => {
          if (record.dir !== 'stdout') return []
          let line = JSON.stringify(record.data)
          stdin.forEach((message, index) => {
            line = line.split(message.uuid).join(live[index] ?? '')
          })
          return [line]
        })
        assert.deepStrictEqual(result.stdout, expected)
      }),
    )

    it.effect('refuses a stdin line the capture never saw: a steer sent with another priority', () =>
      Effect.gen(function* () {
        const records = yield* recordedLines
        const stdin = records.flatMap(record => (record.dir === 'stdin' ? [decodeSentUser(record.data)] : []))
        const written = stdin.map(message => JSON.stringify(message.priority === 'next' ? { ...message, priority: 'later' } : message))
        const result = yield* replay(written)
        assert.strictEqual(result.exitCode, 70)
        assert.include(result.stderr, 'expected priority next, got later')
      }),
    )
  })
})
