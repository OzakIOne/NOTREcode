import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentEvents } from '@maocode/agent-loop/contracts'
import { Host } from '@maocode/host'
import { connect } from '@maocode/transport/client'
import { Deferred, Effect, FileSystem, Option, Path, Ref, Schedule, Schema, type Scope, Stream } from 'effect'
import { Socket } from 'effect/socket'
import { Lock, runMao as mao, servedBundle, startOwnedServe } from '../../web/test/served-app.ts'
import { publishDist } from '../dist-swap.ts'

/**
 * VISION 7.20: restarting `mao serve` interrupts nothing (plans/03-harness.md "Zero-downtime `mao serve` restart").
 *
 * A real bundle serves a scratch home on an ephemeral port. A scripted turn runs a shell tool that blocks on a gate file,
 * so the turn is in flight when `mao serve restart` hands the port to a new server. A page-like client follows the
 * thread's `agent.events` over the WebSocket the whole time: the old server's listener closes under it, it reconnects to
 * the same address and resumes from its cursor. The gate opens only after the takeover, so the turn finishes in the old,
 * draining server; its events reach the client through the new one. Every server is owned by the test's stdin pipe
 * (`MAOCODE_TEST_OWNER_PIPE`), the successor included, so closing it leaves no process.
 *
 * Rollback: the same restart with a successor that is killed (SIGKILL, no finalizer) once the lock names it, during its
 * boot, or once the home's record names it, just after it bound. The old server takes the port back, the lock and the
 * record name it again, the turn finishes there with no event lost or repeated, and it starts new work again.
 */

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

const Restarted = Schema.fromJsonString(Schema.Struct({ previousPid: Schema.Int, nextPid: Schema.Int, url: Schema.String, log: Schema.String }))
const Created = Schema.Struct({ id: Schema.String })
const Started = Schema.Struct({ runId: Schema.String })
const Served = Schema.fromJsonString(Schema.Struct({ pid: Schema.Int, url: Schema.String }))

/** A scratch installation: its home, a project to serve from, the turn's gate files and the script that uses them. */
const scratchHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-takeover-' })
  const home = path.join(root, 'home')
  const project = path.join(root, 'project')
  yield* fs.makeDirectory(home, { recursive: true })
  yield* fs.makeDirectory(project, { recursive: true })
  // A shell tool runs without asking, so the turn reaches the gate on its own.
  yield* fs.writeFileString(path.join(home, 'config.json'), JSON.stringify({ approvals: { mode: 'full-access' } }))
  const started = path.join(root, 'started')
  const gate = path.join(root, 'gate')
  const script = path.join(root, 'turns.json')
  yield* fs.writeFileString(
    script,
    JSON.stringify([
      {
        match: 'across the restart',
        text: ['Waiting for the gate.'],
        toolCalls: [{ name: 'shell_run', params: { command: `touch ${started}; while [ ! -e ${gate} ]; do sleep 0.05; done; echo gate-open` } }],
      },
      { match: 'across the restart', text: ['Finished after the handoff.'] },
    ]),
  )
  // The crash a rollback test asks for: a preload every `mao serve` of this home loads, which kills only a successor
  // (`--takeover`) once the file it watches names that successor's pid. It reads `crash` at start, so a later restart
  // with the file gone is an ordinary one.
  const crash = path.join(root, 'crash')
  const preload = path.join(root, 'crash-successor.cjs')
  const watched = { boot: path.join(home, 'servers', 'serve.lock'), bound: path.join(home, 'servers', 'served.json') }
  yield* fs.writeFileString(
    preload,
    [
      "const fs = require('fs')",
      `const mode = fs.existsSync(${JSON.stringify(crash)}) ? fs.readFileSync(${JSON.stringify(crash)}, 'utf8').trim() : ''`,
      `const watched = ${JSON.stringify(watched)}[mode]`,
      "if (process.argv.includes('--takeover') && watched !== undefined) {",
      '  const timer = setInterval(() => {',
      '    try {',
      "      if (JSON.parse(fs.readFileSync(watched, 'utf8')).pid === process.pid) process.kill(process.pid, 'SIGKILL')",
      '    } catch {}',
      '  }, 5)',
      '  timer.unref()',
      '}',
      '',
    ].join('\n'),
  )
  return { root, home, project, started, gate, script, crash, preload }
})

/** One operation over HTTP with the owner token `mao serve` minted into the home. */
const invoke = (options: { readonly url: string; readonly token: string; readonly id: string; readonly input: Schema.Json }) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise(() =>
      fetch(`${options.url}/invoke/${options.id}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${options.token}`, 'content-type': 'application/json' },
        body: JSON.stringify(options.input),
      }),
    )
    const body = yield* Effect.tryPromise(() => response.text())
    if (response.status !== 200) return yield* Effect.die(new Error(`${options.id} answered ${response.status}: ${body}`))
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(body)
  })

/** Waits on a fact another process makes true, reading it every 50 ms, for at most `within`. */
const eventually = <E, R>(fact: Effect.Effect<boolean, E, R>, within: `${number} seconds`, what: string) =>
  fact.pipe(
    Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: done => done }),
    Effect.timeoutOption(within),
    Effect.flatMap(Option.match({ onNone: () => Effect.die(new Error(`timed out waiting for ${what}`)), onSome: () => Effect.void })),
  )

type Delivery = { readonly cursor: number; readonly tag: string }

/**
 * Serves `bundle`, starts the gated turn, restarts the server while the turn waits, opens the gate, and checks what the
 * restart must keep: the turn finishes, the followed stream lost and repeated nothing, and both servers end with the pipe.
 */
const restartAcrossATurn = (options: {
  readonly bundle: string
  readonly beforeRestart?: Effect.Effect<void, unknown, FileSystem.FileSystem | Path.Path>
  /** The successor dies `boot`: once it renamed the lock, or `bound`: once it recorded the address it took. */
  readonly crash?: 'boot' | 'bound'
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const host = yield* Host
    const dirs = yield* scratchHome
    const env = {
      MAOCODE_SCRIPTED_MODEL: dirs.script,
      MAOCODE_SHARED_SERVER: 'off',
      MAOCODE_SERVE_DRAIN_MS: '120000',
      // Long enough for a successor that dies just after it bound, short enough that a kept one is trusted soon.
      MAOCODE_SERVE_PROBATION_MS: '5000',
      // The crash preload, for a rollback proof; empty options otherwise.
      NODE_OPTIONS: options.crash === undefined ? '' : `--require ${dirs.preload}`,
    }
    const served = yield* startOwnedServe({
      bundle: options.bundle,
      home: dirs.home,
      cwd: dirs.project,
      env,
    })
    const oldPid = served.pid
    const token = (yield* fs.readFileString(path.join(dirs.home, 'secrets', 'SERVER_OWNER'))).trim()
    const call = (id: string, input: Schema.Json) => invoke({ url: served.url, token, id, input })

    const thread = yield* Effect.flatMap(call('threads.create', { title: 'restart under a turn' }), Schema.decodeUnknownEffect(Created))
    // The page's follower: one connection that reconnects on its own and resumes `agent.events` from its cursor.
    const client = yield* connect(served.url.replace(/^http/u, 'ws'), { token }).pipe(Effect.provide(Socket.layerWebSocketConstructorGlobal))
    const seen = yield* Ref.make<ReadonlyArray<Delivery>>([])
    const finished = yield* Deferred.make<void>()
    yield* client.stream(agentEvents, { threadId: thread.id }).pipe(
      Stream.runForEach(output =>
        output._tag === 'Lagged'
          ? Ref.update(seen, all => [...all, { cursor: -1, tag: 'Lagged' }])
          : Ref.update(seen, all => [...all, { cursor: output.cursor, tag: output.event._tag }]).pipe(
              Effect.andThen(output.event._tag === 'TurnFinished' ? Deferred.succeed(finished, undefined) : Effect.void),
            ),
      ),
      Effect.forkScoped,
    )

    yield* call('messages.send', { thread: thread.id, parts: [{ _tag: 'Text', text: 'Keep working across the restart.' }] })
    const run = yield* Effect.flatMap(call('agent.run', { threadId: thread.id }), Schema.decodeUnknownEffect(Started))
    yield* eventually(fs.exists(dirs.started), '60 seconds', 'the turn to reach its gate')

    if (options.beforeRestart !== undefined) yield* options.beforeRestart
    if (options.crash !== undefined) yield* fs.writeFileString(dirs.crash, options.crash)
    const restarted = yield* mao({ bundle: options.bundle, home: dirs.home, cwd: dirs.project, args: ['serve', 'restart', '--json'] })
    const recordedPid = Effect.map(fs.readFileString(path.join(dirs.home, 'servers', 'served.json')), text => Schema.decodeUnknownSync(Served)(text).pid)
    const lockPid = Effect.map(fs.readFileString(path.join(dirs.home, 'servers', 'serve.lock')), text => Schema.decodeUnknownSync(Lock)(text).pid)
    const receipt =
      options.crash === undefined
        ? Schema.decodeUnknownSync(Restarted)(restarted.stdout.trim().split('\n').at(-1) ?? '')
        : { previousPid: oldPid, nextPid: -1, url: served.url, log: path.join(dirs.home, 'logs', 'serve.log') }
    if (options.crash === undefined) {
      assert.strictEqual(restarted.code, 0, `mao serve restart: ${restarted.stderr}${restarted.stdout}`)
      assert.strictEqual(receipt.previousPid, oldPid, 'the server that answered is the one the test started')
      assert.strictEqual(receipt.url, served.url, 'the new server serves the same address')
      assert.strictEqual(yield* recordedPid, receipt.nextPid, 'the home records the new server')
    } else {
      // Rolled back: the old server holds the lock, the record and the address again, whichever crash it was.
      yield* eventually(
        Effect.all([lockPid, recordedPid]).pipe(
          Effect.map(([lock, record]) => lock === oldPid && record === oldPid),
          Effect.orElseSucceed(() => false),
        ),
        '30 seconds',
        `the old server to take the home back after a successor crash at ${options.crash}\n${restarted.stderr}`,
      )
      yield* eventually(
        Effect.tryPromise(() => fetch(`${served.url}/health`)).pipe(
          Effect.map(response => response.status === 200),
          Effect.orElseSucceed(() => false),
        ),
        '30 seconds',
        'the address to answer again',
      )
    }
    assert.isTrue(yield* host.isAlive(oldPid), 'the old server still drains the turn it drives')

    yield* fs.writeFileString(dirs.gate, '')
    const done = yield* Deferred.await(finished).pipe(Effect.timeoutOption('60 seconds'))
    if (Option.isNone(done)) {
      // What a failure needs to be read: who is alive, what the run says, what the follower got and what the successor printed.
      const run_ = yield* call('runs.get', { runId: run.runId }).pipe(Effect.orElseSucceed(() => 'runs.get failed'))
      const log = yield* fs.readFileString(receipt.log).pipe(Effect.orElseSucceed(() => '(no successor log)'))
      return yield* Effect.die(
        new Error(
          [
            'the turn did not finish after the handoff',
            `old alive: ${String(yield* host.isAlive(oldPid))}, new alive: ${String(yield* host.isAlive(receipt.nextPid))}`,
            `received: ${JSON.stringify(yield* Ref.get(seen))}`,
            `old server stderr:\n${(yield* served.stderr).slice(-4_000)}`,
            `run: ${JSON.stringify(run_).slice(0, 2_000)}`,
            `successor log:\n${log.slice(-4_000)}`,
          ].join('\n'),
        ),
      )
    }
    const state = yield* call('runs.get', { runId: run.runId })
    assert.include(JSON.stringify(state), '"completed"', 'the run ended completed, not interrupted')
    if (options.crash === undefined) {
      yield* eventually(
        Effect.map(host.isAlive(oldPid), alive => !alive),
        '30 seconds',
        'the old server to exit once its turn finished',
      )
      assert.isTrue(yield* host.isAlive(receipt.nextPid), 'the new server keeps serving after the old one left')
    } else {
      assert.isTrue(yield* host.isAlive(oldPid), 'the old server serves on after the rollback')
      // It starts work again: a handed-off server refuses `runs.start`, a rolled-back one takes it.
      yield* call('messages.send', { thread: thread.id, parts: [{ _tag: 'Text', text: 'After the rollback.' }] })
      yield* call('agent.run', { threadId: thread.id })
    }

    // No event lost or repeated: what the follower received across the reconnect is exactly what a fresh reader replays.
    const received = yield* Ref.get(seen)
    assert.notInclude(
      received.map(each => each.tag),
      'Lagged',
      'the follower never fell behind',
    )
    const cursors = received.map(each => each.cursor)
    assert.deepStrictEqual(
      cursors,
      [...new Set(cursors)].sort((a, b) => a - b),
      'cursors only grow: nothing was delivered twice',
    )
    const replay = yield* client.stream(agentEvents, { threadId: thread.id, after: 0 }).pipe(
      Stream.takeUntil(output => output._tag === 'Delivery' && output.event._tag === 'TurnFinished'),
      Stream.runCollect,
      Effect.timeoutOption('30 seconds'),
    )
    assert.isTrue(Option.isSome(replay), 'the new server replays the thread from the shared bus')
    const replayed = Option.getOrElse(replay, () => []).flatMap(output => (output._tag === 'Delivery' ? [output.cursor] : []))
    assert.deepStrictEqual(
      cursors.filter(cursor => cursor >= (replayed[0] ?? 0)),
      replayed.filter(cursor => cursor >= (cursors[0] ?? 0)),
      'the follower saw every event of the turn once',
    )

    // Nothing outlives its owner: closing the pipe ends the successor too.
    yield* served.closeOwnerPipe
    const last = options.crash === undefined ? receipt.nextPid : oldPid
    yield* eventually(
      Effect.map(host.isAlive(last), alive => !alive),
      '30 seconds',
      'the serving server to exit with the pipe',
    )
  })

/**
 * A Claude Code turn through a fake `claude` on PATH that stops after its first answer until a gate file exists
 * (`FAKE_CLI_GATE`, plugins/agent-runtimes/test/fixtures/fake-cli.mjs). The agent runtimes run it under a keeper, so a
 * restart hands the turn to the new server: the old one exits without waiting for the gate, the new one re-attaches to
 * the keeper, and the turn finishes there with every answer posted once.
 */
const restartAcrossACliTurn = (options: { readonly bundle: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const host = yield* Host
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-keeper-' })
    const home = path.join(root, 'home')
    const project = path.join(root, 'project')
    const bin = path.join(root, 'bin')
    const gate = path.join(root, 'gate')
    yield* Effect.forEach([home, project, bin], directory => fs.makeDirectory(directory, { recursive: true }), { discard: true })
    const fake = yield* path.fromFileUrl(new URL('../../../plugins/agent-runtimes/test/fixtures/fake-cli.mjs', import.meta.url))
    const shim = path.join(bin, 'claude')
    yield* fs.writeFileString(shim, `#!/bin/sh\nFAKE_CLI_GATE='${gate}'\nexport FAKE_CLI_GATE\nexec '${host.execPath}' '${fake}' "$@"\n`)
    yield* fs.chmod(shim, 0o755)
    yield* fs.writeFileString(
      path.join(home, 'config.json'),
      JSON.stringify({ approvals: { mode: 'full-access' }, plugins: { builtin: { 'agent-runtimes': { enabled: true, config: { mcpGateway: false } } } } }),
    )
    const served = yield* startOwnedServe({
      bundle: options.bundle,
      home,
      cwd: project,
      env: {
        MAOCODE_SHARED_SERVER: 'off',
        MAOCODE_SERVE_DRAIN_MS: '120000',
        MAOCODE_SERVE_PROBATION_MS: '5000',
        PATH: `${bin}:${globalThis.process?.env.PATH ?? ''}`,
      },
    })
    const oldPid = served.pid
    const token = (yield* fs.readFileString(path.join(home, 'secrets', 'SERVER_OWNER'))).trim()
    const call = (id: string, input: Schema.Json) => invoke({ url: served.url, token, id, input })

    const thread = yield* Effect.flatMap(call('threads.create', { title: 'a CLI turn across the restart' }), Schema.decodeUnknownEffect(Created))
    const client = yield* connect(served.url.replace(/^http/u, 'ws'), { token }).pipe(Effect.provide(Socket.layerWebSocketConstructorGlobal))
    const seen = yield* Ref.make<ReadonlyArray<Delivery>>([])
    const finished = yield* Deferred.make<void>()
    yield* client.stream(agentEvents, { threadId: thread.id }).pipe(
      Stream.runForEach(output =>
        output._tag === 'Lagged'
          ? Ref.update(seen, all => [...all, { cursor: -1, tag: 'Lagged' }])
          : Ref.update(seen, all => [...all, { cursor: output.cursor, tag: output.event._tag }]).pipe(
              Effect.andThen(output.event._tag === 'TurnFinished' ? Deferred.succeed(finished, undefined) : Effect.void),
            ),
      ),
      Effect.forkScoped,
    )

    yield* call('messages.send', { thread: thread.id, parts: [{ _tag: 'Text', text: 'Keep the CLI working across the restart.' }] })
    const run = yield* Effect.flatMap(call('agent.run', { threadId: thread.id, agent: 'claude-code' }), Schema.decodeUnknownEffect(Started))
    yield* eventually(fs.exists(`${gate}.started`), '60 seconds', 'the CLI to stop at its gate')
    const cliPid = Number((yield* fs.readFileString(`${gate}.started`)).trim())

    const restarted = yield* mao({ bundle: options.bundle, home, cwd: project, args: ['serve', 'restart', '--json'] })
    assert.strictEqual(restarted.code, 0, `mao serve restart: ${restarted.stderr}${restarted.stdout}`)
    const receipt = Schema.decodeUnknownSync(Restarted)(restarted.stdout.trim().split('\n').at(-1) ?? '')
    // The point of the keeper: the old server leaves while the CLI turn is still mid-way, instead of draining it (once its
    // successor lived through the 5 s probation this test sets).
    yield* eventually(
      Effect.map(host.isAlive(oldPid), alive => !alive),
      '30 seconds',
      'the old server to exit while its CLI turn still waits at the gate',
    )
    assert.isTrue(yield* host.isAlive(cliPid), 'the CLI kept running: its keeper owns it, not the server that left')
    assert.isFalse(yield* fs.exists(gate), 'the gate is still closed: the old server did not wait for the turn')

    yield* fs.writeFileString(gate, '')
    const done = yield* Deferred.await(finished).pipe(Effect.timeoutOption('60 seconds'))
    if (Option.isNone(done)) {
      const run_ = yield* call('runs.get', { runId: run.runId }).pipe(Effect.orElseSucceed(() => 'runs.get failed'))
      const log = yield* fs.readFileString(receipt.log).pipe(Effect.orElseSucceed(() => '(no successor log)'))
      return yield* Effect.die(
        new Error(
          [
            'the CLI turn did not finish on the new server',
            `recover now: ${JSON.stringify(yield* call('runs.recover', {}).pipe(Effect.orElseSucceed(() => 'runs.recover failed'))).slice(0, 2_000)}`,
            `keepers: ${JSON.stringify(yield* fs.readDirectory(path.join(home, 'agent-runtimes', 'keepers')).pipe(Effect.orElseSucceed(() => [])))}`,
            `received: ${JSON.stringify(yield* Ref.get(seen))}`,
            `old server stderr:\n${(yield* served.stderr).slice(-4_000)}`,
            `run: ${JSON.stringify(run_).slice(0, 2_000)}`,
            `successor log:\n${log.slice(-6_000)}`,
          ].join('\n'),
        ),
      )
    }
    const state = yield* call('runs.get', { runId: run.runId })
    assert.include(JSON.stringify(state), '"completed"', 'the run ended completed on the new server')

    // Every answer of the turn is in the thread once: the lines the old server posted were replayed, not posted again.
    const page = JSON.stringify(yield* call('messages.list', { thread: thread.id, limit: 500 }))
    const count = (text: string) => page.split(text).length - 1
    assert.strictEqual(count('prompt:'), 1, 'the answer the old server posted before the restart is in the thread once')
    assert.strictEqual(count('"text":"done"'), 1, 'the answer the new server posted after re-attaching is in the thread once')
    const cursors = (yield* Ref.get(seen)).map(each => each.cursor)
    assert.notInclude(cursors, -1, 'the follower never fell behind')
    assert.deepStrictEqual(
      cursors,
      [...new Set(cursors)].sort((a, b) => a - b),
      'cursors only grow: nothing was delivered twice',
    )

    // Nothing outlives its owner: the keeper went with its CLI, and the new server goes with the pipe.
    yield* eventually(
      Effect.map(host.isAlive(cliPid), alive => !alive),
      '30 seconds',
      'the CLI to end with its turn',
    )
    const keepers = path.join(home, 'agent-runtimes', 'keepers')
    yield* eventually(
      Effect.map(fs.readDirectory(keepers).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => [])), names => names.length === 0),
      '30 seconds',
      'the keeper to exit and remove its record',
    )
    yield* served.closeOwnerPipe
    yield* eventually(
      Effect.map(host.isAlive(receipt.nextPid), alive => !alive),
      '30 seconds',
      'the new server to exit with the pipe',
    )
  })

/**
 * An asking Claude Code turn (`--permission-prompt-tool stdio`) runs without a keeper (`keeperFor` in
 * plugins/agent-runtimes/src/turn.ts): its CLI waits on the server's stdin for the answer. Parked on a Write approval, it
 * stays with the old server through a restart; the approval given to the new one is recorded in the journal the old one
 * drives the run from, so the turn runs once, the approval is applied once, and the CLI child is never killed
 * (plans/work/true-hmr.md R8).
 */
const restartAcrossAnAskingCliTurn = (options: { readonly bundle: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const host = yield* Host
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-asking-' })
    const home = path.join(root, 'home')
    const project = path.join(root, 'project')
    const bin = path.join(root, 'bin')
    const cliPidFile = path.join(root, 'cli.pid')
    yield* Effect.forEach([home, project, bin], directory => fs.makeDirectory(directory, { recursive: true }), { discard: true })
    const fake = yield* path.fromFileUrl(new URL('../../../plugins/agent-runtimes/test/fixtures/fake-cli.mjs', import.meta.url))
    const shim = path.join(bin, 'claude')
    yield* fs.writeFileString(shim, `#!/bin/sh\necho $$ > '${cliPidFile}'\nexec '${host.execPath}' '${fake}' "$@"\n`)
    yield* fs.chmod(shim, 0o755)
    yield* fs.writeFileString(
      path.join(home, 'config.json'),
      JSON.stringify({ approvals: { mode: 'ask' }, plugins: { builtin: { 'agent-runtimes': { enabled: true, config: { mcpGateway: false } } } } }),
    )
    const served = yield* startOwnedServe({
      bundle: options.bundle,
      home,
      cwd: project,
      env: {
        MAOCODE_SHARED_SERVER: 'off',
        MAOCODE_SERVE_DRAIN_MS: '120000',
        MAOCODE_SERVE_PROBATION_MS: '5000',
        PATH: `${bin}:${globalThis.process?.env.PATH ?? ''}`,
      },
    })
    const token = (yield* fs.readFileString(path.join(home, 'secrets', 'SERVER_OWNER'))).trim()
    const call = (id: string, input: Schema.Json) => invoke({ url: served.url, token, id, input })
    const state = (runId: string) => Effect.map(call('runs.get', { runId }), run => JSON.stringify(run))

    const thread = yield* Effect.flatMap(call('threads.create', { title: 'an asking CLI turn across the restart' }), Schema.decodeUnknownEffect(Created))
    yield* call('approvals.setMode', { level: 'thread', id: thread.id, mode: 'ask' })
    yield* call('messages.send', { thread: thread.id, parts: [{ _tag: 'Text', text: 'write hello across the restart' }] })
    const run = yield* Effect.flatMap(call('agent.run', { threadId: thread.id, agent: 'claude-code' }), Schema.decodeUnknownEffect(Started))
    const parked = yield* state(run.runId).pipe(
      Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: text => text.includes('"waitingApproval"') }),
      Effect.timeoutOption('60 seconds'),
    )
    if (Option.isNone(parked))
      return yield* Effect.die(
        new Error(
          `the CLI turn never parked on its Write approval: ${JSON.stringify(yield* call('approvals.getMode', { thread: thread.id }))} ${JSON.stringify(yield* call('messages.list', { thread: thread.id, limit: 50 })).slice(0, 3_000)}`,
        ),
      )
    const cliPid = Number((yield* fs.readFileString(cliPidFile)).trim())

    const restarted = yield* mao({ bundle: options.bundle, home, cwd: project, args: ['serve', 'restart', '--json'] })
    assert.strictEqual(restarted.code, 0, `mao serve restart: ${restarted.stderr}${restarted.stdout}`)
    const receipt = Schema.decodeUnknownSync(Restarted)(restarted.stdout.trim().split('\n').at(-1) ?? '')
    const recorded = Effect.map(fs.readFileString(path.join(home, 'servers', 'served.json')), text => Schema.decodeUnknownSync(Served)(text).pid)
    yield* eventually(
      Effect.map(recorded, pid => pid === receipt.nextPid).pipe(Effect.orElseSucceed(() => false)),
      '60 seconds',
      'the new server to serve the address',
    )
    assert.isTrue(yield* host.isAlive(cliPid), 'the asking CLI survived the takeover')

    // The person answers on the server that serves now.
    yield* call('runs.approve', { runId: run.runId })
    yield* eventually(
      Effect.map(state(run.runId), text => text.includes('"completed"')),
      '60 seconds',
      'the turn to complete after the approval',
    )
    const page = JSON.stringify(yield* call('messages.list', { thread: thread.id, limit: 500 }))
    assert.strictEqual(page.split('permission:allow').length - 1, 1, 'the approval was applied once')
    assert.strictEqual(page.split('"tool":"Write"').length - 1, 1, 'the turn ran once: its Write call is in the thread once')

    yield* served.closeOwnerPipe
    yield* eventually(
      Effect.map(host.isAlive(receipt.nextPid), alive => !alive),
      '30 seconds',
      'the new server to exit with the pipe',
    )
  })

/**
 * An asking Claude Code turn (`--permission-prompt-tool stdio`) runs without a keeper (`keeperFor` in
 * plugins/agent-runtimes/src/turn.ts): its CLI waits on the server's stdin for the answer. Parked on a Write approval, it
 * stays with the old server through a restart; the approval given to the new one is recorded in the journal the old one
 * drives the run from, so the turn runs once, the approval is applied once, and the CLI child is never killed
 * (plans/work/true-hmr.md R8).
 */
const restartAcrossAnAskingCliTurn = (options: { readonly bundle: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const host = yield* Host
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-asking-' })
    const home = path.join(root, 'home')
    const project = path.join(root, 'project')
    const bin = path.join(root, 'bin')
    const cliPidFile = path.join(root, 'cli.pid')
    yield* Effect.forEach([home, project, bin], directory => fs.makeDirectory(directory, { recursive: true }), { discard: true })
    const fake = yield* path.fromFileUrl(new URL('../../../plugins/agent-runtimes/test/fixtures/fake-cli.mjs', import.meta.url))
    const shim = path.join(bin, 'claude')
    yield* fs.writeFileString(shim, `#!/bin/sh\necho $$ > '${cliPidFile}'\nexec '${host.execPath}' '${fake}' "$@"\n`)
    yield* fs.chmod(shim, 0o755)
    yield* fs.writeFileString(
      path.join(home, 'config.json'),
      JSON.stringify({ approvals: { mode: 'ask' }, plugins: { builtin: { 'agent-runtimes': { enabled: true, config: { mcpGateway: false } } } } }),
    )
    const served = yield* startOwnedServe({
      bundle: options.bundle,
      home,
      cwd: project,
      env: {
        MAOCODE_SHARED_SERVER: 'off',
        MAOCODE_SERVE_DRAIN_MS: '120000',
        MAOCODE_SERVE_PROBATION_MS: '5000',
        PATH: `${bin}:${globalThis.process?.env.PATH ?? ''}`,
      },
    })
    const token = (yield* fs.readFileString(path.join(home, 'secrets', 'SERVER_OWNER'))).trim()
    const call = (id: string, input: Schema.Json) => invoke({ url: served.url, token, id, input })
    const state = (runId: string) => Effect.map(call('runs.get', { runId }), run => JSON.stringify(run))

    const thread = yield* Effect.flatMap(call('threads.create', { title: 'an asking CLI turn across the restart' }), Schema.decodeUnknownEffect(Created))
    yield* call('approvals.setMode', { level: 'thread', id: thread.id, mode: 'ask' })
    yield* call('messages.send', { thread: thread.id, parts: [{ _tag: 'Text', text: 'write hello across the restart' }] })
    const run = yield* Effect.flatMap(call('agent.run', { threadId: thread.id, agent: 'claude-code' }), Schema.decodeUnknownEffect(Started))
    const parked = yield* state(run.runId).pipe(
      Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: text => text.includes('"waitingApproval"') }),
      Effect.timeoutOption('60 seconds'),
    )
    if (Option.isNone(parked))
      return yield* Effect.die(
        new Error(
          `the CLI turn never parked on its Write approval: ${JSON.stringify(yield* call('approvals.getMode', { thread: thread.id }))} ${JSON.stringify(yield* call('messages.list', { thread: thread.id, limit: 50 })).slice(0, 3_000)}`,
        ),
      )
    const cliPid = Number((yield* fs.readFileString(cliPidFile)).trim())

    const restarted = yield* mao({ bundle: options.bundle, home, cwd: project, args: ['serve', 'restart', '--json'] })
    assert.strictEqual(restarted.code, 0, `mao serve restart: ${restarted.stderr}${restarted.stdout}`)
    const receipt = Schema.decodeUnknownSync(Restarted)(restarted.stdout.trim().split('\n').at(-1) ?? '')
    const recorded = Effect.map(fs.readFileString(path.join(home, 'servers', 'served.json')), text => Schema.decodeUnknownSync(Served)(text).pid)
    yield* eventually(
      Effect.map(recorded, pid => pid === receipt.nextPid).pipe(Effect.orElseSucceed(() => false)),
      '60 seconds',
      'the new server to serve the address',
    )
    assert.isTrue(yield* host.isAlive(cliPid), 'the asking CLI survived the takeover')

    // The person answers on the server that serves now.
    yield* call('runs.approve', { runId: run.runId })
    yield* eventually(
      Effect.map(state(run.runId), text => text.includes('"completed"')),
      '60 seconds',
      'the turn to complete after the approval',
    )
    const page = JSON.stringify(yield* call('messages.list', { thread: thread.id, limit: 500 }))
    assert.strictEqual(page.split('permission:allow').length - 1, 1, 'the approval was applied once')
    assert.strictEqual(page.split('"tool":"Write"').length - 1, 1, 'the turn ran once: its Write call is in the thread once')

    yield* served.closeOwnerPipe
    yield* eventually(
      Effect.map(host.isAlive(receipt.nextPid), alive => !alive),
      '30 seconds',
      'the new server to exit with the pipe',
    )
  })

describe('mao serve restart', () => {
  live(
    'hands the port to a new server: the turn in flight finishes, the followed stream resumes once, and no process is left',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        yield* restartAcrossATurn({ bundle: path.join(yield* servedBundle, 'mao.mjs') })
      }),
    // A bundle build on a cold run, two server boots and a turn: the served proofs' seven-minute budget.
    420_000,
  )

  live(
    "after mao-update's swap the restart starts the published build, and the old server keeps serving until it hands over",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const built = yield* servedBundle
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-takeover-dist-' })
        const dist = path.join(root, 'dist')
        yield* fs.copy(built, dist)
        // What `mao-update` does under a running server: build beside it into dist.next, then swap by rename.
        const swap = Effect.gen(function* () {
          yield* fs.copy(built, `${dist}.next`)
          yield* publishDist({ stage: `${dist}.next`, dist })
        })
        yield* restartAcrossATurn({ bundle: path.join(dist, 'mao.mjs'), beforeRestart: swap })
      }),
    420_000,
  )

  live(
    'hands a Claude Code turn to the new server through its keeper: the old server exits at once, the turn finishes once',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        yield* restartAcrossACliTurn({ bundle: path.join(yield* servedBundle, 'mao.mjs') })
      }),
    // A bundle build on a cold run, two server boots and a CLI turn: the served proofs' seven-minute budget.
    420_000,
  )

  live(
    'keeps an asking Claude Code turn parked on an approval: approved on the new server, it runs once and its CLI is never killed',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        yield* restartAcrossAnAskingCliTurn({ bundle: path.join(yield* servedBundle, 'mao.mjs') })
      }),
    // A bundle build on a cold run, two server boots and a CLI turn: the served proofs' seven-minute budget.
    420_000,
  )

  live(
    'keeps an asking Claude Code turn parked on an approval: approved on the new server, it runs once and its CLI is never killed',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        yield* restartAcrossAnAskingCliTurn({ bundle: path.join(yield* servedBundle, 'mao.mjs') })
      }),
    // A bundle build on a cold run, two server boots and a CLI turn: the served proofs' seven-minute budget.
    420_000,
  )

  for (const crash of ['boot', 'bound'] as const)
    live(
      `rolls back when the next server dies at ${crash}: the old one takes the port back, finishes the turn and serves on`,
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          yield* restartAcrossATurn({ bundle: path.join(yield* servedBundle, 'mao.mjs'), crash })
        }),
      420_000,
    )
})
