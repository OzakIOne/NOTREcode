import { Effect, FileSystem } from 'effect'
import { type ServiceFlavor, serveUnit } from './serve-install.ts'

/**
 * The step an update owes a machine that serves from a launchd agent or a systemd user unit: restart it, after draining.
 * A unit keeps running the build it started with, so a self-update (`mao upgrade`) or a harness update this
 * installation's server depends on reports success while the server still serves the old code (VISION 34: "an updated
 * machine's managed service is not restarted"); `mao serve` drains on SIGTERM and exits 0, so the restart is the whole
 * hand-over.
 *
 * The order is drain, then restart: fleet work in flight here must finish before the service manager stops the server.
 * The drain belongs to the caller (only the update path knows what it dispatched to this machine); the restart, the
 * receipt and the command to name where this machine runs no unit belong here.
 */

/** The unit (or agent) that manages this machine's server, named the way the service manager and the messages name it. */
interface ManagedUnit {
  readonly flavor: ServiceFlavor
  readonly label: string
  readonly file: string
}

/** `maocode-serve.service` for a unit, `com.maocode.serve` for a plist (its file name without `.plist`). */
const labelOf = (flavor: ServiceFlavor): string => (flavor === 'systemd' ? serveUnit.fileNameOf(flavor) : serveUnit.fileNameOf(flavor).replace(/\.plist$/u, ''))

/**
 * Where this machine's unit would live: the OS user's service directory, never `NOTRECODE_HOME` (the service manager only
 * reads its own directory). `null` where maocode ships no unit for the platform. `file` overrides the path for a caller
 * that already knows it (`--dir`) or for a fixture.
 */
const managedUnit = (input: {
  readonly platform: string
  readonly userHome: string
  readonly xdgConfigHome: string | undefined
  readonly file?: string
}): ManagedUnit | null => {
  const flavor = serveUnit.flavorOf(input.platform)
  if (flavor === undefined) return null
  const directory = serveUnit.unitsDirectory({ flavor, userHome: input.userHome, xdgConfigHome: input.xdgConfigHome })
  return { flavor, label: labelOf(flavor), file: input.file ?? `${directory}/${serveUnit.fileNameOf(flavor)}` }
}

/** The argv that restarts the unit: a user unit through `systemctl`, an agent through `launchctl kickstart -k`. */
const restartCommand = (input: { readonly flavor: ServiceFlavor; readonly uid: string }): ReadonlyArray<string> =>
  input.flavor === 'systemd'
    ? ['systemctl', '--user', 'restart', labelOf('systemd')]
    : ['launchctl', 'kickstart', '-k', `gui/${input.uid}/${labelOf('launchd')}`]

/** What the update reports about the service: restarted after a drain, or why it was not, with the way out. */
type ServiceRestartReceipt =
  | { readonly _tag: 'Restarted'; readonly unit: ManagedUnit; readonly command: string }
  | { readonly _tag: 'NotRestarted'; readonly unit: ManagedUnit | null; readonly problem: string; readonly hint: string }

/** One external command: its exit code and both streams. `R` is what running it requires (the child-process service). */
type ServiceRunner<R = never> = (argv: ReadonlyArray<string>) => Effect.Effect<{ readonly code: number; readonly output: string }, never, R>

/** The unit file this machine actually has, or `null`: a directory without the file is a machine with no unit. */
const locate = (input: { readonly platform: string; readonly userHome: string; readonly xdgConfigHome: string | undefined; readonly file?: string }) =>
  Effect.gen(function* () {
    const unit = managedUnit(input)
    if (unit === null) return null
    const fs = yield* FileSystem.FileSystem
    const found = yield* fs.exists(unit.file).pipe(Effect.orElseSucceed(() => false))
    return found ? unit : null
  })

const journalCommand = 'journalctl --user -u maocode-serve.service -n 50 --no-pager'

/**
 * The recovery path for a restart the service manager refused. The update is installed either way, so the honest report
 * is that the server still runs the old build, plus the command that reads why and the one that tries again.
 */
const refusedHint = (unit: ManagedUnit): string =>
  unit.flavor === 'systemd'
    ? `The update is installed, but the server still runs the old build. Read why with \`${journalCommand}\`, fix what it reports, then \`systemctl --user restart ${unit.label}\` again.`
    : `The update is installed, but the server still runs the old build. Read why with \`launchctl print gui/$(id -u)/${unit.label}\`, fix what it reports, then \`launchctl kickstart -k gui/$(id -u)/${unit.label}\`.`

/** What the receipt says where nothing manages this machine's server: the command that changes that. */
const noUnitReceipt = (input: { readonly platform: string; readonly unit: ManagedUnit | null }): ServiceRestartReceipt => ({
  _tag: 'NotRestarted',
  unit: null,
  problem:
    input.unit === null
      ? `no launchd agent or systemd user unit manages this machine's mao serve (${input.platform})`
      : `no ${input.unit.flavor === 'systemd' ? 'systemd user unit' : 'launchd agent'} at ${input.unit.file}`,
  hint: '`mao serve install --now` writes the unit, and every update restarts it from then on; until then, restart the server yourself with the command its supervisor runs (`mao serve --host <address> --port <port>`).',
})

/**
 * Drain this machine, then restart the unit that serves it, and report which happened. `drain` is the caller's fleet
 * drain and `run` runs one external command (the same runner `mao serve install` uses); both are passed in so the order
 * is observable and the step runs in a test without a live service manager.
 */
const restartManagedService = <R = never>(options: {
  readonly platform: string
  readonly userHome: string
  readonly xdgConfigHome: string | undefined
  readonly file?: string
  /** The operating system's user id, for the launchd domain (`gui/<uid>/…`). */
  readonly uid: string
  /** The machine's drain: work in flight finishes before the service manager stops the server. */
  readonly drain: Effect.Effect<void, never>
  /** One external command: its exit code and both streams. */
  readonly run: ServiceRunner<R>
}): Effect.Effect<ServiceRestartReceipt, never, FileSystem.FileSystem | R> =>
  Effect.gen(function* () {
    const unit = yield* locate(options)
    if (unit === null) return noUnitReceipt({ platform: options.platform, unit: managedUnit(options) })
    const argv = restartCommand({ flavor: unit.flavor, uid: options.uid })
    yield* options.drain
    const result = yield* options.run(argv)
    if (result.code !== 0)
      return {
        _tag: 'NotRestarted',
        unit,
        problem: `\`${argv.join(' ')}\` answered ${result.code}: ${result.output.trim()}`,
        hint: refusedHint(unit),
      }
    return { _tag: 'Restarted', unit, command: argv.join(' ') }
  })

const flavorName = (flavor: ServiceFlavor): string => (flavor === 'systemd' ? 'systemd --user' : 'launchd agent')

/** The two-line receipt an update prints: what happened to the service, then the one next step. */
const receiptLines = (receipt: ServiceRestartReceipt): ReadonlyArray<string> =>
  receipt._tag === 'Restarted'
    ? [
        `service      restarted ${receipt.unit.label} (${flavorName(receipt.unit.flavor)}) after draining`,
        `next         \`${receipt.command}\`; \`mao server status\` and the served page show the new build`,
      ]
    : [`service      not restarted: ${receipt.problem}`, `next         ${receipt.hint}`]

/**
 * What an update appends to its report once it installed new code: drain, restart the unit that serves this machine, and
 * say which happened — or nothing at all where no unit manages this machine's server. An update on a laptop that runs
 * `mao` in a terminal has no service to restart, and a line about one on every upgrade is noise.
 *
 * The drain is the update's own (`Effect.void` here: the update command already finished, and `mao serve` drains on the
 * SIGTERM the restart sends it), so a fleet drain the caller owns can be added without touching this step.
 */
const afterUpdate = <R = never>(options: {
  readonly platform: string
  readonly userHome: string
  readonly xdgConfigHome: string | undefined
  readonly file?: string
  readonly run: ServiceRunner<R>
}): Effect.Effect<ReadonlyArray<string>, never, FileSystem.FileSystem | R> =>
  Effect.gen(function* () {
    const unit = yield* locate(options)
    if (unit === null) return []
    // A launchd domain is `gui/<uid>/…`: the OS user's id, read through the same runner, so a test sees every spawn.
    const uid = unit.flavor === 'launchd' ? (yield* options.run(['id', '-u'])).output.trim() : ''
    return receiptLines(yield* restartManagedService({ ...options, uid, drain: Effect.void }))
  })

/** The step, its argv and its receipt as one namespace: what the update path calls and the test names. */
export const serveRestart = { managedUnit, restartCommand, restartManagedService, receiptLines, afterUpdate } as const
