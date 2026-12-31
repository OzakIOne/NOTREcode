import { assert, describe } from '@effect/vitest'
import { agentRun, agentSteer } from '@notrecode/agent-loop'
import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { agentPresetsResolve } from '@notrecode/runtime-contracts/tool-policy'
import { runsGet, runsList, runsResume } from '@notrecode/runs'
import { messagesSend, threadsCreate, threadsLink } from '@notrecode/threads/contracts'
import { Effect, Fiber, FileSystem, Option, Path, Schedule, Schema } from 'effect'
import { ClaudeSessions } from '../src/claude-session.ts'
import { KeeperClient } from '../src/keeper/client.ts'
import { KeeperTurns } from '../src/keeper/turns.ts'
import { McpGatewayServers } from '../src/mcp-gateway.ts'
import { live, messagesOf, scratch, session, spawns, textOf, type Scratch } from './harness.ts'
import { sessionsOf } from './warm-sessions.ts'

/**
 * The arguments and NOTRE_PRESET_ID every fake Claude was started with, one per line: the shim writes them itself, so a
 * CLI a keeper starts across a handover is logged too (records from the CLI, not the spawner).
 */
const warmClaude = (dirs: Scratch, environment: Readonly<Record<string, string>> = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const beside = (name: string) => path.join(path.dirname(dirs.home), name)
    const script = yield* path.fromFileUrl(new URL('./fixtures/fake-claude-warm.mjs', import.meta.url))
    const log = beside('launches.log')
    const file = beside('claude')
    const variables = Object.entries({ FAKE_CLI_SPAWNS: beside('spawns.log'), ...environment })
    const body = [
      '#!/bin/sh',
      `printf '%s\\t%s\\n' "\${NOTRE_THREAD_ID-unset}" "$*" >> '${log}'`,
      `exec env ${variables.map(([name, value]) => `${name}='${value}'`).join(' ')} '${process.execPath}' '${script}' "$@"`,
      '',
    ].join('\n')
    yield* fs.writeFileString(file, body)
    yield* fs.chmod(file, 0o755)

    return {
      binary: file,
      launched: Effect.map(fs.readFileString(log).pipe(Effect.orElseSucceed(() => '')), text =>
        text
          .split('\n')
          .filter(line => line !== '')
          .map(line => {
            const [thread = '', args = ''] = line.split('\t')
            return {
              thread,
              args,
              tools: /--tools (\S+)/u.exec(args)?.[1],
              toolsCount: args.split('--tools').length - 1,
            }
          }),
      ),
    }
  })

const setPreset = (threadId: string, preset: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel =>
    kernel.invokeEncoded('config.set', { key: 'agent-presets.preset', value: preset, scope: 'thread', thread: threadId }),
  )

const say = (thread: string, text: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text }] }))

const run = (input: { readonly threadId: string; readonly agent?: string; readonly profile?: string; readonly retry?: boolean }) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const started = yield* kernel.invoke(agentRun, {
      threadId: input.threadId,
      agent: input.agent ?? 'claude-code',
      wait: true,
      ...(input.profile === undefined ? {} : { profile: input.profile }),
      ...(input.retry === undefined ? {} : { retry: input.retry }),
    })

    return yield* kernel.invoke(runsGet, { runId: started.runId })
  })

const waitRun = (runId: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel =>
    kernel
      .invoke(runsGet, { runId })
      .pipe(
        Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: detail => detail.state !== 'running' && detail.state !== 'queued' }),
        Effect.timeout('15 seconds'),
      ),
  )

const stopWarm = (home: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const names = yield* fs.readDirectory(path.join(home, 'agent-runtimes', 'keepers')).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
    for (const name of names) {
      if (!name.startsWith('session-') || !name.endsWith('.json')) continue
      const record = yield* KeeperClient.find({ home, runId: name.slice(0, -'.json'.length) })
      if (Option.isNone(record)) continue
      yield* KeeperClient.stop(record.value).pipe(Effect.timeout('15 seconds'), Effect.ignore)
      yield* KeeperClient.waitLeft(record.value)
    }
  })

const reviewer = 'AskUserQuestion,Glob,Grep,Read,TaskCreate,TaskGet,TaskList,TaskUpdate,TodoWrite,ToolSearch'
const coordinator = 'AskUserQuestion,Glob,Grep,Read,TaskCreate,TaskGet,TaskList,TaskUpdate,TodoWrite,ToolSearch,WebFetch,WebSearch'

/** A right a caller may lack: the preset read belongs to the runtime service, never to the turn's caller. */
const serviceOnlyPresetRead = definePlugin({
  id: 'test-service-only-preset-read',
  version: '1.0.0',
  setup: Effect.succeed([
    contribute(agentPresetsResolve).admit({
      name: 'test-service-only',
      guard: () =>
        Effect.map(Effect.service(CurrentInvocation), ({ participant }) =>
          participant.kind === 'service' ? Verdict.allow : Verdict.deny('the test refuses this caller the preset read'),
        ),
    }),
  ]),
})

/**
 * A held turn cut by a restart: the drive stops with the turn handed over while its CLI still works, `change` edits the
 * preset, the CLI answers while no server listens (or is stopped, with `cliEnds`: `named` once it printed its session's
 * `init`, `unnamed` before it printed anything), and `after` runs in the next server once the turn was driven again.
 */
const acrossRestart = <E>(options: {
  readonly change: Effect.Effect<unknown, E, Kernel>
  readonly cliEnds?: 'named' | 'unnamed'
  readonly after: (at: {
    readonly threadId: string
    readonly resumed: Effect.Success<ReturnType<typeof waitRun>>
    readonly launched: Effect.Success<ReturnType<typeof warmClaude>>['launched']
  }) => Effect.Effect<void, unknown, Kernel>
}) =>
  Effect.gen(function* () {
    const dirs = yield* scratch
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const gate = path.join(path.dirname(dirs.home), 'turn-gate')
    // `unnamed`: the CLI waits at this start gate before it prints anything, and nobody writes the file.
    const startGate = path.join(path.dirname(dirs.home), 'start-gate')
    const claude = yield* warmClaude(dirs, {
      FAKE_WARM_GATE: gate,
      ...(options.cliEnds === 'unnamed' ? { FAKE_WARM_START_GATE: startGate } : {}),
    })
    yield* Effect.addFinalizer(() => stopWarm(dirs.home).pipe(Effect.orDie))
    const server = {
      ...dirs,
      mode: 'claude' as const,
      keepers: true,
      tools: true,
      claudeBinary: claude.binary,
      mcpGateway: McpGatewayServers.for({ home: dirs.home, host: { execPath: '/opt/notre/bin/notre', script: undefined }, shellHook: false }),
      runtimeOptions: { claudeSessions: true },
    }
    const cut = yield* session(
      server,
      Effect.gen(function* () {
        const kernel = yield* Kernel
        yield* kernel.invokeEncoded('agentPresets.create', {
          preset: { id: 'mine', name: 'Mine', description: 'Reads files.', instructions: 'Read.', model: 'claude-code/sonnet', tools: { allow: ['fs.read'] } },
        })
        const threadId = (yield* kernel.invoke(threadsCreate, { title: 'cut by a restart' })).id
        yield* say(threadId, 'before the restart')
        yield* setPreset(threadId, 'mine')
        const runId = globalThis.crypto.randomUUID()
        const drive = yield* Effect.forkChild(kernel.invoke(agentRun, { threadId, agent: 'claude-code', runId, wait: true }))
        yield* Effect.sync(() => ClaudeSessions.turnOf(runId) !== undefined).pipe(
          Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: live => live }),
          Effect.timeout('15 seconds'),
        )
        assert.include(KeeperTurns.handOver(), runId)
        yield* Fiber.interrupt(drive)
        yield* options.change

        return { threadId, runId }
      }),
    )
    if (options.cliEnds === 'named') {
      // Only a session the CLI named can be resumed: one stopped before that ends as uncertain, whatever its preset.
      const [name = ''] = yield* sessionsOf(dirs.home)
      yield* KeeperClient.readSpool({ home: dirs.home, runId: name.slice(0, -'.json'.length) }).pipe(
        Effect.map(spool => Option.exists(spool, each => each.lines.some(line => line.text.includes('"subtype":"init"')))),
        Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: named => named }),
        Effect.timeout('10 seconds'),
      )
      yield* stopWarm(dirs.home)
    }
    if (options.cliEnds === 'unnamed') {
      // The CLI runs and holds the message at its start gate. Its keeper's spool is there and names no session, or this
      // test would not prove what it says.
      yield* claude.launched.pipe(Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: started => started.length > 0 }), Effect.timeout('10 seconds'))
      const [name = ''] = yield* sessionsOf(dirs.home)
      const spool = yield* KeeperClient.readSpool({ home: dirs.home, runId: name.slice(0, -'.json'.length) })
      if (Option.isNone(spool)) return assert.fail('the session has no spool to read')
      assert.isFalse(
        spool.value.lines.some(line => line.text.includes('"subtype":"init"')),
        'the CLI named its session before it ended',
      )
      yield* stopWarm(dirs.home)
    }
    yield* fs.writeFileString(gate, '')
    yield* session(
      server,
      Effect.gen(function* () {
        const kernel = yield* Kernel
        yield* kernel.invoke(runsResume, { runId: cut.runId })
        yield* options.after({ threadId: cut.threadId, resumed: yield* waitRun(cut.runId), launched: claude.launched })
      }),
    )
  })

const encoded = (operation: string, input: typeof Schema.Json.Type) => Effect.flatMap(Effect.service(Kernel), kernel => kernel.invokeEncoded(operation, input))

const answersTo = (threadId: string, text: string) => Effect.map(messagesOf(threadId), messages => textOf(messages).split(`echo: ${text}`).length - 1)

describe('a held turn a restart cut, its preset edited meanwhile', () => {
  live(
    'ends in its session with its answer posted once, and the next turn starts under the new list',
    () =>
      acrossRestart({
        change: encoded('agentPresets.update', { id: 'mine', tools: { allow: ['fs.read', 'web.fetch'] } }),
        after: ({ threadId, resumed, launched }) =>
          Effect.gen(function* () {
            assert.strictEqual(resumed.state, 'completed', resumed.reason ?? '')
            assert.strictEqual(yield* answersTo(threadId, 'before the restart'), 1, 'the answer was posted once')
            assert.lengthOf(yield* launched, 1, 'the turn ended in the session it was in')

            yield* say(threadId, 'after the restart')
            const next = yield* run({ threadId })
            assert.strictEqual(next.state, 'completed', next.reason ?? '')
            assert.strictEqual(yield* answersTo(threadId, 'after the restart'), 1)
            const started = yield* launched
            assert.lengthOf(started, 2, 'the next turn left the session of the old list')
            assert.notInclude(started[0]?.tools ?? '', 'WebFetch')
            assert.include(started[1]?.tools ?? '', 'WebFetch')
          }),
      }),
    spawns(2),
  )

  live(
    'ends normally when the preset was deleted, and the next turn is refused',
    () =>
      acrossRestart({
        change: encoded('agentPresets.remove', { id: 'mine', confirm: true }),
        after: ({ threadId, resumed, launched }) =>
          Effect.gen(function* () {
            assert.strictEqual(resumed.state, 'completed', resumed.reason ?? '')
            assert.strictEqual(yield* answersTo(threadId, 'before the restart'), 1, 'the answer was posted once')

            yield* say(threadId, 'after the restart')
            const next = yield* run({ threadId })
            assert.strictEqual(next.state, 'failed')
            assert.include(next.reason ?? '', 'agent preset mine does not exist')
            assert.lengthOf(yield* launched, 1, 'no CLI started without the list')
          }),
      }),
    spawns(1),
  )

  live(
    'starts no CLI without a list when its session ended too and the preset was deleted',
    () =>
      acrossRestart({
        change: encoded('agentPresets.remove', { id: 'mine', confirm: true }),
        cliEnds: 'named',
        after: ({ resumed, launched }) =>
          Effect.gen(function* () {
            assert.strictEqual(resumed.state, 'failed')
            assert.include(resumed.reason ?? '', 'agent preset mine does not exist')
            assert.lengthOf(yield* launched, 1)
          }),
      }),
    spawns(1),
  )

  live(
    'says that its delivery is uncertain and that its preset is missing when its CLI ended before it named its session',
    () =>
      acrossRestart({
        change: encoded('agentPresets.remove', { id: 'mine', confirm: true }),
        cliEnds: 'unnamed',
        after: ({ resumed, launched }) =>
          Effect.gen(function* () {
            assert.strictEqual(resumed.state, 'failed')
            assert.include(resumed.reason ?? '', 'delivery uncertain')
            assert.include(resumed.reason ?? '', 'agent preset mine does not exist')
            assert.include(resumed.reason ?? '', 'notre presets set', 'the one next step is the one that repairs the preset')
            assert.lengthOf(yield* launched, 1, 'no CLI started again')
          }),
      }),
    spawns(1),
  )
})

describe('a preset’s tool list on a wrapped CLI', () => {
  live(
    'holds its first, steered, retried and resumed turns, leaves a child thread its own, and refuses a CLI that cannot hold it',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const claude = yield* warmClaude(dirs)
        const home = dirs.home
        yield* Effect.addFinalizer(() => stopWarm(home).pipe(Effect.orDie))
        const gateway = McpGatewayServers.for({ home, host: { execPath: '/opt/notre/bin/notre', script: undefined }, shellHook: false })
        yield* session(
          {
            ...dirs,
            mode: 'both',
            keepers: true,
            tools: true,
            claudeBinary: claude.binary,
            mcpGateway: gateway,
            runtimeOptions: { claudeSessions: true },
            agentLoop: {
              agents: [
                { id: 'limited', preset: 'reviewer' },
                { id: 'rules-a', preset: 'executor' },
                { id: 'rules-b', preset: 'designer' },
              ],
            },
            plugins: [serviceOnlyPresetRead],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const held = yield* kernel.invoke(threadsCreate, { title: 'held' })
            yield* say(held.id, 'first')
            yield* setPreset(held.id, 'reviewer')
            const first = yield* run({ threadId: held.id })
            assert.strictEqual(first.state, 'completed', first.reason ?? '')

            let started = yield* claude.launched
            assert.lengthOf(started, 1)
            assert.strictEqual(started[0]?.tools, reviewer)
            assert.strictEqual(started[0]?.toolsCount, 1)
            assert.notInclude(started[0]?.args, 'NOTRE_PRESET_ID', 'a thread preset is read by the MCP server from the thread id')
            assert.strictEqual(started[0]?.thread, held.id)

            // A child thread with no preset starts without a list, even under a held parent.
            const plain = yield* kernel.invoke(threadsCreate, { title: 'helper' })
            yield* kernel.invoke(threadsLink, { threadId: plain.id, parentId: held.id, kind: 'delegation' })
            yield* say(plain.id, 'helper work')
            const helper = yield* run({ threadId: plain.id })
            assert.strictEqual(helper.state, 'completed', helper.reason ?? '')
            started = yield* claude.launched
            assert.lengthOf(started, 2)
            assert.isUndefined(started[1]?.tools, 'the helper runs with every tool its own thread allows')
            assert.strictEqual(started[1]?.thread, plain.id)
            const records = yield* Effect.forEach(yield* sessionsOf(home), name => KeeperClient.find({ home, runId: name.slice(0, -'.json'.length) }))
            const helperRecord = records.flatMap(record => (Option.isSome(record) && record.value.threadId === plain.id ? [record.value] : []))[0]
            assert.isDefined(helperRecord)
            assert.isUndefined(helperRecord?.presetSignature, 'a turn with no preset records nothing')

            // A child thread with another preset gets its own list, not its parent's.
            const other = yield* kernel.invoke(threadsCreate, { title: 'coordinator helper' })
            yield* kernel.invoke(threadsLink, { threadId: other.id, parentId: held.id, kind: 'delegation' })
            yield* say(other.id, 'other work')
            yield* setPreset(other.id, 'coordinator')
            const coordinated = yield* run({ threadId: other.id })
            assert.strictEqual(coordinated.state, 'completed', coordinated.reason ?? '')
            started = yield* claude.launched
            assert.lengthOf(started, 3)
            assert.strictEqual(started[2]?.tools, coordinator)
            assert.strictEqual(started[2]?.thread, other.id)

            // A profile that names a preset passes it to the MCP gateway as NOTRE_PRESET_ID.
            const profiled = yield* kernel.invoke(threadsCreate, { title: 'profiled' })
            yield* say(profiled.id, 'by profile')
            const viaProfile = yield* run({ threadId: profiled.id, profile: 'limited' })
            assert.strictEqual(viaProfile.state, 'completed', viaProfile.reason ?? '')
            started = yield* claude.launched
            assert.lengthOf(started, 4)
            assert.strictEqual(started[3]?.tools, reviewer)
            assert.include(started[3]?.args, '"NOTRE_PRESET_ID":"reviewer"')
            assert.strictEqual(started[3]?.thread, profiled.id)

            // A rules-only preset change on the agent replaces the warm session too: the gateway env carries its id.
            const rules = yield* kernel.invoke(threadsCreate, { title: 'rules only' })
            yield* say(rules.id, 'rules a')
            const rulesA = yield* run({ threadId: rules.id, profile: 'rules-a' })
            assert.strictEqual(rulesA.state, 'completed', rulesA.reason ?? '')
            started = yield* claude.launched
            assert.lengthOf(started, 5)
            assert.isUndefined(started[4]?.tools)
            assert.include(started[4]?.args, '"NOTRE_PRESET_ID":"executor"')
            yield* say(rules.id, 'rules b')
            const rulesB = yield* run({ threadId: rules.id, profile: 'rules-b' })
            assert.strictEqual(rulesB.state, 'completed', rulesB.reason ?? '')
            started = yield* claude.launched
            assert.lengthOf(started, 6)
            assert.isUndefined(started[5]?.tools)
            assert.include(started[5]?.args, '"NOTRE_PRESET_ID":"designer"')
            assert.strictEqual(started[5]?.thread, rules.id)

            // A steer after the turn ended: the thread's new preset is resolved again, and the live session of the old
            // list is not reused.
            yield* setPreset(held.id, 'coordinator')
            const steered = yield* kernel.invoke(agentSteer, { runId: first.runId, text: 'steered after the end', mode: 'next-step' })
            assert.strictEqual(steered.delivered, 'new-run')
            const steeredRun = yield* waitRun(steered.runId)
            assert.strictEqual(steeredRun.state, 'completed', steeredRun.reason ?? '')
            started = yield* claude.launched
            assert.lengthOf(started, 7)
            assert.strictEqual(started[6]?.tools, coordinator)
            assert.strictEqual(started[6]?.thread, held.id)

            // A retry resolves the preset again and leaves a warm session of another list behind.
            yield* setPreset(held.id, 'reviewer')
            const retried = yield* run({ threadId: held.id, retry: true })
            assert.strictEqual(retried.state, 'completed', retried.reason ?? '')
            started = yield* claude.launched
            assert.lengthOf(started, 8)
            assert.strictEqual(started[7]?.tools, reviewer)
            assert.strictEqual(started[7]?.thread, held.id)

            // A turn resumed after its warm CLI is gone starts a new CLI with the list and resumes the session.
            yield* stopWarm(home)
            yield* say(held.id, 'after restart')
            const resumed = yield* run({ threadId: held.id })
            assert.strictEqual(resumed.state, 'completed', resumed.reason ?? '')
            started = yield* claude.launched
            assert.lengthOf(started, 9)
            assert.strictEqual(started[8]?.tools, reviewer)
            assert.include(started[8]?.args ?? '', '--resume warm-1')
            assert.strictEqual(started[8]?.thread, held.id)

            // A CLI that cannot hold a list is refused before anything starts.
            const denied = yield* kernel.invoke(threadsCreate, { title: 'codex held' })
            yield* say(denied.id, 'ping')
            yield* setPreset(denied.id, 'reviewer')
            const refused = yield* run({ threadId: denied.id, agent: 'codex' })
            assert.strictEqual(refused.state, 'failed')
            assert.include(refused.reason ?? '', 'preset reviewer')
            assert.include(refused.reason ?? '', 'codex cannot be kept to its tool list')
            assert.include(refused.reason ?? '', 'so the turn was not started')
            assert.lengthOf(yield* claude.launched, 9, 'no Claude started for the refused Codex turn')
          }),
        )
      }),
    spawns(9),
  )

  live(
    'a steer into the live held session starts no second process, and a wake after the preset changed does not keep the old list',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const gate = path.join(path.dirname(dirs.home), 'turn-gate')
        const tasks = path.join(path.dirname(dirs.home), 'tasks')
        const claude = yield* warmClaude(dirs, { FAKE_WARM_GATE: gate, FAKE_WARM_TASK_GATE: tasks })
        const home = dirs.home
        yield* Effect.addFinalizer(() => stopWarm(home).pipe(Effect.orDie))
        const gateway = McpGatewayServers.for({ home, host: { execPath: '/opt/notre/bin/notre', script: undefined }, shellHook: false })
        yield* session(
          {
            ...dirs,
            mode: 'claude',
            keepers: true,
            tools: true,
            claudeBinary: claude.binary,
            mcpGateway: gateway,
            runtimeOptions: { claudeSessions: true },
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = (yield* kernel.invoke(threadsCreate, { title: 'live steer' })).id
            yield* say(thread, 'steer me')
            yield* setPreset(thread, 'reviewer')
            const started = yield* kernel.invoke(agentRun, { threadId: thread, agent: 'claude-code' })
            yield* Effect.sync(() => ClaudeSessions.turnOf(started.runId) !== undefined).pipe(
              Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: live => live }),
              Effect.timeout('15 seconds'),
            )
            const steered = yield* kernel.invoke(agentSteer, { runId: started.runId, text: 'steer live', mode: 'next-step' })
            assert.notStrictEqual(steered.delivered, 'new-run')
            yield* fs.writeFileString(gate, '')
            const done = yield* waitRun(started.runId)
            assert.strictEqual(done.state, 'completed', done.reason ?? '')
            const launched = yield* claude.launched
            assert.lengthOf(launched, 1, 'the live steer went into the held session, not a second CLI')
            assert.strictEqual(launched[0]?.tools, reviewer)

            yield* say(thread, 'BACKGROUND report')
            const armed = yield* run({ threadId: thread })
            assert.strictEqual(armed.state, 'completed', armed.reason ?? '')
            yield* setPreset(thread, 'coordinator')
            yield* fs.writeFileString(tasks, '')
            const wake = yield* Effect.suspend(() => kernel.invoke(runsList, { kind: 'agent.external.claude-code', threadId: thread, limit: 50 })).pipe(
              Effect.repeat({
                schedule: Schedule.spaced('50 millis'),
                until: runs => runs.some(entry => entry.runId.startsWith('wake-') && entry.state !== 'running' && entry.state !== 'queued'),
              }),
              Effect.timeout('15 seconds'),
            )
            const woken = wake.find(entry => entry.runId.startsWith('wake-'))
            assert.isDefined(woken)
            assert.lengthOf(yield* claude.launched, 1, 'the wake did not run a CLI under the old list')
            assert.include(woken?.reason ?? '', "this thread's agent or tool list changed")
          }),
        )
      }),
    spawns(3),
  )
})
