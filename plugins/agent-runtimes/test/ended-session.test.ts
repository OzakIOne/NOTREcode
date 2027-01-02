import { leftoversPlugin } from '@notrecode/leftovers'
import { leftoversScan, leftoversReap } from '@notrecode/runtime-contracts/leftovers'
import { keeperLeftovers } from '../src/keeper-leftovers.ts'
import { assert, it } from '@effect/vitest'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runsPlugin } from '@notrecode/runs'
import { activity, awaitApproval, runKind, StepRecords } from '@notrecode/runs/authoring'
import { runsStart } from '@notrecode/runs/contracts'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, FileSystem, Layer, Path, Schema } from 'effect'
import { endedSession, inspectEnded, inspectTurn, overForGood, removeUnchanged, sweepAllowance } from '../src/ended-session.ts'
import { warmStep } from '../src/external-receipt.ts'

const opened = { _tag: 'Opened', token: 'test' }
const line = { _tag: 'Line', seq: 1, text: 'answer' }
const ack = { _tag: 'Ack', seq: 1 }
const proof = { pid: 123, threadId: 'thread', keeperId: 'session-123' }
const exit = { _tag: 'Exit', exitCode: 0, signal: null, stderr: [], settled: proof }
const read = (...entries: readonly unknown[]) => {
  const state = endedSession()
  return entries.every(entry => state.accept(JSON.stringify(entry))) ? state.proof() : undefined
}

it('requires a complete acknowledged stream and affirmative keeper evidence', () => {
  assert.deepStrictEqual(read(opened, line, ack, exit), proof)
  for (const entries of [
    [opened, line, exit],
    [opened, line, ack, { ...exit, settled: undefined }],
    [opened, line, ack, exit, ack],
    [opened, line, ack, { ...line, seq: 2 }, exit],
    [opened, { ...line, seq: 2 }, { ...ack, seq: 2 }, exit],
    [opened, line, { ...ack, seq: 2 }, exit],
    [opened, line, {}, ack, exit],
  ])
    assert.isUndefined(read(...entries))
})

type Row = { readonly [key: string]: typeof Schema.Json.Type }
const said = (seq: number, text: Row) => ({ _tag: 'Line', seq, text: JSON.stringify(text) })
const session = (...lines: ReadonlyArray<Row>) => read(opened, ...lines.map((text, i) => said(i + 1, text)), { _tag: 'Ack', seq: lines.length }, exit)
const uuid = '0c1b5f0e-6a3f-4c58-9d5b-3f6f4c1f2a10'
/** The name the same message goes out under when it is sent again. */
const again = '0c1b5f0e-6a3f-8c58-9d5b-3f6f4c1f2a10'
const command = (state: string, command_uuid = uuid) => ({ type: 'command_lifecycle', command_uuid, state })
const result = (user_message_uuids: readonly string[], rest: Row = {}) => ({ type: 'result', user_message_uuids, ...rest })
const givenBack = {
  type: 'control_response',
  response: { subtype: 'success', request_id: 'r', response: { cancelled: true, message_uuid: uuid } },
}
const task = (subtype: string) => ({ type: 'system', subtype, task_id: 'b1' })

it('keeps a record whose lines a message sent again or a background task may still need', () => {
  assert.deepStrictEqual(session(command('queued'), command('started'), result([uuid])), proof)
  assert.deepStrictEqual(session(command('queued'), givenBack, command('started', again), result([again])), proof, 'sent again and answered')
  assert.deepStrictEqual(session(task('task_started'), task('task_notification')), proof)
  assert.isUndefined(session(command('queued')), 'never answered')
  assert.isUndefined(session(command('queued'), command('completed')), 'no result names it')
  assert.isUndefined(session(command('queued'), givenBack), 'given back')
  assert.isUndefined(session(command('started'), result([uuid], { terminal_reason: 'aborted_tools' })), 'cut by a Stop')
  assert.isUndefined(session(task('task_started')), 'a task with no end')
})

it.live('gives a 40 MiB spool a turn alone and keeps only one row across chunks', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const home = yield* fs.makeTempDirectoryScoped()
    const file = path.join(home, 'session-123.spool.jsonl')
    const row = (value: { _tag: string; [key: string]: string | number | null | undefined | typeof proof | readonly string[] }) => JSON.stringify(value) + '\n'
    const text = 'x'.repeat(64 * 1024)
    yield* fs.writeFileString(file, row(opened))
    for (let seq = 1; seq <= 640; seq += 1) yield* fs.writeFileString(file, row({ ...line, seq, text }), { flag: 'a' })
    yield* fs.writeFileString(file, row({ ...ack, seq: 640 }), { flag: 'a' })
    const end = (yield* fs.stat(file)).size
    assert.isAbove(Number(end), 40 * 1024 * 1024)
    assert.equal(sweepAllowance(0, Number(end)), Number(end) * 2)
    assert.equal(sweepAllowance(100, Number(end)), 0)
    yield* fs.writeFileString(file, row({ ...exit, settled: undefined }), { flag: 'a' })
    assert.isUndefined(yield* inspectEnded(file))
    assert.isTrue(yield* fs.exists(file))
    yield* fs.truncate(file, Number(end))
    yield* fs.writeFileString(file, row(exit), { flag: 'a' })
    const seen = yield* inspectEnded(file)
    if (!seen) return assert.fail('expected proof')
    assert.isBelow(seen.peak, 128 * 1024)
    assert.isFalse(yield* removeUnchanged(file, { ...seen, digest: 'wrong' }))
    assert.isTrue(yield* removeUnchanged(file, seen))
    assert.isFalse(yield* fs.exists(file))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)

/** One turn as the sweep sees it: it names its session in the run record, then ends the way the test asks. */
const turns = definePlugin({
  id: 'fixture-turns',
  version: '1.0.0',
  setup: Effect.succeed(
    runKind({
      kind: 'fixture.turn',
      description: 'Names its warm session, then completes, fails or waits.',
      input: Schema.Struct({ keeperId: Schema.String, end: Schema.Literals(['completes', 'fails', 'waits']) }),
      output: Schema.Struct({}),
      run: input =>
        Effect.gen(function* () {
          yield* activity(warmStep, Effect.as(StepRecords.record(warmStep, { keeperId: input.keeperId, after: 0, uuids: [] }), {}), {
            output: Schema.Struct({}),
          })
          if (input.end === 'fails') return yield* Effect.die('the turn failed')
          if (input.end === 'waits') yield* awaitApproval('go on?')

          return {}
        }),
    }),
  ),
})

it.live('a session is over for good only when no run that used it can be retried or still runs', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const db = path.join(yield* fs.makeTempDirectoryScoped(), 'runs.sqlite')
    const kernel = yield* Effect.flatMap(Layer.build(SqlitePlatform.node({ filename: db })), services =>
      makeKernel([runsPlugin(), turns]).pipe(Effect.provideContext(services)),
    )
    const run = (threadId: string, keeperId: string, end: 'completes' | 'fails' | 'waits') =>
      kernel.invoke(runsStart, { kind: 'fixture.turn', input: { keeperId, end }, threadId })
    const over = (threadId: string, keeperId = 'session-a') =>
      overForGood({ threadId, kind: 'fixture.turn', keeperId }).pipe(Effect.provideService(Kernel, kernel))

    yield* run('answered', 'session-a', 'completes')
    yield* run('answered', 'session-a', 'completes')
    assert.isTrue(yield* over('answered'))
    assert.isFalse(yield* over('answered', 'session-b'), 'no run says it used this session')
    assert.isFalse(yield* over('unknown'), 'a thread with no run')

    yield* run('retry', 'session-a', 'fails')
    yield* run('retry', 'session-a', 'completes')
    assert.isFalse(yield* over('retry'), 'an earlier turn on it can still be retried')

    yield* run('elsewhere', 'session-b', 'fails')
    yield* run('elsewhere', 'session-a', 'completes')
    assert.isTrue(yield* over('elsewhere'), 'the failed turn used another session')

    yield* run('waiting', 'session-a', 'completes')
    yield* run('waiting', 'session-a', 'waits')
    assert.isFalse(yield* over('waiting'), 'a run still waits')
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)

it.effect('a single turn needs an acknowledged exit and no trailing data', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const file = yield* fs.makeTempFileScoped()
    const end = { ...exit, settled: undefined }
    for (const entries of [
      [opened, line, end],
      [opened, line, ack],
      [opened, line, ack, end, line],
    ]) {
      yield* fs.writeFileString(file, entries.map(entry => JSON.stringify(entry) + '\n').join(''))
      assert.isUndefined(yield* inspectTurn(file))
    }
    yield* fs.writeFileString(file, [opened, line, ack, end].map(entry => JSON.stringify(entry) + '\n').join(''))
    assert.isDefined(yield* inspectTurn(file))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)

it.live('Leftovers keeps changed keeper output and reaps only the exact settled receipt', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const home = yield* fs.makeTempDirectoryScoped()
    const directory = path.join(home, 'agent-runtimes', 'keepers')
    yield* fs.makeDirectory(directory, { recursive: true })
    const plugin = definePlugin({
      id: 'fixture-keeper',
      version: '1.0.0',
      setup: Effect.succeed(keeperLeftovers({ home, fs, path, kind: 'fixture.turn', gone: () => Effect.succeed(true) })),
    })
    const kernel = yield* Effect.flatMap(Layer.build(SqlitePlatform.node({ filename: path.join(home, 'runs.db') })), services =>
      makeKernel([runsPlugin(), turns, leftoversPlugin({ kinds: ['keeper-spool'] }), plugin]).pipe(Effect.provideContext(services)),
    )
    yield* kernel.invoke(runsStart, { kind: 'fixture.turn', input: { keeperId: proof.keeperId, end: 'completes' }, threadId: proof.threadId })
    const file = path.join(directory, proof.keeperId + '.spool.jsonl')
    const write = (text: string) => fs.writeFileString(file, [opened, { ...line, text }, ack, exit].map(entry => JSON.stringify(entry) + '\n').join(''))
    yield* write('first')
    const criteria = { kind: 'keeper-spool', project: null, olderThanDays: 0 }
    const scan = () => Effect.map(kernel.invoke(leftoversScan, criteria), result => result.items)
    const ids = (yield* scan()).map(row => row.id)
    assert.lengthOf(ids, 1)
    yield* write('other')
    assert.isFalse((yield* kernel.invoke(leftoversReap, { ...criteria, ids }))[0]?.removed)
    assert.isTrue(yield* fs.exists(file))
    const current = (yield* scan()).map(row => row.id)
    assert.isTrue((yield* kernel.invoke(leftoversReap, { ...criteria, ids: current }))[0]?.removed)
    assert.isFalse(yield* fs.exists(file))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)
