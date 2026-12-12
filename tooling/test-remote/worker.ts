/* oxlint-disable antislop/no-export-bag -- this module is the one worker-configuration seam: the entry point and the tests share the parsers and the file schema. */
import { Schema } from 'effect'

/**
 * The workers a run fans its shards out to. No machine is named here: which hosts a person has is theirs, so the list
 * comes from `NOTRECODE_TEST_REMOTE_WORKERS` (`name=ssh-target` pairs), from `NOTRECODE_TEST_REMOTE_WORKER` plus
 * `NOTRECODE_TEST_REMOTE_SSH` for one, or from the untracked `.maocode/test-workers.json`. With none of the three the run
 * refuses and says where to configure one — never a fall back to a host this harness was once built against.
 */

export interface RemoteWorker {
  readonly workerId: string
  readonly sshTarget: string
  /** How many test:remote runs this host takes at once, whoever sends them; the next one waits for a free slot. */
  readonly slots: number
}

const defaultSlots = 2
const maxSlots = 16

export type RemoteWorkers =
  | { readonly _tag: 'Workers'; readonly workers: ReadonlyArray<RemoteWorker> }
  | { readonly _tag: 'Unconfigured'; readonly message: string; readonly hint: string }
  | { readonly _tag: 'Invalid'; readonly message: string; readonly hint: string }

const workerIdPattern = /^[a-z0-9][\w-]*$/iu
const sshTargetPattern = /^(?:[\w.-]+@)?[a-z0-9][\w.-]*$/iu

/** One line to copy: it writes the untracked file every later run reads, or names the variable for this run alone. */
const workersHint =
  `To send runs to a fleet host: mkdir -p .maocode && echo '{"workers":[{"name":"<host>","ssh":"<user@host>"}]}' > .maocode/test-workers.json` +
  ' (untracked; or NOTRECODE_TEST_REMOTE_WORKERS=<host>=<user@host> for one run)'

/** The untracked file that carries the same list as the environment variable, so a repeated run need not retype it. */
const workersFileSchema = Schema.fromJsonString(
  Schema.Struct({
    workers: Schema.Array(Schema.Struct({ name: Schema.String, ssh: Schema.String, slots: Schema.optional(Schema.Number) })),
  }),
)

interface WorkerPair {
  readonly name: string
  readonly ssh: string
  readonly slots?: number | undefined
}

/** One validated fleet member, or the reason the pair cannot be enrolled. */
const toWorker = (pair: WorkerPair, source: string) => {
  const workerId = pair.name.trim()
  const sshTarget = pair.ssh.trim()
  if (!workerIdPattern.test(workerId))
    return {
      _tag: 'Invalid',
      message: `${source} names an unusable worker "${workerId}"`,
      hint: 'Start each name with a letter or digit and use letters, digits, `_` or `-`.',
    } satisfies RemoteWorkers
  if (!sshTargetPattern.test(sshTarget))
    return {
      _tag: 'Invalid',
      message: `${source} gives "${workerId}" an unusable ssh target`,
      hint: 'Use an SSH alias or user@host.',
    } satisfies RemoteWorkers
  const slots = pair.slots ?? defaultSlots
  if (!Number.isInteger(slots) || slots < 1 || slots > maxSlots)
    return {
      _tag: 'Invalid',
      message: `${source} gives "${workerId}" ${String(slots)} slots`,
      hint: `Give it a whole number of slots from 1 to ${String(maxSlots)} (default ${String(defaultSlots)}).`,
    } satisfies RemoteWorkers
  return { _tag: 'Workers', workers: [{ workerId, sshTarget, slots }] } satisfies RemoteWorkers
}

/** The list itself, read the same way whichever of the two sources carried it. */
const parseWorkerPairs = (pairs: ReadonlyArray<WorkerPair>, source: string): RemoteWorkers => {
  const workers: Array<RemoteWorker> = []
  for (const pair of pairs) {
    const worker = toWorker(pair, source)
    if (worker._tag !== 'Workers') return worker
    const [member] = worker.workers
    if (member !== undefined && workers.some(existing => existing.workerId === member.workerId))
      return { _tag: 'Invalid', message: `${source} names "${member.workerId}" twice`, hint: 'Give each worker its own name.' }
    if (member !== undefined) workers.push(member)
  }
  if (workers.length === 0) return { _tag: 'Invalid', message: `${source} names no worker`, hint: workersHint }
  return { _tag: 'Workers', workers }
}

/** `name=ssh-target` pairs, the shape `NOTRECODE_TEST_REMOTE_WORKERS` takes. */
export const parseWorkerList = (raw: string, source = 'NOTRECODE_TEST_REMOTE_WORKERS'): RemoteWorkers => {
  const pairs: Array<WorkerPair> = []
  for (const entry of raw.split(',')) {
    const pair = entry.trim()
    if (pair === '') continue
    const separator = pair.indexOf('=')
    if (separator === -1) return { _tag: 'Invalid', message: `${source} entry "${pair}" names no ssh target`, hint: workersHint }
    pairs.push({ name: pair.slice(0, separator), ssh: pair.slice(separator + 1) })
  }
  return parseWorkerPairs(pairs, source)
}

/** The workers file's own contents, decoded once. A file that is not that JSON is a refusal that names itself. */
export const parseWorkersFile = (text: string, source = '.maocode/test-workers.json'): RemoteWorkers => {
  const decoded = Schema.decodeUnknownResult(workersFileSchema)(text)
  if (decoded._tag === 'Failure')
    return {
      _tag: 'Invalid',
      message: `${source} is not a list of workers: ${decoded.failure.message}`,
      hint: 'Write {"workers":[{"name":"worker-a","ssh":"you@worker-a"}]} there.',
    }
  return parseWorkerPairs(decoded.success.workers, source)
}

/**
 * The workers this run enrolls, from configuration only. `NOTRECODE_TEST_REMOTE_WORKERS` wins, then the one-worker pair
 * `NOTRECODE_TEST_REMOTE_WORKER` + `NOTRECODE_TEST_REMOTE_SSH`, then the contents of `.maocode/test-workers.json` when that
 * file exists (the entry point reads it). Nothing configured is `Unconfigured`, with the hint saying where to put one.
 */
export const parseRemoteWorkers = (input: {
  readonly workers: string | undefined
  readonly worker: string | undefined
  readonly ssh: string | undefined
  readonly file: string | undefined
}): RemoteWorkers => {
  const listed = input.workers?.trim() ?? ''
  if (listed !== '') return parseWorkerList(listed)

  const workerId = input.worker?.trim() ?? ''
  const sshTarget = input.ssh?.trim() ?? ''
  if (workerId !== '' || sshTarget !== '') {
    if (workerId === '')
      return {
        _tag: 'Invalid',
        message: 'NOTRECODE_TEST_REMOTE_SSH is set but NOTRECODE_TEST_REMOTE_WORKER is not',
        hint: 'Name the worker this ssh target enrolls as, or put both in .maocode/test-workers.json.',
      }
    if (sshTarget === '')
      return {
        _tag: 'Invalid',
        message: 'NOTRECODE_TEST_REMOTE_WORKER is set but NOTRECODE_TEST_REMOTE_SSH is not',
        hint: 'Name the ssh alias or user@host that worker answers on; there is no default machine.',
      }
    return toWorker({ name: workerId, ssh: sshTarget }, 'NOTRECODE_TEST_REMOTE_WORKER')
  }

  const file = input.file?.trim() ?? ''
  if (file !== '') return parseWorkersFile(file)

  return { _tag: 'Unconfigured', message: 'no remote worker is configured', hint: workersHint }
}

/** Why a shard holds the machine it runs on awake: both tools record this one line. */
export const keepAwakeWhy = 'maocode test shard'

/** The programs a worker found on its PATH; an absent one is a tool that machine does not have. */
export interface KeepAwakeTools {
  readonly systemdInhibit?: string | undefined
  readonly caffeinate?: string | undefined
}

/** Which tool holds this machine awake: the one its platform ships, or none of them. */
type KeepAwakeKind = 'systemd-inhibit' | 'caffeinate' | 'none'

export interface KeepAwake {
  readonly kind: KeepAwakeKind
  /** The shard as it runs: the inhibitor first, then the command it holds. Arguments only, never a shell string. */
  readonly argv: ReadonlyArray<string>
  /** One line for the shard report, naming the tool that holds the machine or saying none does. */
  readonly note: string
}

const kindOfPlatform = (platform: string): KeepAwakeKind => {
  switch (platform) {
    case 'linux':
      return 'systemd-inhibit'
    case 'darwin':
      return 'caffeinate'
    default:
      return 'none'
  }
}

/**
 * The command one shard runs as, on `platform`: its host's sleep inhibitor wrapped around the shard itself, so the hold
 * lasts exactly as long as the shard — no timer and no watched pid — and ends with it, or with the cancel that kills the
 * shard's process group. Neither tool installed runs the shard directly and says so in the report.
 *
 * The argv shape is the one `plugins/keep-awake` holds, copied rather than imported: tooling never loads a plugin.
 */
export const keepAwakeFor = (input: { readonly platform: string; readonly tools: KeepAwakeTools; readonly shard: ReadonlyArray<string> }): KeepAwake => {
  const kind = kindOfPlatform(input.platform)
  const tool = kind === 'systemd-inhibit' ? input.tools.systemdInhibit : kind === 'caffeinate' ? input.tools.caffeinate : undefined
  if (kind === 'systemd-inhibit' && tool !== undefined)
    return {
      kind,
      // `--who` and `--why` are what the desktop session and `systemd-inhibit --list` show while the shard runs.
      argv: [tool, '--what=sleep:idle', '--who=maocode', `--why=${keepAwakeWhy}`, '--mode=block', '--', ...input.shard],
      note: '[remote] this machine is held awake by systemd-inhibit (sleep:idle) until the shard ends',
    }
  if (kind === 'caffeinate' && tool !== undefined)
    return {
      kind,
      // `-i` keeps the system awake without the display: a shard is headless work.
      argv: [tool, '-i', ...input.shard],
      note: '[remote] this machine is held awake by caffeinate -i until the shard ends',
    }
  return {
    kind: 'none',
    argv: input.shard,
    note: `[remote] no sleep inhibitor on this machine (no ${kind === 'none' ? 'tool for this platform' : kind}): the shard runs anyway and may be cut short if the machine sleeps, so keep it plugged in and awake`,
  }
}

/**
 * `worker.sh` asks this file for the command a shard runs under, because that command is argv, not a shell string. The
 * paths arrive already found (`command -v`), so no PATH walk happens here; the words leave NUL-separated and the note
 * leaves on stderr, where the shard report keeps it.
 */
if (import.meta.main) {
  const [command = '', systemdInhibit = '', caffeinate = ''] = process.argv.slice(2)
  if (command !== 'keep-awake') {
    process.stderr.write(`unknown command "${command}": worker.sh runs \`keep-awake <systemd-inhibit> <caffeinate>\`\n`)
    process.exitCode = 2
  } else {
    const plan = keepAwakeFor({
      platform: process.platform,
      tools: {
        systemdInhibit: systemdInhibit === '' ? undefined : systemdInhibit,
        caffeinate: caffeinate === '' ? undefined : caffeinate,
      },
      shard: [],
    })
    process.stderr.write(`${plan.note}\n`)
    process.stdout.write(plan.argv.map(word => `${word}\0`).join(''))
  }
}
