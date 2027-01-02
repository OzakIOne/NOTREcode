import { assert, it } from '@effect/vitest'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runsPlugin } from '@notrecode/runs'
import { activity, runKind, StepRecords } from '@notrecode/runs/authoring'
import { runsStart } from '@notrecode/runs/contracts'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, FileSystem, Layer, Path, Schema } from 'effect'
import { countEndedSessionSpools, sweepEndedSessionSpools } from '../src/ended-session-sweep.ts'
import { warmStep } from '../src/external-receipt.ts'
import { KeeperClient } from '../src/keeper/client.ts'

const keeperId = 'session-123'
const threadId = 'thread'
const proof = { pid: 4242, threadId, keeperId }
const opened = { _tag: 'Opened', token: 'test' }
const said = (seq: number, text: string) => ({ _tag: 'Line', seq, text })
const ack = (seq: number) => ({ _tag: 'Ack', seq })
const exit = { _tag: 'Exit', exitCode: 0, signal: null, stderr: [], settled: proof }

/** One turn as the sweep sees it: it names its warm session in its run record, then ends completed. */
const turns = definePlugin({
  id: 'fixture-turns',
  version: '1.0.0',
  setup: Effect.succeed(
    runKind({
      kind: 'fixture.turn',
      description: 'Names its warm session, then completes.',
      input: Schema.Struct({ keeperId: Schema.String }),
      output: Schema.Struct({}),
      run: input =>
        Effect.as(
          activity(warmStep, Effect.as(StepRecords.record(warmStep, { keeperId: input.keeperId, after: 0, uuids: [] }), {}), {
            output: Schema.Struct({}),
          }),
          {},
        ),
    }),
  ),
})

/** The keepers' folder under a scratch home, and a kernel whose runs know one completed turn in that session. */
const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const home = yield* fs.makeTempDirectoryScoped()
  const directory = path.dirname(KeeperClient.recordOf({ home, path, runId: 'any' }))
  yield* fs.makeDirectory(directory, { recursive: true })
  const kernel = yield* Effect.flatMap(Layer.build(SqlitePlatform.node({ filename: path.join(home, 'runs.sqlite') })), services =>
    makeKernel([runsPlugin(), turns]).pipe(Effect.provideContext(services)),
  )
  yield* kernel.invoke(runsStart, { kind: 'fixture.turn', input: { keeperId }, threadId })
  const file = path.join(directory, keeperId + '.spool.jsonl')
  const write = (entries: ReadonlyArray<unknown>) => fs.writeFileString(file, entries.map(entry => JSON.stringify(entry) + '\n').join(''))
  /** The sweep as a server runs it at boot, over this scratch home. */
  const sweep = (remove: boolean) =>
    sweepEndedSessionSpools({
      home,
      fs,
      path,
      kind: 'fixture.turn',
      gone: () => Effect.succeed(true),
      remove,
    }).pipe(Effect.provideService(Kernel, kernel))

  return { fs, file, sweep, write }
})

it.live('keeps the file of a dead session whose answer was never posted, even when the sweep may remove', () =>
  Effect.gen(function* () {
    const { fs, file, sweep, write } = yield* scratch
    const answer = JSON.stringify({ type: 'result', result: 'an answer no turn posted', uuid: '0c1b5f0e-6a3f-4c58-9d5b-3f6f4c1f2a10' })
    // The CLI ended after printing one more answer than any server stored, then the session's keeper died.
    yield* write([opened, said(1, 'answer'), ack(1), said(2, answer), exit])
    const size = Number((yield* fs.stat(file)).size)

    const preview = yield* sweep(true)

    assert.deepStrictEqual(preview, { files: 1, bytes: size, removable: 0, removableBytes: 0, kept: 1, unposted: 1, removed: 0 })
    assert.isTrue(yield* fs.exists(file), 'the unposted answer stays on disk')
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)

/** The file system a start sees when it must not read a spool: opening one fails the case, loudly. */
const noReads = (real: FileSystem.FileSystem): FileSystem.FileSystem => ({
  ...real,
  open: (...args: Parameters<FileSystem.FileSystem['open']>) => Effect.die(`the start opened ${args[0]}`),
})

it.live('counts what the output files take from the folder and sizes alone, opening none of them', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const home = yield* fs.makeTempDirectoryScoped()
    const file = path.join(path.dirname(KeeperClient.recordOf({ home, path, runId: 'any' })), keeperId + '.spool.jsonl')
    yield* fs.makeDirectory(path.dirname(file), { recursive: true })
    // A spool of a real size: a start that read it would be the disk work this pass exists to keep off the boot path.
    yield* fs.writeFileString(file, 'x'.repeat(256 * 1024))
    yield* fs.writeFileString(path.join(path.dirname(file), 'other.json'), '{}')

    const counted = yield* countEndedSessionSpools({ home, fs: noReads(fs), path })

    assert.deepStrictEqual(counted, { files: 1, bytes: 256 * 1024 })
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)

it.live('lists the file of a dead session that is over for good and removes it only when told to', () =>
  Effect.gen(function* () {
    const { fs, file, sweep, write } = yield* scratch
    yield* write([opened, said(1, 'answer'), ack(1), exit])
    const size = Number((yield* fs.stat(file)).size)

    const off = yield* sweep(false)

    assert.deepStrictEqual(off, { files: 1, bytes: size, removable: 1, removableBytes: size, kept: 0, unposted: 0, removed: 0 })
    assert.isTrue(yield* fs.exists(file), 'the sweep removes nothing while the setting is off')

    const on = yield* sweep(true)

    assert.deepStrictEqual(on, { files: 1, bytes: size, removable: 1, removableBytes: size, kept: 0, unposted: 0, removed: 1 })
    assert.isFalse(yield* fs.exists(file))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)
