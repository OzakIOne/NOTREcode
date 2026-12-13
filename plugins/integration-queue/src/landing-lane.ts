import { Array, Clock, Duration, Effect, FileSystem, Option, Path, Ref } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import type { makeLandingLedger } from './landing-ledger.ts'
import type { makeLandingPush } from './landing-push.ts'
import type { makeLandingVerdicts } from './landing-verdicts.ts'

/**
 * One batch on one lane (integration-queue-step2 S6b), decision for decision as `landq.sh lane_land`: the push lock and
 * token, the gate on the lander (ssh, or bash for a host that runs here) with its wake inhibitor and FULL sharding, a
 * FULL upgrade read from the lander's select note, the deadline the lander lands what it has on and the kill past the
 * grace, a host that answered nothing (its probe forgotten, marked down, the batch requeued as a host failure), the push
 * mutex, verification and publication, gate records, the delete-landed hook, one re-gate when the other lane moved main,
 * two failed verifications refusing, and the verdicts recorded. Where the shell would run `record_verdicts`, the
 * output's copy is left in a trailer file for the shell's post-record steps (hooks, mirror) until S9 moves them.
 */

type Ledger = Effect.Success<ReturnType<typeof makeLandingLedger>>
type Pusher = Effect.Success<ReturnType<typeof makeLandingPush>>
type Verdicts = ReturnType<typeof makeLandingVerdicts>

interface BatchLine {
  readonly seq: number
  readonly branch: string
}

type GateMode = 'selected' | 'full'

interface LaneLimits {
  /** `MAX_SELECTED`, `MAX_FULL`, `MAX_BATCH_FULL`. */
  readonly selected: number
  readonly full: number
  readonly batchFull: number
  /** `POLL`: seconds between FULL and budget checks. */
  readonly pollSeconds: number
  /** `LANDQ_GRACE`: seconds the lander gets to land what it has after the deadline. */
  readonly graceSeconds: number
  /** How often the gate's end is noticed (the shell's `sleep 1`). */
  readonly tickMillis?: number
}

interface LaneHost {
  readonly name: string
  readonly config: string
  readonly command: string
  readonly ssh: string
  readonly local: boolean
}

interface LaneInput {
  readonly directory: string
  readonly ledger: Ledger
  readonly pusher: Pusher
  readonly verdicts: Verdicts
  readonly lane: number
  readonly host: LaneHost
  readonly limits: LaneLimits
  /** `rssh`: one short script on the lander; ok is its exit 0. */
  readonly run: (script: string) => Effect.Effect<boolean>
  /** `rpath <lander> <clone>`: where the verified commits are fetched from. */
  readonly remote: (path: string) => string
  /** Appends lines to a lander-side file (`append_gate_records`). */
  readonly appendRemote: (file: string, text: string) => Effect.Effect<void>
  /** `<fleet>/land-queue.log`. */
  readonly logFile: string
  /** `DELETE_LANDED`, `REPO` and `<fleet>/delete-landed.log`, when branches are deleted on merge. */
  readonly deleteLanded: Option.Option<{ readonly script: string; readonly repo: string; readonly log: string }>
}

/** The lane's text rules. */
export class LaneGate {
  /** `budget_of "mode=<mode>"`. */
  static budget(mode: GateMode, limits: LaneLimits) {
    return mode === 'full' ? limits.full : limits.selected
  }

  /** The gate's command line on the lander, byte for byte as the shell builds it. */
  static command(input: { readonly token: string; readonly host: LaneHost; readonly mode: GateMode; readonly branches: ReadonlyArray<string> }) {
    const list = input.branches.map(branch => `${branch} `).join('')
    const why = `landq-gate:${input.branches.join(',')}`
    const awake = `$(command -v systemd-inhibit >/dev/null 2>&1 && systemd-inhibit --what=sleep:idle --mode=block true >/dev/null 2>&1 && echo systemd-inhibit --what=sleep:idle --who=notrecode-lander --why=${why} --mode=block)`
    const shard = input.mode === 'full' ? 'LAND_SHARD_ABOVE=0 ' : ''

    return `LANDQ_TOKEN=${input.token} LANDER_CONFIG=${input.host.config} ${shard}${awake} ${input.host.command} ${list}`
  }

  /** `append_gate_records`: the GATE_RECORD lines, READY turned PUSHED when the batch was pushed. */
  static records(output: string, pushed: boolean) {
    const lines = Array.flatMap(output.split('\n'), line => (line.startsWith('GATE_RECORD ') ? [line.slice('GATE_RECORD '.length)] : []))
    return pushed ? lines.map(line => line.replace('"verdict":"READY"', '"verdict":"PUSHED"')) : lines
  }
}

export const makeLandingLane = Effect.fnUntraced(function* (input: LaneInput) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const { ledger, limits, host } = input
  const seconds = Effect.map(Clock.currentTimeMillis, millis => Math.floor(millis / 1000))
  const probeDir = path.join(input.directory, 'probe')
  const appendLog = (text: string) => fs.writeFileString(input.logFile, `${text}\n`, { flag: 'a' }).pipe(Effect.ignore)
  const remove = (file: string) => fs.remove(file, { force: true }).pipe(Effect.ignore)
  const forget = remove(path.join(probeDir, host.name))
  const each = (lines: ReadonlyArray<BatchLine>, f: (line: BatchLine) => Effect.Effect<unknown, unknown>) =>
    Effect.forEach(lines, line => Effect.ignore(f(line)), { discard: true })

  /** `henv`: the last `<key>=` value of the host's probe env file. */
  const henv = (key: string) =>
    fs.readFileString(path.join(probeDir, `${host.name}.env`)).pipe(
      Effect.map(text => Array.findLast(text.split('\n'), line => line.startsWith(`${key}=`)).pipe(Option.map(line => line.slice(key.length + 1)))),
      Effect.map(Option.getOrElse(() => '')),
      Effect.orElseSucceed(() => ''),
    )

  const shell = (argv: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(ChildProcess.make('bash', [...argv], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' }))
      return yield* handle.exitCode
    }).pipe(
      Effect.scoped,
      Effect.orElseSucceed(() => -1),
    )

  /** The gate: its exit, the budget kill (`OVER`) and the mode it ended in. */
  const gate = Effect.fnUntraced(function* (token: string, initial: GateMode, lines: ReadonlyArray<BatchLine>, out: string) {
    const started = yield* seconds
    let mode = initial
    let budget = LaneGate.budget(mode, limits)
    const command = LaneGate.command({ token, host, mode, branches: lines.map(line => line.branch) })
    const argv = host.local
      ? ['-c', 'exec bash -c "$1" >"$2" 2>&1', 'landq-gate', command, out]
      : ['-c', 'exec ssh -o ServerAliveInterval=30 "$1" "$2" >"$3" 2>&1', 'landq-gate', host.ssh, command, out]
    const gates = yield* henv('LANDER_GATES')

    return yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(ChildProcess.make('bash', argv, { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' }))
        const done = yield* Ref.make(Option.none<number>())
        yield* Effect.forkScoped(
          handle.exitCode.pipe(
            Effect.orElseSucceed(() => 255),
            Effect.flatMap(code => Ref.set(done, Option.some(code))),
          ),
        )
        let polled = started
        let deadlineAt = 0
        // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- a poll: each tick reads the gate's state after the previous one
        while (true) {
          yield* Effect.sleep(Duration.millis(limits.tickMillis ?? 1000))
          const ended = yield* Ref.get(done)
          if (Option.isSome(ended)) return { code: ended.value, over: '', mode }
          const now = yield* seconds
          if (now - polled < limits.pollSeconds) continue
          polled = now
          // A batch the lander turns into a full run keeps the batch budget: only a line gated alone gets the hour.
          if (mode === 'selected' && (yield* input.run(`grep -q FULL '${gates}/select.note'`))) {
            mode = 'full'
            budget = lines.length > 1 ? limits.batchFull : limits.full
          }
          if (now - started <= budget || Option.isSome(yield* Ref.get(done))) continue
          if (deadlineAt === 0) {
            deadlineAt = now + limits.graceSeconds
            yield* input.run(`: >'${gates}/landq.deadline'`)
            continue
          }
          if (now < deadlineAt && Option.isNone(yield* Ref.get(done))) continue
          const over = `gate over its ${String(budget)} s budget (${mode}), after landing what it had`
          yield* input.run('p=$(cat /tmp/land-git.lock/pid 2>/dev/null) && [ -n "$p" ] && kill -- -$(ps -o pgid= -p "$p" | tr -d " ") 2>/dev/null; true')
          yield* handle.kill().pipe(Effect.ignore)
          return { code: 143, over, mode }
        }
      }),
    )
  })

  /** `record_verdicts`, the shell's post-record steps aside: the log, the decisions, and the trailer file for the rest. */
  const record = Effect.fnUntraced(function* (output: string, lines: ReadonlyArray<BatchLine>, pushWhy: string, over: string, trailer: string) {
    yield* appendLog(output.replace(/\n+$/u, ''))
    yield* input.verdicts.record({ output, lines, pushWhy, over, lander: host.name })
    yield* fs.writeFileString(trailer, output).pipe(Effect.ignore)

    return Option.some(trailer)
  })

  const appendRecords = Effect.fnUntraced(function* (output: string, pushed: boolean) {
    const records = LaneGate.records(output, pushed)
    const file = yield* henv('LANDER_GATES_FILE')
    if (Array.isReadonlyArrayEmpty(records) || file === '') return
    if (host.local) yield* fs.writeFileString(file, `${records.join('\n')}\n`, { flag: 'a' }).pipe(Effect.ignore)
    else yield* input.appendRemote(file, `${records.join('\n')}\n`)
  })

  /** `lane_land`: the batch, start to verdicts; the trailer file when the shell's post-record steps should run. */
  const land = Effect.fn('landing lane')(function* (initial: GateMode, lines: ReadonlyArray<BatchLine>) {
    const first = lines[0]
    if (first === undefined) return Option.none<string>()
    const stamp = String(yield* Clock.currentTimeMillis)
    const out = path.join(input.directory, `.out.lane${String(input.lane)}.${stamp}`)
    const trailer = path.join(input.directory, `.trailer.lane${String(input.lane)}.${stamp}`)
    const branches = lines.map(line => `${line.branch} `).join('')
    const verifyFails = path.join(input.directory, `.verify-fails.${String(first.seq)}`)
    let mode = initial
    let regated = false
    let result = Option.none<string>()
    let token = ''
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- one gate at a time: a re-gate starts only after the previous gate and its push ended
    while (true) {
      token = yield* input.pusher.begin(first.seq, host.name, branches, LaneGate.budget(mode, limits))
      const ran = yield* gate(token, mode, lines, out)
      mode = ran.mode
      const output = yield* fs.readFileString(out).pipe(Effect.orElseSucceed(() => ''))
      // A lander that answered nothing failed as a host, not as the line; our own budget kill is not a dead host.
      if (!output.split('\n').some(line => line.startsWith('VERDICT ')) && (ran.code !== 0 || output === '')) {
        const why = ran.over === '' ? `lander ${host.name} answered nothing (ssh ${String(ran.code)})` : ran.over
        if (ran.over === '') {
          yield* forget
          yield* fs.makeDirectory(path.join(input.directory, 'down'), { recursive: true }).pipe(Effect.ignore)
          yield* fs.writeFileString(path.join(input.directory, 'down', host.name), `${String(yield* seconds)} ssh ${String(ran.code)}\n`).pipe(Effect.ignore)
        }
        yield* each(lines, line => input.verdicts.hostFailed(line.seq, line.branch, why))
        break
      }
      // One lane pushes at a time: the other lane's push moves a base this output was verified against.
      const busy = yield* input.pusher.acquire('')
      if (Option.isSome(busy)) {
        yield* each(lines, line => ledger.append(line.seq, line.branch, 'queued', `push not serialised: ${busy.value}; re-gating`))
        break
      }
      const verified = yield* input.pusher.verify(output, token, input.remote(yield* henv('LANDER_CLONE')))
      yield* input.pusher.release()
      if (ran.over !== '') yield* forget
      if (verified.code === 0) {
        yield* appendRecords(output, true)
        yield* remove(verifyFails)
        if (Option.isSome(input.deleteLanded) && (yield* fs.exists(input.deleteLanded.value.script).pipe(Effect.orElseSucceed(() => false)))) {
          const hook = input.deleteLanded.value
          yield* shell([
            '-c',
            '( cd "$1" 2>/dev/null && { printf "%s " "$(date "+%F %T")"; timeout 60 bash "$2" origin "${@:4}"; } ) >>"$3" 2>&1; true',
            'landq-delete-landed',
            hook.repo,
            hook.script,
            hook.log,
            ...lines.map(line => line.branch),
          ])
        }
        result = yield* record(verified.output, lines, '', ran.over, trailer)
        break
      }
      if (verified.code === 2) {
        yield* appendRecords(output, false)
        result = yield* record(output, lines, '', ran.over, trailer)
        break
      }
      yield* appendRecords(output, false)
      const why = Option.getOrElse(verified.why, () => 'push-failed')
      if (why === 'fetch-failed' || why === 'token-mismatch') yield* forget
      yield* appendLog(out)
      if (why === 'main-moved' && !regated) {
        regated = true
        yield* each(lines, line =>
          ledger.append(line.seq, line.branch, 'running', `re-gating on new main (lane ${String(input.lane)}, the other lane pushed first)`),
        )
        yield* input.pusher.end(token)
        yield* remove(out)
        continue
      }
      // Two verify failures in a row refuse instead of spinning on a lander whose output never matches the batch.
      const before = Number((yield* fs.readFileString(verifyFails).pipe(Effect.orElseSucceed(() => '0'))).trim())
      const failures = (Number.isInteger(before) && before > 0 ? before : 0) + 1
      yield* fs.writeFileString(verifyFails, `${String(failures)}\n`).pipe(Effect.ignore)
      if (failures >= 2) {
        yield* remove(verifyFails)
        yield* each(lines, line => ledger.append(line.seq, line.branch, 'refused', `verified commit not pushed twice (${why})`))
        break
      }
      result = yield* record(verified.output, lines, why, ran.over, trailer)
      break
    }
    yield* input.pusher.end(token)
    yield* remove(out)

    return result
  })

  return { land, henv }
})
