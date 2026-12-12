import { assert, describe, it } from '@effect/vitest'
import { Config, Duration, Effect, FileSystem, Path, Schema } from 'effect'
import { buildCli, freePort, installation, jjRepository, json, mao, maoOk, platform, serve } from './support/installation.ts'
import { type LongRunning, run, spawnLongRunning, succeeded } from './support/processes.ts'

/**
 * HH14: a planned move carries a thread and everything it holds — a dirty workspace, a parked approval, a restartable
 * server, both durable cursors — from one machine to another, and back, without a push, a patch or a new thread.
 *
 * Opt-in, on the pattern `plugins/compute/test/ssh.system.test.ts` set: `pnpm test:acceptance` never reaches a second
 * machine, so this file returns before it touches one. `NOTRECODE_HANDOFF_TARGET` (user@host, key in the ssh agent) makes
 * it drive the whole journey; `NOTRECODE_HANDOFF_EVIDENCE` names where it writes both directions' evidence.
 *
 * The two hosts must run different platforms. A pair of Linux workers is refused on purpose: it proves nothing about the
 * case-sensitivity and path semantics a real Mac ↔ Linux move has to survive, which is what this gate exists for.
 *
 * The product surface is the owner's six commands and nothing else — the ones the plan names — so a disagreement about a
 * payload is one list of field names here, not a rewrite: `mao fleet drain <worker> --json` (the preview),
 * `mao fleet busy <worker> --busy <bool>` (the owner, from a second device), `mao fleet drain <worker> --to <worker>
 * --confirm --request-id <id> --json` (the move), `mao fleet drain status [--json]`, `mao fleet workers` and the
 * finish-only `mao fleet drain <worker> --confirm`. Everything else — jj change ids, file digests, live processes — is
 * read over the shell of whichever machine holds the thing, so a failure is a fact about the machines.
 */

type Json = (typeof Schema.Json)['Type']

/** The other machine: where it is, and what the move contract needs it to be. */
interface Host {
  readonly target: string
  readonly node: string
  readonly platform: string
  readonly nodeVersion: string
  readonly jjVersion: string
}

/** One machine's durable position. A move carries these forward; it may never reset them. */
interface Cursors {
  readonly bus: number
  readonly journal: number
}

/**
 * What the move record says, reduced to the facts the gate judges. Every field is read from the product's own answer
 * (`--json`), never from what the harness wishes had happened.
 */
interface MoveFacts {
  readonly sourcePlatform: string
  readonly targetPlatform: string
  /** The owner is busy on the target machine (set from another device), so no work may move or start there. */
  readonly targetBusy: boolean
  readonly targetDraining: boolean
  /** Declared scratch a restore could not provide: each entry names the resource and what is missing. */
  readonly missingScratch: ReadonlyArray<string>
  /** The home's position, and the one the target restored from the checkpoint. */
  readonly homeCursor: Cursors
  readonly restoredCursor: Cursors
  /** Writers the source still holds open on the moved workspace: a run, a tool call, an unmanaged shell. */
  readonly sourceWriters: ReadonlyArray<string>
  /** The phase the product reports for the drain (`moving`, `moved`, `blocked`, `drained`). */
  readonly phase: string
  /** Cleanup receipts the source still owes: its spool, reservation, process tree and token. */
  readonly pendingCleanup: ReadonlyArray<string>
}

type VerdictState = 'moved' | 'drained' | 'blocked' | 'cleanup-pending'

interface Verdict {
  readonly state: VerdictState
  readonly reasons: ReadonlyArray<string>
}

/**
 * The gate's one decision, in one place: what the record says and what it is allowed to mean. Each rule is a refusal the
 * move contract states, and the last one is the trap this order names — a drain that answers `drained` while it still
 * owes a cleanup receipt has not finished, and calling it finished is how a source gets torn down under a live target.
 * The first test below holds every rule; the journey builds its facts from the product's own answer.
 */
const moveVerdict = (facts: MoveFacts): Verdict => {
  const blocked: Array<string> = []
  if (facts.sourcePlatform === facts.targetPlatform) blocked.push(`same-platform ${facts.sourcePlatform}`)
  if (facts.targetBusy) blocked.push('target-busy')
  if (facts.targetDraining) blocked.push('target-draining')
  for (const missing of facts.missingScratch) blocked.push(`scratch-missing ${missing}`)
  if (facts.restoredCursor.bus < facts.homeCursor.bus) blocked.push(`cursor-behind bus ${facts.restoredCursor.bus} < ${facts.homeCursor.bus}`)
  if (facts.restoredCursor.journal < facts.homeCursor.journal)
    blocked.push(`cursor-behind journal ${facts.restoredCursor.journal} < ${facts.homeCursor.journal}`)
  for (const writer of facts.sourceWriters) blocked.push(`source-live ${writer}`)
  if (blocked.length > 0) return { state: 'blocked', reasons: blocked }
  if (facts.phase !== 'moved' && facts.phase !== 'drained') return { state: 'blocked', reasons: [`phase ${facts.phase}`] }
  // The source owes something: it is *not* drained, whatever it says, and nobody may stop the machine yet.
  if (facts.pendingCleanup.length > 0) return { state: 'cleanup-pending', reasons: facts.pendingCleanup.map(receipt => `cleanup-pending ${receipt}`) }
  return { state: facts.phase === 'drained' ? 'drained' : 'moved', reasons: [] }
}

/** A settled move of a clean Linux source to a macOS target: the baseline every refusal below departs from. */
const settled: MoveFacts = {
  sourcePlatform: 'linux',
  targetPlatform: 'darwin',
  targetBusy: false,
  targetDraining: false,
  missingScratch: [],
  homeCursor: { bus: 43, journal: 12 },
  restoredCursor: { bus: 43, journal: 12 },
  sourceWriters: [],
  phase: 'moved',
  pendingCleanup: [],
}

const stateOf = (facts: MoveFacts) => moveVerdict(facts).state
const reasonsOf = (facts: MoveFacts) => moveVerdict(facts).reasons.join(' ')

const isRecord = (value: Json): value is Readonly<Record<string, Json>> => typeof value === 'object' && value !== null && !globalThis.Array.isArray(value)

/** One JSON object: what a `--json` answer is, or a failure naming what came back instead. */
const objectOf = (payload: Json, what: string): Readonly<Record<string, Json>> => {
  if (!isRecord(payload)) throw new Error(`${what} did not answer one JSON object: ${JSON.stringify(payload).slice(0, 400)}`)
  return payload
}

const strings = (value: Json | undefined): ReadonlyArray<string> =>
  globalThis.Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []

/** A field by any of the names the payloads could carry, so a rename is one list here and not a silent `undefined`. */
const field = (payload: Json, names: ReadonlyArray<string>, what: string): Json => {
  const record = objectOf(payload, what)
  for (const name of names) {
    const value = record[name]
    if (value !== undefined) return value
  }
  throw new Error(`${what} carries none of ${names.join(', ')}: ${JSON.stringify(record).slice(0, 400)}`)
}

const optionalField = (payload: Json, names: ReadonlyArray<string>): Json | undefined => {
  const record = objectOf(payload, 'the drain answer')
  for (const name of names) {
    const value = record[name]
    if (value !== undefined) return value
  }
  return undefined
}

const textOf = (payload: Json, names: ReadonlyArray<string>, what: string): string => {
  const value = field(payload, names, what)
  if (typeof value !== 'string') throw new Error(`${what} answered a ${typeof value} where a string was expected`)
  return value
}

const countIn = (payload: Json, names: ReadonlyArray<string>, what: string): number => {
  const value = field(payload, names, what)
  if (typeof value !== 'number') throw new Error(`${what} answered a ${typeof value} where a number was expected`)
  return value
}

/**
 * The two durable cursors a move carries. A wrong cursor is the fault this gate must catch, so the numbers come from the
 * record and a missing one fails with the field named instead of defaulting to zero.
 */
const cursorsOf = (payload: Json, what: string): Cursors => {
  const cursor = field(payload, ['cursor', 'cursors', 'highWater', 'highWaterMark'], what)
  return {
    bus: countIn(cursor, ['bus', 'busHighWater', 'events'], `${what} bus cursor`),
    journal: countIn(cursor, ['journal', 'runs', 'journalCursor'], `${what} journal cursor`),
  }
}

/** The facts the gate judges, built from one drain answer: the home's cursor at the top, the target's under `target`. */
const factsOf = (answer: Json, platforms: { readonly source: string; readonly target: string }): MoveFacts => ({
  sourcePlatform: platforms.source,
  targetPlatform: platforms.target,
  targetBusy: optionalField(answer, ['targetBusy', 'busy']) === true,
  targetDraining: optionalField(answer, ['targetDraining']) === true,
  missingScratch: strings(optionalField(answer, ['missingScratch', 'absentScratch'])),
  homeCursor: cursorsOf(answer, 'the drain answer'),
  restoredCursor: cursorsOf(field(answer, ['target', 'restored', 'restoredCursor'], 'the drain answer target'), 'the restored target'),
  sourceWriters: strings(optionalField(answer, ['sourceWriters', 'writers'])),
  phase: textOf(answer, ['phase', 'state'], 'the drain answer'),
  pendingCleanup: strings(optionalField(answer, ['pendingCleanup', 'cleanup'])),
})

/** The `mao worker join <url> --token <t>` line `mao fleet enroll` prints. */
const joinCommandOf = (stdout: string) => {
  const line = stdout
    .trim()
    .split('\n')
    .find(candidate => candidate.startsWith('mao worker join '))
  assert.isDefined(line, `fleet enroll printed a join command:\n${stdout}`)
  const [, , , url, , enrollmentToken] = (line ?? '').split(' ')
  assert.isDefined(url)
  assert.isDefined(enrollmentToken)
  return { url: url ?? '', token: enrollmentToken ?? '' }
}

/** One command on the other machine, from this machine's shell. */
const ssh = (host: Host, command: string, cwd: string) =>
  run('ssh', ['-4', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host.target, command], { cwd, timeout: '3 minutes' })

const sshSucceeded = (host: Host, command: string, cwd: string, what: string) =>
  Effect.flatMap(ssh(host, command, cwd), ran => succeeded(ran, `${what} (${host.target})`))

/** The same digest both sides, whatever the platform calls the tool. */
const digestCommand = (file: string) => `if command -v shasum >/dev/null; then shasum -a 256 ${file}; else sha256sum ${file}; fi`

/** Content hash of one file on a machine. */
const hashOn = (host: Host | 'here', file: string, cwd: string) => {
  const ran = host === 'here' ? run('/bin/sh', ['-c', digestCommand(file)], { cwd }) : ssh(host, digestCommand(file), cwd)
  return Effect.map(ran, result => {
    const digest = result.stdout.trim().split(/\s+/u)[0] ?? ''
    assert.match(digest, /^[0-9a-f]{64}$/u, `${file} on ${host === 'here' ? 'this machine' : host.target} has no digest: ${result.stdout}${result.stderr}`)
    return digest
  })
}

/** The dirty change's identity on a machine: the JJ change id, which no ordinary file copy can invent. */
const changeIdOn = (host: Host | 'here', workspace: string, cwd: string) => {
  const ran =
    host === 'here'
      ? run('jj', ['log', '--no-graph', '-r', '@', '-T', 'change_id.short()'], { cwd: workspace })
      : ssh(host, `cd ${workspace} && jj log --no-graph -r @ -T 'change_id.short()'`, cwd)
  return Effect.map(ran, result => {
    const id = result.stdout.trim()
    assert.match(id, /^[a-z0-9]{4,}$/u, `no change id on ${host === 'here' ? 'this machine' : host.target}: ${result.stdout}${result.stderr}`)
    return id
  })
}

/** How many processes still run on a machine under one directory: the safe-shutdown proof, never a kill. */
const liveProcessesOn = (host: Host, directory: string, cwd: string) =>
  Effect.map(ssh(host, `pgrep -f -- ${directory} | wc -l`, cwd), ran => Number(ran.stdout.trim()))

describe('criterion HH14: a planned move carries work from one machine to another', () => {
  /**
   * The gate's teeth, proven on one machine: every refusal the move contract states, and the trap the order names. The
   * named mutation for the red record is an early `return { state: facts.phase }` in `moveVerdict`: it turns `drained`
   * into a pass while a cleanup receipt is still owed, and the last case here goes red.
   */
  it.live(
    'a wrong target, a busy target, lost scratch, a cursor behind the checkpoint and a state of drained while cleanup is pending each refuse the move',
    () =>
      Effect.sync(() => {
        assert.strictEqual(stateOf(settled), 'moved', 'a settled move is a move')

        // Two hosts of one platform prove nothing about case-sensitivity or path semantics: never a pass.
        assert.strictEqual(stateOf({ ...settled, targetPlatform: 'linux' }), 'blocked')
        assert.match(reasonsOf({ ...settled, targetPlatform: 'linux' }), /same-platform linux/u)

        // The owner is playing a game on the target: nothing new starts there, and no drain may pick it.
        assert.strictEqual(stateOf({ ...settled, targetBusy: true }), 'blocked')
        assert.match(reasonsOf({ ...settled, targetBusy: true }), /target-busy/u)
        assert.strictEqual(stateOf({ ...settled, targetDraining: true }), 'blocked')

        // A declared scratch resource the target cannot rebuild fails the move before the cutover, not after it.
        assert.strictEqual(stateOf({ ...settled, missingScratch: ['postgres/data'] }), 'blocked')
        assert.match(reasonsOf({ ...settled, missingScratch: ['postgres/data'] }), /scratch-missing postgres\/data/u)

        // Resuming from behind the checkpoint replays what the home already committed.
        assert.strictEqual(stateOf({ ...settled, restoredCursor: { bus: 41, journal: 12 } }), 'blocked')
        assert.match(reasonsOf({ ...settled, restoredCursor: { bus: 41, journal: 12 } }), /cursor-behind bus 41 < 43/u)
        assert.strictEqual(stateOf({ ...settled, restoredCursor: { bus: 43, journal: 11 } }), 'blocked')

        // A source that still holds a writer may not hand the workspace over.
        assert.strictEqual(stateOf({ ...settled, sourceWriters: ['run r-1'] }), 'blocked')
        assert.match(reasonsOf({ ...settled, sourceWriters: ['run r-1'] }), /source-live run r-1/u)

        // The trap: the product says drained and the source still owes its spool. Not finished, not safe to stop.
        const eager = { ...settled, phase: 'drained', pendingCleanup: ['source spool'] }
        assert.strictEqual(stateOf(eager), 'cleanup-pending', 'drained with a pending cleanup receipt is cleanup pending')
        assert.match(reasonsOf(eager), /cleanup-pending source spool/u)
        assert.strictEqual(stateOf({ ...settled, phase: 'drained' }), 'drained', 'a clean finish-only drain is safe to stop')
        assert.strictEqual(stateOf({ ...settled, phase: 'moving' }), 'blocked', 'a drain in flight has moved nothing yet')
      }),
  )

  /**
   * The journey. Opt-in: without `NOTRECODE_HANDOFF_TARGET` it returns before starting anything, and the check that runs it
   * with a target requires the evidence file to name both directions as moved.
   */
  it.live(
    'a dirty workspace, a parked approval, a restartable server and both cursors move from one platform to the other and back, and the source is safe to stop',
    () =>
      Effect.gen(function* () {
        const settings = yield* Config.all({
          target: Config.String('NOTRECODE_HANDOFF_TARGET').pipe(Config.withDefault('')),
          callbackHost: Config.String('NOTRECODE_HANDOFF_CALLBACK_HOST').pipe(Config.withDefault('')),
          node: Config.String('NOTRECODE_HANDOFF_NODE').pipe(Config.withDefault('node')),
          evidence: Config.String('NOTRECODE_HANDOFF_EVIDENCE').pipe(Config.withDefault('')),
        })
        if (settings.target === '') {
          yield* Effect.log('machine-handoff: no second machine (set NOTRECODE_HANDOFF_TARGET=user@host); see verification/artifacts/machine-handoff/README.md')
          return
        }

        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const cli = yield* buildCli
        const home = yield* installation()
        const secret = { NOTRECODE_SECRET_FLEET: 'handoff-token-7c2' }
        const remoteRoot = '.maocode-handoff'

        // The other machine, before anything starts on it.
        const probeHost: Host = { target: settings.target, node: settings.node, platform: '', nodeVersion: '', jjVersion: '' }
        const probe = yield* sshSucceeded(
          probeHost,
          `printf '%s|%s|%s|%s\\n' "$(uname -s)" "$(${settings.node} --version)" "$(command -v jj >/dev/null && jj --version | cut -d' ' -f2 || echo none)" "$(uname -m)"`,
          home.root,
          'probe the second machine',
        )
        const [targetPlatform = '', targetNode = '', targetJj = ''] = probe.stdout.trim().split('|')
        const here = globalThis.process.platform === 'darwin' ? 'Darwin' : globalThis.process.platform === 'linux' ? 'Linux' : globalThis.process.platform
        const host: Host = { ...probeHost, platform: targetPlatform, nodeVersion: targetNode, jjVersion: targetJj }
        assert.notStrictEqual(targetPlatform, here, `a move needs two platforms: ${here} to ${targetPlatform} proves nothing this gate is for`)
        assert.notStrictEqual(targetJj, 'none', `${settings.target} has no jj, so its restored workspace cannot be read back`)

        // The home: the retained store. Each worker gets its own home, and the store is in neither of them.
        const port = yield* freePort
        yield* home.writeConfig({
          server: { host: '127.0.0.1', port, tokens: [{ token: 'secret:FLEET', participant: { id: 'owner', kind: 'human' } }] },
          fleet: { enabled: true, listen: { host: '0.0.0.0', port: 0 }, leaseTtlMs: 4_000, heartbeatMs: 250 },
        })
        const served = yield* serve(cli, home)
        const enrolled = yield* maoOk(cli, home, ['fleet', 'enroll', '--remote-url', served.url], secret)
        const join = joinCommandOf(enrolled.stdout)
        // A worker dials out, so the join line names the address the coordinator bound: a wildcard here is the one to replace.
        const joinUrl = settings.callbackHost === '' ? join.url : join.url.replace(/0\.0\.0\.0|127\.0\.0\.1/u, settings.callbackHost)

        const sourceId = 'source-worker'
        const targetId = 'target-worker'
        const source = yield* spawnLongRunning(
          'node',
          [cli, 'worker', 'join', joinUrl, '--token', join.token, '--id', sourceId, '--slots', '1', '--home', path.join(home.root, sourceId)],
          { cwd: home.root, env: home.env },
        )
        yield* source.waitFor(/^joined /)

        yield* sshSucceeded(host, `mkdir -p ${remoteRoot}`, home.root, 'prepare the target directory')
        yield* succeeded(
          yield* run('scp', ['-4', '-q', '-o', 'BatchMode=yes', cli, `${host.target}:${remoteRoot}/mao.mjs`], { cwd: home.root }),
          'copy the CLI bundle to the target',
        )
        const remote: LongRunning = yield* spawnLongRunning(
          'ssh',
          [
            '-4',
            '-o',
            'BatchMode=yes',
            '-o',
            'ConnectTimeout=8',
            host.target,
            `${settings.node} ${remoteRoot}/mao.mjs worker join ${joinUrl} --token ${join.token} --id ${targetId} --slots 1 --home ${remoteRoot}/home`,
          ],
          { cwd: home.root },
        )
        yield* remote.waitFor(/^joined /)

        const listed = yield* maoOk(cli, home, ['fleet', 'workers', '--remote-url', served.url], secret)
        assert.include(listed.stdout, sourceId)
        assert.include(listed.stdout, targetId)
        assert.isTrue(yield* fs.exists(path.join(home.home, 'data', 'maocode.sqlite')), 'the home holds the store')
        for (const workerId of [sourceId, targetId]) {
          assert.isFalse(yield* fs.exists(path.join(home.root, workerId, 'data', 'maocode.sqlite')), `worker ${workerId} must not hold a store of its own`)
        }

        // A dirty workspace on the case-sensitive machine: two names a case-insensitive one cannot hold, plus edits.
        const workspace = path.join(home.root, 'workspace')
        yield* jjRepository(workspace, { 'README.md': 'base\n', 'src/game.ts': 'export const start = 1\n' })
        yield* home.writeText(path.join(workspace, 'src/game.ts'), 'export const start = 2\n')
        yield* home.writeText(path.join(workspace, 'notes/draft.md'), 'uncommitted notes\n')
        yield* home.writeText(path.join(workspace, 'Collision.md'), 'upper\n')
        yield* home.writeText(path.join(workspace, 'collision.md'), 'lower\n')
        const changeId = yield* changeIdOn('here', workspace, workspace)
        const dirtyHash = yield* hashOn('here', 'src/game.ts', workspace)

        // The preview names the target, and the owner is not busy there yet.
        const preview = yield* maoOk(cli, home, ['fleet', 'drain', sourceId, '--json'], secret)
        assert.include(preview.stdout, targetId, `the preview names a target: ${preview.stdout}`)

        // Busy, set from a second device (its own home, the same owner token): the target is ineligible until it is cleared.
        const deviceHome = path.join(home.root, 'device')
        yield* fs.makeDirectory(path.join(deviceHome, 'plugins'), { recursive: true })
        const device = { ...home, home: deviceHome, env: { NOTRECODE_HOME: deviceHome, NOTRECODE_PROJECT: workspace } }
        yield* maoOk(cli, device, ['fleet', 'busy', targetId, '--busy', 'true', '--url', served.url], secret)
        const busyPreview = yield* maoOk(cli, home, ['fleet', 'drain', sourceId, '--json'], secret)
        assert.notInclude(busyPreview.stdout, `"to": "${targetId}"`, `a busy target is not offered as the target: ${busyPreview.stdout}`)
        yield* maoOk(cli, device, ['fleet', 'busy', targetId, '--busy', 'false', '--url', served.url], secret)

        // Case-sensitive source, case-insensitive target: the move refuses before the cutover and the source keeps both names.
        const collided = yield* mao(cli, home, ['fleet', 'drain', sourceId, '--to', targetId, '--confirm', '--request-id', 'hh14-collision', '--json'], secret)
        const collisionAnswer = collided.exitCode === 0 ? objectOf(yield* json(collided.stdout), 'the collision drain') : undefined
        const collisionText = collisionAnswer === undefined ? `${collided.stdout}\n${collided.stderr}` : JSON.stringify(collisionAnswer)
        assert.notInclude(collisionText, '"phase":"moved"', 'a case collision may never be reported as moved')
        assert.notInclude(collisionText, '"phase": "moved"', 'a case collision may never be reported as moved')
        assert.match(collisionText, /case|collision|conflict/iu, `the refusal names the collision: ${collisionText}`)
        assert.isTrue(yield* fs.exists(path.join(workspace, 'Collision.md')), 'the upper-case file is still here')
        assert.isTrue(yield* fs.exists(path.join(workspace, 'collision.md')), 'the lower-case file is still here')
        assert.strictEqual(yield* changeIdOn('here', workspace, workspace), changeId, 'the source change id never changed')

        // A workspace a case-insensitive target can hold: the same dirty state minus the impossible pair.
        yield* fs.remove(path.join(workspace, 'Collision.md'))
        yield* fs.remove(path.join(workspace, 'collision.md'))

        const directions: Array<Record<string, Json>> = []
        const move = (name: 'forward' | 'reverse', from: string, to: string, fromPlatform: string, toPlatform: string) =>
          Effect.gen(function* () {
            const [took, ran] = yield* Effect.timed(
              maoOk(cli, home, ['fleet', 'drain', from, '--to', to, '--confirm', '--request-id', `hh14-${name}`, '--json'], secret),
            )
            const answer = objectOf(yield* json(ran.stdout), `the ${name} drain`)
            const facts = factsOf(answer, { source: fromPlatform, target: toPlatform })
            const verdict = moveVerdict(facts)
            assert.strictEqual(verdict.state, 'moved', `the ${name} move did not commit: ${verdict.reasons.join(' ')}`)

            // The same facts on both channels: the owner's lines and the JSON say the same phase, and the status agrees.
            const statusJson = objectOf(yield* json((yield* maoOk(cli, home, ['fleet', 'drain', 'status', '--json'], secret)).stdout), 'the drain status')
            const statusLines = (yield* maoOk(cli, home, ['fleet', 'drain', 'status'], secret)).stdout
            const statusPhase = textOf(statusJson, ['phase', 'state'], 'the drain status')
            assert.strictEqual(statusPhase, facts.phase, `the status says ${statusPhase}, the move said ${facts.phase}`)
            assert.include(statusLines, statusPhase, `the status lines name the phase: ${statusLines}`)

            const transfer = field(answer, ['transfer', 'transferBytes', 'bytes'], `the ${name} drain answer`)
            const checkpoint = field(answer, ['checkpoint', 'checkpointRef'], `the ${name} drain answer`)
            directions.push({
              direction: name,
              from,
              to,
              platforms: { from: fromPlatform, to: toPlatform },
              tookMs: Math.round(Duration.toMillis(took)),
              bytes: countIn(transfer, ['bytes', 'total'], `the ${name} transfer`),
              files: countIn(transfer, ['files', 'blobs'], `the ${name} transfer`),
              checkpointAgeMs: countIn(checkpoint, ['ageMs', 'age'], `the ${name} checkpoint`),
              phase: facts.phase,
              verdict: verdict.state,
              cursor: { bus: facts.restoredCursor.bus, journal: facts.restoredCursor.journal },
            })
            return facts
          })

        yield* move('forward', sourceId, targetId, here, targetPlatform)

        // What moved: the same dirty change and the same bytes on the other machine, not a copy of the files it opened.
        const remoteWorkspace = `${remoteRoot}/home/workspaces`
        assert.strictEqual(yield* changeIdOn(host, remoteWorkspace, home.root), changeId, 'the dirty change id survived the move')
        assert.strictEqual(yield* hashOn(host, 'src/game.ts', remoteWorkspace), dirtyHash, 'the uncommitted bytes are identical on the target')

        // And back, from the machine that now holds the work.
        yield* move('reverse', targetId, sourceId, targetPlatform, here)
        assert.strictEqual(yield* changeIdOn('here', workspace, workspace), changeId, 'the change came home with the same id')

        // Safe to stop: a finish-only drain ends with nothing outstanding and leaves no live process behind it.
        const finished = yield* maoOk(cli, home, ['fleet', 'drain', targetId, '--confirm', '--request-id', 'hh14-finish', '--json'], secret)
        assert.match(
          finished.stdout,
          /"(outstanding|pending|cleanup)"\s*:\s*(0|\[\])/u,
          `a finish-only drain ends with nothing outstanding: ${finished.stdout}`,
        )
        assert.strictEqual(yield* liveProcessesOn(host, `${remoteRoot}/home`, home.root), 0, 'the target left no process running')

        const record = {
          at: new Date().toISOString(),
          source: { platform: here, node: globalThis.process.version },
          target: { platform: host.platform, node: host.nodeVersion, jj: host.jjVersion },
          directions,
          gates: {
            'two-platforms': true,
            'retained-store': true,
            'collision-refused': true,
            'busy-blocks-target': true,
            'dirty-workspace': true,
            'safe-shutdown': true,
          },
        }
        if (settings.evidence === '') {
          yield* Effect.log(`machine-handoff evidence: ${JSON.stringify(record)}`)
          return
        }
        yield* fs.makeDirectory(path.dirname(settings.evidence), { recursive: true })
        yield* fs.writeFileString(settings.evidence, `${JSON.stringify(record, null, 2)}\n`)
        yield* Effect.log(`machine-handoff: both directions moved, evidence in ${settings.evidence}`)
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // Two worker boots (one over ssh), a CLI copy, a case-collision refusal, two moves with their restores and one finish.
    300_000,
  )
})
