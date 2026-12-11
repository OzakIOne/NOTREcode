import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentRun, agentSteer } from '@maocode/agent-loop'
import { Kernel } from '@maocode/kernel'
import { runsGet, runsList, runsRecord, runsRecover, runsResume } from '@maocode/runs'
import { messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { Effect, Fiber, FileSystem, Option, Path, Schedule, type Scope } from 'effect'
import { KeeperClient } from '../src/keeper/client.ts'
import { KeeperTurns } from '../src/keeper/turns.ts'
import { Host } from '@maocode/host'
import { ClaudeSessions } from '../src/claude-session.ts'
import { messagesOf, scratch, session, textOf, type Scratch } from './harness.ts'

/**
 * Claude Code's warm sessions (`agent-runtimes.claudeSessions`, plans/work/claude-runtime.md S8): one
 * `claude -p --input-format stream-json` per thread under its keeper, answering turn after turn on its stdin, reaped
 * when idle, and bounded only while idle. The recorded session (claude-live/two-turns.ndjson) proves two turns on one
 * process; the warm fake (fake-claude-warm.mjs, shaped after it) drives reaps, resumes and the idle cap.
 */
const timeout = 40_000

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), timeout)

/** A `claude` shim for this scratch home: the fake it runs, with the files it reads and writes. */
const shim = (dirs: Scratch, fake: 'replay' | 'warm', environment: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const script =
      fake === 'replay'
        ? yield* path.fromFileUrl(new URL('./fixtures/claude-live/fake-claude.mjs', import.meta.url))
        : yield* path.fromFileUrl(new URL('./fixtures/fake-claude-warm.mjs', import.meta.url))
    const file = path.join(path.dirname(dirs.home), 'claude')
    const exports = Object.entries(environment)
      .map(([name, value]) => `${name}='${value}' `)
      .join('')
    yield* fs.writeFileString(file, `#!/bin/sh\nexec env ${exports}'${process.execPath}' '${script}' "$@"\n`)
    yield* fs.chmod(file, 0o755)
    return file
  })

const spawnsOf = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    return yield* fs.readFileString(file).pipe(
      Effect.map(text => text.split('\n').filter(Boolean)),
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
    )
  })

const turn = (threadId: string, text: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text }] })
    const run = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
    return yield* kernel.invoke(runsGet, { runId: run.runId })
  })

/**
 * Stops every warm session this home still has once the case ends (golden rule 13): a warm keeper otherwise waits out its
 * idle time, minutes after the test.
 */
const reapedAtEnd = (home: string) =>
  Effect.addFinalizer(() =>
    Effect.gen(function* () {
      const names = yield* sessionsOf(home)
      yield* Effect.forEach(
        names.map(name => name.slice(0, -'.json'.length)),
        runId => Effect.flatMap(KeeperClient.find({ home, runId }), record => (Option.isSome(record) ? KeeperClient.reap(record.value) : Effect.void)),
        { discard: true },
      )
    }).pipe(Effect.ignore),
  )

/** The keeper records of this home's warm sessions. */
const sessionsOf = (home: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const names = yield* fs.readDirectory(path.join(home, 'agent-runtimes', 'keepers')).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
    return names.filter(name => name.startsWith('session-') && name.endsWith('.json'))
  })

describe('warm Claude Code sessions', () => {
  live('two turns on one thread are answered by one claude (recorded session)', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* reapedAtEnd(dirs.home)
      const path = yield* Path.Path
      const spawns = path.join(path.dirname(dirs.home), 'spawns.log')
      const capture = yield* path.fromFileUrl(new URL('./fixtures/claude-live/two-turns.ndjson', import.meta.url))
      const claude = yield* shim(dirs, 'replay', { FAKE_CLAUDE_CAPTURE: capture, FAKE_CLI_SPAWNS: spawns })
      yield* session(
        { ...dirs, mode: 'claude', keepers: true, claudeBinary: claude, runtimeOptions: { claudeSessions: true } },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'warm' })
          const first = yield* turn(thread.id, 'first message')
          assert.strictEqual(first.state, 'completed', first.reason ?? '')
          const second = yield* turn(thread.id, 'second message')
          assert.strictEqual(second.state, 'completed', second.reason ?? '')
          const text = textOf(yield* messagesOf(thread.id))
          assert.include(text, 'echo: first message')
          assert.include(text, 'echo: second message')
        }),
      )
      assert.lengthOf(yield* spawnsOf(spawns), 1, 'one claude answered both turns')
    }),
  )

  // QA 2026-12-11 row 11: with the MCP gateway on, every turn started a new keeper: the gateway's per-turn run id made
  // `--mcp-config` differ, and the keeper id hashes the launch arguments.
  live('with the MCP gateway, two turns on one thread still share one claude and one keeper', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* reapedAtEnd(dirs.home)
      const path = yield* Path.Path
      const spawns = path.join(path.dirname(dirs.home), 'spawns.log')
      const capture = yield* path.fromFileUrl(new URL('./fixtures/claude-live/two-turns.ndjson', import.meta.url))
      const claude = yield* shim(dirs, 'replay', { FAKE_CLAUDE_CAPTURE: capture, FAKE_CLI_SPAWNS: spawns })
      const mcpGateway = { name: 'maocode', command: process.execPath, args: ['mao', 'mcp', 'serve'], env: { MAOCODE_HOME: dirs.home } }
      yield* session(
        { ...dirs, mode: 'claude', keepers: true, claudeBinary: claude, mcpGateway, runtimeOptions: { claudeSessions: true } },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'warm with a gateway' })
          const first = yield* turn(thread.id, 'first message')
          assert.strictEqual(first.state, 'completed', first.reason ?? '')
          const second = yield* turn(thread.id, 'second message')
          assert.strictEqual(second.state, 'completed', second.reason ?? '')
        }),
      )
      const launched = yield* spawnsOf(spawns)
      assert.lengthOf(launched, 1, 'one claude answered both turns')
      assert.include(launched[0] ?? '', '--mcp-config', 'the gateway reached the launch')
      assert.lengthOf(yield* sessionsOf(dirs.home), 1, 'one keeper holds the session')
    }),
  )

  live('an idle session is reaped, and the next turn starts a claude that resumes the session', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* reapedAtEnd(dirs.home)
      const path = yield* Path.Path
      const spawns = path.join(path.dirname(dirs.home), 'spawns.log')
      const claude = yield* shim(dirs, 'warm', { FAKE_CLI_SPAWNS: spawns })
      yield* session(
        { ...dirs, mode: 'claude', keepers: true, claudeBinary: claude, runtimeOptions: { claudeSessions: true, claudeIdleMs: 200 } },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'reaped' })
          assert.strictEqual((yield* turn(thread.id, 'before the reap')).state, 'completed')
          yield* sessionsOf(dirs.home).pipe(
            Effect.repeat({ schedule: Schedule.spaced('100 millis'), until: names => names.length === 0 }),
            Effect.timeout('15 seconds'),
          )
          assert.strictEqual((yield* turn(thread.id, 'after the reap')).state, 'completed')
        }),
      )
      const started = yield* spawnsOf(spawns)
      assert.lengthOf(started, 2)
      assert.include(started[1] ?? '', '--resume warm-1', 'the new claude resumes the reaped session')
    }),
  )

  live('over the warm-idle cap the least recently used idle session stops before a new one starts', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* reapedAtEnd(dirs.home)
      const path = yield* Path.Path
      const spawns = path.join(path.dirname(dirs.home), 'spawns.log')
      const claude = yield* shim(dirs, 'warm', { FAKE_CLI_SPAWNS: spawns })
      yield* session(
        { ...dirs, mode: 'claude', keepers: true, claudeBinary: claude, runtimeOptions: { claudeSessions: true, maxWarmIdleSessions: 1 } },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const a = yield* kernel.invoke(threadsCreate, { title: 'a' })
          const b = yield* kernel.invoke(threadsCreate, { title: 'b' })
          assert.strictEqual((yield* turn(a.id, 'on a')).state, 'completed')
          assert.lengthOf(yield* sessionsOf(dirs.home), 1, "a's session stays warm")
          assert.strictEqual((yield* turn(b.id, 'on b')).state, 'completed')
          assert.lengthOf(yield* sessionsOf(dirs.home), 1, "a's idle session stopped for b's")
        }),
      )
      assert.lengthOf(yield* spawnsOf(spawns), 2)
    }),
  )

  live('running turns over the warm-idle cap are never refused or queued', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* reapedAtEnd(dirs.home)
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const spawns = path.join(path.dirname(dirs.home), 'spawns.log')
      const gate = path.join(path.dirname(dirs.home), 'gate')
      const claude = yield* shim(dirs, 'warm', { FAKE_CLI_SPAWNS: spawns, FAKE_WARM_GATE: gate })
      yield* session(
        { ...dirs, mode: 'claude', keepers: true, claudeBinary: claude, runtimeOptions: { claudeSessions: true, maxWarmIdleSessions: 1 } },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threads = yield* Effect.forEach(['a', 'b', 'c'], title => kernel.invoke(threadsCreate, { title }))
          const runs = yield* Effect.forEach(threads, thread => Effect.forkChild(turn(thread.id, `hold ${thread.title}`)))
          // Every turn's claude started while the others still run: the cap held none of them back.
          yield* spawnsOf(spawns).pipe(
            Effect.repeat({ schedule: Schedule.spaced('100 millis'), until: started => started.length === 3 }),
            Effect.timeout('15 seconds'),
          )
          yield* fs.writeFileString(gate, '')
          const settled = yield* Effect.forEach(runs, run => Fiber.await(run))
          assert.deepStrictEqual(
            settled.map(exit => (exit._tag === 'Success' ? exit.value.state : 'failed')),
            ['completed', 'completed', 'completed'],
          )
        }),
      )
    }),
  )
})

/** A recorded session replayed by the fake claude, a turn started on it, and a steer written while it runs. */
const steered = (input: { readonly capture: string; readonly prompt: string; readonly steer: string; readonly mode: 'next-step' | 'now' }) =>
  Effect.gen(function* () {
    const dirs = yield* scratch
    yield* reapedAtEnd(dirs.home)
    const path = yield* Path.Path
    const spawns = path.join(path.dirname(dirs.home), 'spawns.log')
    const capture = yield* path.fromFileUrl(new URL(`./fixtures/claude-live/${input.capture}.ndjson`, import.meta.url))
    const claude = yield* shim(dirs, 'replay', { FAKE_CLAUDE_CAPTURE: capture, FAKE_CLI_SPAWNS: spawns })
    const outcome = yield* session(
      { ...dirs, mode: 'claude', keepers: true, claudeBinary: claude, runtimeOptions: { claudeSessions: true } },
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const thread = yield* kernel.invoke(threadsCreate, { title: input.capture })
        yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: input.prompt }] })
        const run = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code' })
        // The turn is live on its warm CLI: a steer can be written to it.
        yield* Effect.sync(() => ClaudeSessions.turnOf(run.runId)).pipe(
          Effect.repeat({ schedule: Schedule.spaced('20 millis'), until: turn => turn !== undefined }),
          Effect.timeout('15 seconds'),
        )
        const steer = yield* kernel.invoke(agentSteer, { runId: run.runId, text: input.steer, mode: input.mode })
        const settled = yield* kernel
          .invoke(runsGet, { runId: run.runId })
          .pipe(
            Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: detail => detail.state === 'completed' || detail.state === 'failed' }),
            Effect.timeout('20 seconds'),
          )
        return { steer, settled, text: textOf(yield* messagesOf(thread.id)) }
      }),
    )
    return { ...outcome, spawns: yield* spawnsOf(spawns) }
  })

describe('steering a warm Claude Code turn', () => {
  live('a next-step steer during a running tool joins the turn: one run, one result answers both', () =>
    Effect.gen(function* () {
      const outcome = yield* steered({
        capture: 'priority-next-during-running-tool',
        prompt: 'TOOL-GATED run the gated command',
        steer: 'STEER-NEXT also mention this',
        mode: 'next-step',
      })
      assert.strictEqual(outcome.steer.delivered, 'next-step', 'written to the running CLI, not queued for later')
      assert.strictEqual(outcome.settled.state, 'completed', outcome.settled.reason ?? '')
      assert.include(outcome.text, 'tool done; I also read STEER-NEXT')
      assert.lengthOf(outcome.spawns, 1)
    }),
  )

  live('a next-step steer during the final request becomes the next turn of the same run', () =>
    Effect.gen(function* () {
      const outcome = yield* steered({
        capture: 'priority-next-during-final-request',
        prompt: 'TOOL-READ please read the file',
        steer: 'STEER-NEXT also mention this',
        mode: 'next-step',
      })
      assert.strictEqual(outcome.steer.delivered, 'next-step')
      assert.strictEqual(outcome.settled.state, 'completed', outcome.settled.reason ?? '')
      assert.include(outcome.text, 'echo: STEER-NEXT also mention this', 'the run waited for the steer’s own answer')
      assert.lengthOf(outcome.spawns, 1)
    }),
  )

  live('a now steer interrupts the running tool, then the message is answered, and the turn does not fail', () =>
    Effect.gen(function* () {
      const outcome = yield* steered({
        capture: 'interrupt-running-tool',
        prompt: 'TOOL-SLEEP run the slow command',
        steer: 'after the interrupt',
        mode: 'now',
      })
      assert.strictEqual(outcome.steer.delivered, 'next-step')
      assert.strictEqual(outcome.settled.state, 'completed', outcome.settled.reason ?? '')
      assert.include(outcome.text, 'after the interrupt')
      assert.lengthOf(outcome.spawns, 1)
    }),
  )
})

describe('background tasks of a warm Claude Code session', () => {
  live('a task that ends after the turn settled reaches the thread in a wake run, tied to its task id', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* reapedAtEnd(dirs.home)
      const path = yield* Path.Path
      const spawns = path.join(path.dirname(dirs.home), 'spawns.log')
      const capture = yield* path.fromFileUrl(new URL('./fixtures/claude-live/background-agent-late.ndjson', import.meta.url))
      const claude = yield* shim(dirs, 'replay', { FAKE_CLAUDE_CAPTURE: capture, FAKE_CLI_SPAWNS: spawns })
      const outcome = yield* session(
        { ...dirs, mode: 'claude', keepers: true, claudeBinary: claude, runtimeOptions: { claudeSessions: true } },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'background' })
          const first = yield* turn(thread.id, 'BG-AGENT start the background task')
          assert.strictEqual(first.state, 'completed', first.reason ?? '')
          // The subagent ends after the turn's result: a second run of the thread picks up what it reported.
          const wake = yield* kernel.invoke(runsList, { kind: 'agent.external.claude-code' }).pipe(
            Effect.map(runs => runs.find(run => run.runId !== first.runId && run.threadId === thread.id && run.state === 'completed')),
            Effect.repeat({ schedule: Schedule.spaced('100 millis'), until: run => run !== undefined }),
            Effect.timeout('20 seconds'),
          )
          const record = yield* kernel.invoke(runsRecord, { runId: wake?.runId ?? '' })
          // While the task ran the thread had a run of its own saying so; the task's end settled it.
          const background = yield* kernel.invoke(runsList, { kind: 'agent.external.claude-code.background', threadId: thread.id })
          // The subagent's answer is the `Agent` call's tool result, posted by the wake run.
          return {
            posted: JSON.stringify(yield* messagesOf(thread.id)),
            wakeEntry: record.entries.find(entry => entry.name === 'external-wake'),
            background: background.map(run => run.state),
          }
        }),
      )
      assert.include(outcome.posted, 'subagent finished its task', "the subagent's late result is on the thread")
      assert.deepInclude(outcome.wakeEntry?.data, { taskIds: ['a882e6aa1e60086d9'] })
      assert.deepStrictEqual(outcome.background, ['completed'], 'the background work showed as its own run until the task reported')
      assert.lengthOf(yield* spawnsOf(spawns), 1, 'the same claude answered both')
    }),
  )
})

describe('Now on a warm Claude Code turn', () => {
  live('an interrupt keeps a steer the CLI still queued: it runs after, once, and the run waits for it and the Now message', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* reapedAtEnd(dirs.home)
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const spawns = path.join(path.dirname(dirs.home), 'spawns.log')
      const gate = path.join(path.dirname(dirs.home), 'gate')
      const inputs = path.join(path.dirname(dirs.home), 'inputs.log')
      const claude = yield* shim(dirs, 'warm', { FAKE_CLI_SPAWNS: spawns, FAKE_WARM_GATE: gate, FAKE_WARM_INPUTS: inputs })
      const outcome = yield* session(
        { ...dirs, mode: 'claude', keepers: true, claudeBinary: claude, runtimeOptions: { claudeSessions: true } },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'drain' })
          yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'held turn' }] })
          const run = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code' })
          yield* Effect.sync(() => ClaudeSessions.turnOf(run.runId)).pipe(
            Effect.repeat({ schedule: Schedule.spaced('20 millis'), until: turn => turn !== undefined }),
            Effect.timeout('15 seconds'),
          )
          // A steer the running CLI queues, then Now: the interrupt answers it `still_queued`, so it drains after.
          const queued = yield* kernel.invoke(agentSteer, { runId: run.runId, text: 'queued steer', mode: 'next-step' })
          const now = yield* kernel.invoke(agentSteer, { runId: run.runId, text: 'now steer', mode: 'now' })
          yield* fs.writeFileString(gate, '')
          const settled = yield* kernel
            .invoke(runsGet, { runId: run.runId })
            .pipe(
              Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: detail => detail.state === 'completed' || detail.state === 'failed' }),
              Effect.timeout('20 seconds'),
            )
          return { queued, now, settled, text: textOf(yield* messagesOf(thread.id)) }
        }),
      )
      assert.strictEqual(outcome.now.delivered, 'next-step')
      assert.strictEqual(outcome.settled.state, 'completed', outcome.settled.reason ?? '')
      assert.include(outcome.text, 'echo: queued steer')
      assert.include(outcome.text, 'echo: now steer')
      const read = (yield* fs.readFileString(inputs)).split('\n').filter(Boolean)
      assert.strictEqual(read.length, new Set(read).size, 'no message was written to the CLI twice')
      assert.lengthOf(read, 3)
      assert.lengthOf(yield* spawnsOf(spawns), 1)
    }),
  )
})

/** Files beside a scratch home the warm fake reads and writes. */
const filesOf = (dirs: Scratch) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const beside = (name: string) => path.join(path.dirname(dirs.home), name)
    return { spawns: beside('spawns.log'), gate: beside('gate'), tasks: beside('task-gate'), inputs: beside('inputs.log') }
  })

/**
 * A server that dies mid-turn: the drive stops with the turn handed over (as a draining or killed server leaves it), the
 * run stays running and the warm session's keeper keeps its CLI.
 */
const serverDiesMidTurn = (threadTitle: string, text: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const thread = yield* kernel.invoke(threadsCreate, { title: threadTitle })
    yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text }] })
    const runId = globalThis.crypto.randomUUID()
    const drive = yield* Effect.forkChild(kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', runId, wait: true }))
    yield* Effect.sync(() => ClaudeSessions.turnOf(runId)).pipe(
      Effect.repeat({ schedule: Schedule.spaced('20 millis'), until: turn => turn !== undefined }),
      Effect.timeout('15 seconds'),
    )
    KeeperTurns.handOver()
    yield* Fiber.interrupt(drive)
    return { threadId: thread.id, runId }
  })

/** The warm session keeper of a home (one thread), once it runs. */
const sessionKeeper = (home: string) =>
  Effect.gen(function* () {
    const [name] = yield* sessionsOf(home)
    const record = yield* KeeperClient.find({ home, runId: (name ?? '').slice(0, -'.json'.length) }).pipe(
      Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: found => Option.exists(found, each => each.childPid !== null) }),
      Effect.timeout('10 seconds'),
    )
    const live = Option.getOrThrow(record)
    // A signal to process group 0 would be this test's own: no CLI pid is a failure, never a fallback.
    if (live.childPid === null) return yield* Effect.die('the session keeper never named its CLI')
    return { ...live, childPid: live.childPid }
  })

describe('a warm Claude Code turn across a server crash', () => {
  live('the next drive re-attaches to the live session and settles the turn, answering once', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* reapedAtEnd(dirs.home)
      const fs = yield* FileSystem.FileSystem
      const files = yield* filesOf(dirs)
      const claude = yield* shim(dirs, 'warm', { FAKE_CLI_SPAWNS: files.spawns, FAKE_WARM_GATE: files.gate })
      const options = { ...dirs, mode: 'claude' as const, keepers: true, claudeBinary: claude, runtimeOptions: { claudeSessions: true } }
      const crashed = yield* session(options, serverDiesMidTurn('crash', 'answer after the crash'))
      // The CLI answers while no server listens.
      yield* fs.writeFileString(files.gate, '')
      const resumed = yield* session(
        options,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const run = yield* kernel.invoke(runsResume, { runId: crashed.runId })
          return { run, text: textOf(yield* messagesOf(crashed.threadId)) }
        }),
      )
      assert.strictEqual(resumed.run.state, 'completed', resumed.run.reason ?? '')
      assert.strictEqual(resumed.text.split('echo: answer after the crash').length - 1, 1, 'the answer was posted once')
      assert.lengthOf(yield* spawnsOf(files.spawns), 1)
    }),
  )

  live('a session keeper that died after the answer settles the turn from its spool, never as uncertain', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* reapedAtEnd(dirs.home)
      const fs = yield* FileSystem.FileSystem
      const host = yield* Host
      const files = yield* filesOf(dirs)
      const claude = yield* shim(dirs, 'warm', { FAKE_CLI_SPAWNS: files.spawns, FAKE_WARM_GATE: files.gate })
      const options = { ...dirs, mode: 'claude' as const, keepers: true, claudeBinary: claude, runtimeOptions: { claudeSessions: true } }
      const crashed = yield* session(options, serverDiesMidTurn('spool', 'answer in the spool'))
      const record = yield* sessionKeeper(dirs.home)
      yield* fs.writeFileString(files.gate, '')
      // The result is in the spool, then keeper and CLI die (a reboot).
      yield* KeeperClient.readSpool({ home: dirs.home, runId: record.runId }).pipe(
        Effect.map(spool => Option.exists(spool, each => each.lines.some(line => line.text.includes('"type":"result"')))),
        Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: done => done }),
        Effect.timeout('15 seconds'),
      )
      yield* host.signalGroup({ pid: record.childPid, signal: 'SIGKILL' }).pipe(Effect.ignore)
      yield* host.signal({ pid: record.pid, signal: 'SIGKILL' })
      yield* host.isAlive(record.pid).pipe(Effect.repeat({ schedule: Schedule.spaced('50 millis'), while: alive => alive }), Effect.timeout('10 seconds'))
      const resumed = yield* session(
        options,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const run = yield* kernel.invoke(runsResume, { runId: crashed.runId })
          return { run, text: textOf(yield* messagesOf(crashed.threadId)) }
        }),
      )
      assert.strictEqual(resumed.run.state, 'completed', resumed.run.reason ?? '')
      assert.strictEqual(resumed.text.split('echo: answer in the spool').length - 1, 1)
    }),
  )

  live('a session keeper that died before the answer leaves the turn delivery uncertain', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* reapedAtEnd(dirs.home)
      const host = yield* Host
      const files = yield* filesOf(dirs)
      const claude = yield* shim(dirs, 'warm', { FAKE_CLI_SPAWNS: files.spawns, FAKE_WARM_GATE: files.gate })
      const options = { ...dirs, mode: 'claude' as const, keepers: true, claudeBinary: claude, runtimeOptions: { claudeSessions: true } }
      const crashed = yield* session(options, serverDiesMidTurn('lost', 'never answered'))
      const record = yield* sessionKeeper(dirs.home)
      yield* host.signalGroup({ pid: record.childPid, signal: 'SIGKILL' }).pipe(Effect.ignore)
      yield* host.signal({ pid: record.pid, signal: 'SIGKILL' })
      yield* host.isAlive(record.pid).pipe(Effect.repeat({ schedule: Schedule.spaced('50 millis'), while: alive => alive }), Effect.timeout('10 seconds'))
      const run = yield* session(
        options,
        Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(runsResume, { runId: crashed.runId })),
      )
      assert.strictEqual(run.state, 'failed')
      assert.include(run.reason ?? '', 'delivery uncertain')
    }),
  )

  live('a wake pending when the server stopped is followed by the next server', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* reapedAtEnd(dirs.home)
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const files = yield* filesOf(dirs)
      const claude = yield* shim(dirs, 'warm', { FAKE_CLI_SPAWNS: files.spawns, FAKE_WARM_TASK_GATE: files.tasks })
      const options = { ...dirs, mode: 'claude' as const, keepers: true, claudeBinary: claude, runtimeOptions: { claudeSessions: true } }
      const keepers = path.join(dirs.home, 'agent-runtimes', 'keepers')
      const wakesOf = fs.readDirectory(keepers).pipe(
        Effect.map(names => names.filter(name => name.endsWith('.wake.json'))),
        Effect.orElseSucceed((): ReadonlyArray<string> => []),
      )
      const threadId = yield* session(
        options,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'wake' })
          assert.strictEqual((yield* turn(thread.id, 'start a BACKGROUND task')).state, 'completed')
          // The pending wake is written down before this server stops.
          yield* wakesOf.pipe(Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: names => names.length > 0 }), Effect.timeout('10 seconds'))
          return thread.id
        }),
      )
      // The task reports while no server runs.
      yield* fs.writeFileString(files.tasks, '')
      const posted = yield* session(
        options,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          yield* kernel.invoke(runsRecover, {})
          return yield* messagesOf(threadId).pipe(
            Effect.map(messages => JSON.stringify(messages)),
            Effect.repeat({ schedule: Schedule.spaced('100 millis'), until: text => text.includes('background done') }),
            Effect.timeout('20 seconds'),
          )
        }),
      )
      assert.include(posted, 'background done')
      assert.lengthOf(yield* wakesOf, 0, 'the followed wake is no longer pending')
    }),
  )
})
