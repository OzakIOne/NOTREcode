import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentTurnEnding } from '@notrecode/agent-loop/queue'
import { agentRun } from '@notrecode/agent-loop'
import { Host } from '@notrecode/host'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import { runsGet, runsRecover, runsResume, runsRetry } from '@notrecode/runs'
import { messagesSend, threadsCreate, ThreadsStorageFailure } from '@notrecode/threads/contracts'
import { ChildProcess } from 'effect/process'
import { Effect, Fiber, FileSystem, Option, Path, Ref, Schedule, type Scope } from 'effect'
import { KeeperClient } from '../src/keeper/client.ts'
import { keeperLeftovers } from '../src/keeper-leftovers.ts'
import { encodeKeeperRecord, encodeSpoolEntry, type SpoolEntry } from '../src/keeper/wire.ts'
import { KeeperTurns } from '../src/keeper/turns.ts'
import { gone, keeperOf, leasedAs, messagesOf, scratch, session, textOf, type Scratch } from './harness.ts'
import { leftoversReap, leftoversScan } from '@notrecode/runtime-contracts/leftovers'
import { usageReport } from '@notrecode/runtime-contracts/usage'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

/**
 * Turn-end delivery across a server that dies mid-turn, with the real keeper and the fake Claude CLI. A server applies a
 * keeper line (posts its message), then acknowledges it; the keeper keeps every line, acknowledgement and the CLI's end in
 * its spool until the turn's receipt is stored. A server that dies between the post and the acknowledgement, or after
 * the CLI's end but before the receipt, must neither post the answer twice nor lose it.
 *
 * "Dies" here: the post's finalizer fails after the message is committed, with the turn marked handed over (as a
 * draining server does), so the drive stops between the commit and the acknowledgement and leaves the keeper running.
 */
const timeout = 40_000

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), timeout)

/** Fails the first post of the CLI's answer after it was stored: the server "dies" between the commit and the Ack. */
const dieAfterAnswerPost = (fired: Ref.Ref<boolean>) =>
  definePlugin({
    id: 'fixture-die-after-answer-post',
    version: '1.0.0',
    operations: [],
    setup: Effect.succeed([
      contribute(messagesSend).finalize({
        name: 'die-after-answer-post',
        map: (output, input) =>
          Effect.gen(function* () {
            const text = input.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])).join('\n')
            if (!text.startsWith('prompt:') || (yield* Ref.getAndSet(fired, true))) return output
            KeeperTurns.handOver()
            return yield* new ThreadsStorageFailure({ message: 'the server died after storing the answer', hint: 'fixture' })
          }),
      }),
    ]),
  })

const lifetime = <A, E>(
  dirs: Scratch,
  mode: 'claude' | 'hang',
  plugins: ReadonlyArray<Plugin>,
  use: Effect.Effect<A, E, Kernel | NodeServices.NodeServices | Scope.Scope>,
) => session({ ...dirs, mode, keepers: true, plugins }, Effect.scoped(use))

const startFailedTurn = (threadTitle: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const thread = yield* kernel.invoke(threadsCreate, { title: threadTitle })
    yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'read the readme' }] })
    const run = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true })

    return { threadId: thread.id, runId: run.runId, state: (yield* kernel.invoke(runsGet, { runId: run.runId })).state }
  })

const countOf = (text: string, needle: string) => text.split(needle).length - 1

/**
 * The keeper's own Leftovers rows (`keeperLeftovers`), mounted where a session would otherwise have none: the entry plugin
 * of the distribution registers them and this file boots the runtimes, not that entry. A settled turn's spool is only a
 * leftover where this contribution is loaded.
 */
const keeperSpoolLeftovers = (dirs: Scratch, fs: FileSystem.FileSystem, path: Path.Path) =>
  definePlugin({
    id: 'fixture-keeper-spool-leftovers',
    version: '1.0.0',
    operations: [],
    setup: Effect.succeed(keeperLeftovers({ home: dirs.home, fs, path, gone: undefined, kind: 'fixture.turn' })),
  })

describe('turn-end delivery under a keeper', () => {
  live('a server that dies after posting a line, before acknowledging it, does not post it twice when the turn is retried', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const fired = yield* Ref.make(false)
      const failed = yield* lifetime(dirs, 'claude', [dieAfterAnswerPost(fired)], startFailedTurn('dies before ack'))
      assert.strictEqual(failed.state, 'failed')
      const retried = yield* lifetime(
        dirs,
        'claude',
        [],
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const run = yield* kernel.invoke(runsRetry, { runId: failed.runId, rePin: true })

          return { run, messages: yield* messagesOf(failed.threadId) }
        }),
      )
      assert.strictEqual(retried.run.state, 'completed', retried.run.reason ?? '')
      assert.strictEqual(retried.run.runId, failed.runId, 'the same run settled from its keeper')
      assert.strictEqual(countOf(textOf(retried.messages), 'prompt:read the readme'), 1, 'the answer was posted once')
    }),
  )

  live('a keeper that dies too leaves its spool: the retried turn settles from it, posts nothing twice, and removes it', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const host = yield* Host
      const fired = yield* Ref.make(false)
      const failed = yield* lifetime(
        dirs,
        'claude',
        [dieAfterAnswerPost(fired), leasedAs('first')],
        Effect.gen(function* () {
          const started = yield* startFailedTurn('keeper dies')
          const record = yield* keeperOf(dirs.home, started.runId)
          // The turn failed on the CLI's answer, before the CLI printed its result: a keeper killed now would leave a turn cut short.
          yield* KeeperClient.readSpool({ home: dirs.home, runId: started.runId }).pipe(
            Effect.map(Option.exists(spooled => spooled.lines.some(line => line.text.includes('"type":"result"')))),
            Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: printed => printed }),
            Effect.timeout('15 seconds'),
          )
          // The keeper holds the CLI's end until a server says Done: it dies here instead.
          yield* host.signal({ pid: record.pid, signal: 'SIGKILL' })
          yield* gone(record.pid)

          return started
        }),
      )
      const spool = KeeperClient.spoolOf({ path, home: dirs.home, runId: failed.runId })
      assert.isTrue(yield* fs.exists(spool), 'the dead keeper left its spool')
      // Another account is first in line by now: the turn still belongs to the one its CLI ran as.
      const retried = yield* lifetime(
        dirs,
        'claude',
        [leasedAs('second')],
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const run = yield* kernel.invoke(runsRetry, { runId: failed.runId, rePin: true })

          return {
            run,
            output: (yield* kernel.invoke(runsGet, { runId: failed.runId })).output,
            messages: yield* messagesOf(failed.threadId),
            usage: yield* kernel.invoke(usageReport, { groupBy: 'account' }),
          }
        }),
      )
      assert.strictEqual(retried.run.state, 'completed', retried.run.reason ?? '')
      assert.strictEqual(countOf(textOf(retried.messages), 'prompt:read the readme'), 1, 'the answer was posted once')
      assert.isFalse(yield* fs.exists(spool), 'the settled turn removed the spool')
      assert.deepInclude(retried.output, { account: 'first' })
      assert.deepStrictEqual(
        retried.usage.groups.map(group => group.key),
        ['first'],
        'what the CLI spent counts on the account it ran as',
      )
    }),
  )

  live('a server and keeper that die before the CLI ended settle the recovered turn as delivery uncertain', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const host = yield* Host
      const runId = WallClock.randomId()
      yield* lifetime(
        dirs,
        'hang',
        [],
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'keeper dies mid-turn' })
          yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'work' }] })
          const drive = yield* Effect.forkChild(kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', runId, wait: true }))
          const record = yield* keeperOf(dirs.home, runId)
          yield* Effect.addFinalizer(() => host.signalGroup({ pid: record.childPid ?? 0, signal: 'SIGKILL' }).pipe(Effect.ignore))
          // The server goes away mid-turn (its drive stops, the run stays running), then keeper and CLI die (a reboot):
          // the lines so far are in the spool, the CLI's end is not.
          KeeperTurns.handOver()
          yield* Fiber.interrupt(drive)
          yield* host.signal({ pid: record.pid, signal: 'SIGKILL' })
          yield* host.signalGroup({ pid: record.childPid ?? 0, signal: 'SIGKILL' })
          yield* gone(record.pid)
        }),
      )
      const recovered = yield* lifetime(
        dirs,
        'hang',
        [],
        Effect.gen(function* () {
          const kernel = yield* Kernel
          yield* kernel.invoke(runsResume, { runId })
          const detail = yield* kernel.invoke(runsGet, { runId })
          const ending = yield* kernel.invoke(agentTurnEnding, { runId })

          return { ...detail, ending }
        }),
      )
      assert.deepStrictEqual(recovered.ending, { cutOff: true, worker: 'gone' }, 'keeper and CLI are dead: the queue behind it may go on')
      assert.strictEqual(recovered.state, 'failed')
      assert.include(recovered.reason ?? '', 'delivery uncertain')
    }),
  )

  live('a turn that lost its keeper reads as gone once its CLI is stopped, and as still working while a process of it runs', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const host = yield* Host
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      yield* lifetime(
        dirs,
        'hang',
        [],
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'keeper dies alone' })
          yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'work' }] })
          const runId = WallClock.randomId()
          const drive = yield* Effect.forkChild(kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', runId, wait: true }).pipe(Effect.exit))
          const record = yield* keeperOf(dirs.home, runId)
          yield* Effect.addFinalizer(() => host.signalGroup({ pid: record.childPid ?? 0, signal: 'SIGKILL' }).pipe(Effect.ignore))
          yield* host.signal({ pid: record.pid, signal: 'SIGKILL' })
          yield* Fiber.join(drive)
          // The server that lost the keeper stops the CLI it left behind.
          yield* gone(record.childPid ?? 0)
          assert.deepStrictEqual(yield* kernel.invoke(agentTurnEnding, { runId }), { cutOff: true, worker: 'gone' })
          // A server that died with its keeper stops nothing: the record it leaves names a process group that still runs.
          const left = yield* ChildProcess.make('sleep', ['60'], { detached: true })
          yield* fs.writeFileString(KeeperClient.recordOf({ path, home: dirs.home, runId }), encodeKeeperRecord({ ...record, childPid: left.pid }))
          assert.deepStrictEqual(yield* kernel.invoke(agentTurnEnding, { runId }), { cutOff: true, worker: 'running' })
          yield* left.kill()
          assert.deepStrictEqual(yield* kernel.invoke(agentTurnEnding, { runId }), { cutOff: true, worker: 'gone' })
        }).pipe(Effect.scoped),
      )
    }),
  )

  live('a run that already settled leaves a Leftover, and Leftovers removes its spool', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const done = yield* lifetime(
        dirs,
        'claude',
        [],
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'settled' })
          yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'read the readme' }] })
          return yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true })
        }),
      )
      assert.strictEqual(done.state, 'completed')
      // A crash between the receipt and `finish` left this spool behind: the turn's own lines as its keeper wrote them,
      // each printed line acknowledged and the CLI's clean exit on top. A stream holding a line nobody acknowledged stays
      // for recovery (bcf3e80a), so the leftover this test plants is a closed one — the settled run is what makes it
      // surplus.
      const spool = KeeperClient.spoolOf({ path, home: dirs.home, runId: done.runId })
      const left: ReadonlyArray<SpoolEntry> = [
        { _tag: 'Opened', token: 'left-over' },
        { _tag: 'Line', seq: 1, text: 'left over' },
        { _tag: 'Ack', seq: 1 },
        { _tag: 'Exit', exitCode: 0, signal: null, stderr: [] },
      ]
      yield* fs.writeFileString(spool, left.map(entry => encodeSpoolEntry(entry) + '\n').join(''))
      const removed = yield* lifetime(
        dirs,
        'claude',
        [keeperSpoolLeftovers(dirs, fs, path)],
        Effect.gen(function* () {
          const kernel = yield* Kernel
          yield* kernel.invoke(runsRecover, {})
          // Since 3bec9d53 ("contribute keeper cleanup to Leftovers") a start no longer deletes a settled run's spool:
          // it is a leftover, listed behind the grace period and removed only when a person asks for it.
          const criteria = { kind: 'keeper-spool', project: null, olderThanDays: 0 }
          const rows = (yield* kernel.invoke(leftoversScan, criteria)).items
          const row = rows.find(item => item.id.startsWith(`keeper-spool:${done.runId}:`))
          if (row === undefined) return yield* Effect.die(new Error('a settled run’s spool is not listed as a leftover'))
          assert.isTrue(yield* fs.exists(spool), 'the start listed it and removed nothing')

          return (yield* kernel.invoke(leftoversReap, { ...criteria, ids: [row.id] })).map(outcome => outcome.removed)
        }),
      )
      assert.deepStrictEqual(removed, [true], 'Leftovers removed the settled run’s spool')
      assert.isFalse(yield* fs.exists(spool))
    }),
  )
})
