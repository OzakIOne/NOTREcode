import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host } from '@notrecode/host'
import { InstallationDirectories } from '@notrecode/runtime-contracts/installation-directories'
import { Cause, Clock, Config, Console, Effect, Exit, FileSystem, Option, Path, Schema, Stdio } from 'effect'
import { FleetConfig, FleetConfigInvalid, type Fleet } from './config.ts'
import { FleetQueue } from './queue.ts'
import { place } from './placement.ts'
import { parseActiveCounts, placeWithQuota, QuotaEvidence, QuotaEvidenceInvalid } from './quota-placement.ts'
import { relayPlan } from './relay.ts'
import { bookmarkGlobArgument } from './import.ts'
import { decideSweep } from './sweep.ts'

/**
 * `node --run fleet -- <command>` is the fleet half of a multi-host landing pipeline: it reads the owner's config, then
 * answers the four questions the shell scripts hardcoded — which hosts exist and what they may run (`hosts`), what is
 * waiting to land (`queue`), where the next sessions fit (`place`), and which argv beams a read-only host's branch home
 * (`relay`). It never lands, never starts an agent and never prints a secret: landing is `notre landing enqueue`, sessions are
 * the owner's agent launch command, and credentials stay in the environment the owner sets.
 */

const usage = `fleet-lead — the multi-host half of the landing pipeline, driven by a config the owner writes.

Usage:
  node --run fleet -- hosts [--json] [--config <file>]
  node --run fleet -- queue list [--queue <file>]
  node --run fleet -- queue add <workspace> [test paths…] [--queue <file>]
  node --run fleet -- place [--need <n>] [--role <role>] [--active <host>=<n>…]
  node --run fleet -- relay <host> <branch…>
  node --run fleet -- bookmark-glob <glob>
  node --run fleet -- sweep <owner> <alive|dead|unknown> <now-ms> <last-activity-ms>
  place also accepts repeated --free-disk <host>=<bytes> readings, and --quota-file <file> --route <id> together to
  gate placement on recorded account quota (a preview: nothing is started or marked dispatched).

The config comes from --config, then NOTRECODE_FLEET_CONFIG, then the platform config directory's
notrecode-fleet/fleet.json ($XDG_CONFIG_HOME, %APPDATA% or ~/.config). Exit codes: 1
unexpected, 2 usage, 3 config, 4 queue. Landing is not this tool: enqueue each
queue line it prints with \`notre landing enqueue\`, and let the landing queue own the cadence.`

class FleetUsage extends Schema.TaggedError<FleetUsage>()('FleetUsage', {
  message: Schema.String,
  hint: Schema.String,
  code: Schema.Number,
}) {}

const usageError = (message: string, hint: string) => new FleetUsage({ message, hint, code: 2 })

const valueFlags = new Set(['--config', '--queue', '--need', '--role', '--active', '--free-disk', '--quota-file', '--route'])

/** Positional words, skipping the value of a known `--flag value` pair and every `--flag=value`. */
const positional = (args: ReadonlyArray<string>) => {
  const words: Array<string> = []
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index] ?? ''
    if (!argument.startsWith('--')) {
      words.push(argument)
      continue
    }
    const [name = ''] = argument.split('=')
    if (valueFlags.has(name) && !argument.includes('=')) index += 1
  }
  return words
}

const flagValues = (args: ReadonlyArray<string>, name: string) => {
  const values: Array<string> = []
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index] ?? ''
    if (argument === name) {
      const value = args[index + 1]
      if (value !== undefined) values.push(value)
      index += 1
      continue
    }
    if (argument.startsWith(`${name}=`)) values.push(argument.slice(name.length + 1))
  }
  return values
}

const flagValue = (args: ReadonlyArray<string>, name: string) => flagValues(args, name)[0]

const configFile = Effect.fn('config file')(function* (args: ReadonlyArray<string>) {
  const path = yield* Path.Path
  const explicit = flagValue(args, '--config')
  if (explicit !== undefined) return explicit
  const fromEnv = yield* Config.String('NOTRECODE_FLEET_CONFIG').pipe(Config.withDefault(''))
  if (fromEnv !== '') return fromEnv
  const home = yield* Config.String('HOME').pipe(Config.withDefault(''))
  // The platform's config directory, the same one every other default in this installation resolves.
  const configDirectory = home === '' ? undefined : InstallationDirectories.platformOf({ env: { HOME: home }, platform: (yield* Host).platform, path }).config
  if (configDirectory === undefined) {
    return yield* Effect.fail(
      new FleetUsage({
        message: 'HOME is unset, so there is no default fleet config path.',
        hint: 'Pass --config <file> or set NOTRECODE_FLEET_CONFIG.',
        code: 3,
      }),
    )
  }

  return path.join(configDirectory, 'notrecode-fleet', 'fleet.json')
})

const loadFleet = Effect.fn('fleet load')(function* (args: ReadonlyArray<string>) {
  const fs = yield* FileSystem.FileSystem
  const file = yield* configFile(args)
  const text = yield* fs.readFileString(file).pipe(
    Effect.catchTag('PlatformError', cause =>
      Effect.fail(
        new FleetUsage({
          message: `No fleet config at ${file}: ${cause.message}`,
          hint: 'Copy tooling/fleet-lead/fleet.example.json to that path and fill in your hosts, or pass --config <file>.',
          code: 3,
        }),
      ),
    ),
  )
  const fleet = yield* FleetConfig.decode(text)

  return { fleet, file }
})

const readOptional = Effect.fn('optional read')(function* (file: string) {
  const fs = yield* FileSystem.FileSystem
  const exit = yield* Effect.exit(fs.readFileString(file))

  return Exit.isSuccess(exit) ? exit.value : ''
})

const hostsCommand = Effect.fn('hosts command')(function* (args: ReadonlyArray<string>) {
  const { fleet, file } = yield* loadFleet(args)
  if (args.includes('--json')) {
    yield* Console.log(JSON.stringify(fleet, null, 2))
    return
  }
  yield* Console.log(`fleet: ${fleet.hosts.length} host(s), ${FleetConfig.totalSessions(fleet)} session(s) — ${file}`)
  if ((fleet.gates ?? []).length > 0) yield* Console.log(`  gates: ${(fleet.gates ?? []).join(' → ')}`)
  for (const host of fleet.hosts) yield* Console.log(`  ${FleetConfig.describeHost(host)}`)
})

const queueFile = Effect.fn('queue file')(function* (fleet: Fleet, args: ReadonlyArray<string>) {
  const explicit = flagValue(args, '--queue')
  if (explicit !== undefined) return explicit
  if (fleet.queue !== undefined) return fleet.queue
  yield* Effect.fail(
    new FleetUsage({
      message: 'No queue file: neither --queue nor a "queue" field in the config.',
      hint: 'Add "queue": "<path>" to the fleet config, or pass --queue <file>.',
      code: 2,
    }),
  )

  return ''
})

const queueCommand = Effect.fn('queue command')(function* (words: ReadonlyArray<string>, args: ReadonlyArray<string>) {
  const { fleet } = yield* loadFleet(args)
  const subcommand = words[0] ?? 'list'
  const file = yield* queueFile(fleet, args)
  const text = yield* readOptional(file)
  if (subcommand === 'list') {
    const { entries, problems } = FleetQueue.parse(text)
    if (problems.length > 0) {
      const detail = problems.map(problem => `line ${problem.line}: ${problem.reason}`).join('; ')
      yield* Effect.fail(
        new FleetUsage({
          message: `The queue at ${file} has ${problems.length} problem(s): ${detail}`,
          hint: 'Fix or remove those lines: each workspace may appear once, as one safe token.',
          code: 4,
        }),
      )
    }
    if (entries.length === 0) {
      yield* Console.log(`queue: empty — ${file}`)
      return
    }
    yield* Console.log(`queue: ${entries.length} workspace(s) — ${file}`)
    for (const entry of entries) {
      yield* Console.log(`  ${entry.workspace}${entry.tests.length === 0 ? '' : `  (${entry.tests.join(' ')})`}`)
    }
    return
  }
  if (subcommand === 'add') {
    const workspace = words[1]
    if (workspace === undefined) {
      yield* Effect.fail(
        usageError('`queue add` needs a workspace name.', 'For example: node --run fleet -- queue add flash-2 plugins/cli-chat/test/chat.test.ts'),
      )
    }
    const entry = { workspace: workspace ?? '', tests: words.slice(2) }
    const fs = yield* FileSystem.FileSystem
    yield* fs.writeFileString(file, FleetQueue.enqueue(text, entry)).pipe(
      Effect.catchTag('PlatformError', cause =>
        Effect.fail(
          new FleetUsage({
            message: `Could not write the queue at ${file}: ${cause.message}`,
            hint: 'Check the path and its permissions, or pass --queue <file>.',
            code: 4,
          }),
        ),
      ),
    )
    yield* Console.log(`queued ${entry.workspace}${entry.tests.length === 0 ? '' : ` (${entry.tests.join(' ')})`}`)
    return
  }
  yield* Effect.fail(usageError(`Unknown queue command "${subcommand}".`, 'Try `queue list` or `queue add <workspace> [tests…]`.'))
})

const usedBy = (active: ReadonlyArray<{ host: string; active: number }>, name: string) => active.find(count => count.host === name)?.active ?? 0

/**
 * Why the last session has nowhere to go, in the one sentence a caller needs: a spent allowance names the moment to ask
 * again, and a projection nobody refreshed says so instead of pretending the fleet is full.
 */
const blockedBecause = (
  result: { blocked: 'capacity' | 'quota-exhausted' | 'quota-unknown' | null; accountReadyAt: number | null; assignments: ReadonlyArray<unknown> },
  route: string,
) => {
  if (result.blocked === 'capacity') return 'no eligible host has both capacity and sufficient reported disk space'
  if (result.blocked === 'quota-unknown') {
    return `no fresh account reading on route "${route}": project --quota-file again from \`notre accounts list\``
  }
  const when =
    result.accountReadyAt === null
      ? 'no reading names when one comes back'
      : `the earliest account comes back at ${new Date(result.accountReadyAt).toISOString()}`
  // A session already placed means the allowance was not all spent: what ran out is an unclaimed account to start another.
  return result.assignments.length > 0 ? `no unclaimed account left on route "${route}"; ${when}` : `every account on route "${route}" is spent; ${when}`
}

/** The operator's projection: a file, decoded strictly, never a call to accounts.list from here. */
const readQuotaEvidence = Effect.fn('fleet.quotaRead')(function* (file: string) {
  const fs = yield* FileSystem.FileSystem
  const text = yield* fs
    .readFileString(file)
    .pipe(
      Effect.catchTag('PlatformError', cause =>
        Effect.fail(
          usageError(
            `No quota readings at ${file}: ${cause.message}`,
            'Write the projection from authorized `notre accounts list` output, one row per host and account, or drop --quota-file to place on capacity alone.',
          ),
        ),
      ),
    )
  return yield* QuotaEvidence.decode(text)
})

const placeCommand = Effect.fn('place command')(function* (args: ReadonlyArray<string>) {
  const { fleet } = yield* loadFleet(args)
  const rawNeed = flagValue(args, '--need') ?? '1'
  const need = Number.parseInt(rawNeed, 10)
  if (!Number.isSafeInteger(need) || need < 1) {
    yield* Effect.fail(usageError(`--need must be a positive whole number, got "${rawNeed}".`, 'For example: --need 6'))
  }
  const active = yield* parseActiveCounts(flagValues(args, '--active'))
  const freeDisk: Array<{ host: string; bytes: number }> = []
  const diskFlagPresent = args.some(arg => arg === '--free-disk' || arg.startsWith('--free-disk='))
  const diskReadings = flagValues(args, '--free-disk')
  if (diskFlagPresent && diskReadings.length === 0) {
    return yield* Effect.fail(usageError('Missing disk reading.', 'Use --free-disk host=bytes.'))
  }
  for (const pair of diskReadings) {
    const match = /^([^=]+)=(\d+)$/.exec(pair)
    const bytes = Number(match?.[2])
    if (!match || !Number.isSafeInteger(bytes)) {
      return yield* Effect.fail(usageError(`Invalid disk reading "${pair}".`, 'Use --free-disk host=bytes with a non-negative whole byte count.'))
    }
    if (!fleet.hosts.some(host => host.name === match[1]) || freeDisk.some(disk => disk.host === match[1])) {
      return yield* Effect.fail(usageError(`Unknown or duplicate disk host "${match[1]}".`, 'Provide each configured host at most once.'))
    }
    freeDisk.push({ host: match[1] ?? '', bytes })
  }
  const role = flagValue(args, '--role')
  const quotaFile = flagValue(args, '--quota-file')
  const route = flagValue(args, '--route')
  if ((quotaFile === undefined) !== (route === undefined)) {
    return yield* Effect.fail(
      usageError(
        '--quota-file and --route go together.',
        'Pass both to gate placement on recorded quota (--quota-file <file> --route <id>), or neither for the capacity-only answer.',
      ),
    )
  }
  const targets = { hosts: fleet.hosts, active, freeDisk: diskFlagPresent ? freeDisk : undefined, need: need < 1 ? 1 : need, role }
  if (quotaFile !== undefined && route !== undefined) {
    const evidence = yield* readQuotaEvidence(quotaFile)
    const now = yield* Clock.currentTimeMillis
    const result = yield* placeWithQuota({ ...targets, route, readings: evidence.readings, now })
    for (const [index, assignment] of result.assignments.entries()) yield* Console.log(`session ${index + 1} → ${assignment.host} · ${assignment.account}`)
    if (result.unplaced > 0) yield* Console.log(`unplaced ${result.unplaced}: ${blockedBecause(result, route)}`)
    for (const name of result.unknown) yield* Console.log(`warning: active count names "${name}", which is not in the config`)
    for (const name of result.invalidCounts) yield* Console.log(`warning: the active count for "${name}" could not be read, so it carries no room`)
    for (const host of fleet.hosts) yield* Console.log(`  ${host.name}: ${usedBy(active, host.name)}/${host.sessions}`)
    yield* Console.log('preview only: the launch needs a fresh reading and the same account binding')
    return
  }
  const placement = place(targets)
  for (const [index, host] of placement.assignments.entries()) yield* Console.log(`session ${index + 1} → ${host}`)
  if (placement.unplaced > 0) yield* Console.log(`unplaced ${placement.unplaced}: no eligible host has both capacity and sufficient reported disk space`)
  for (const name of placement.unknown) yield* Console.log(`warning: active count names "${name}", which is not in the config`)
  for (const name of placement.invalidCounts) yield* Console.log(`warning: the active count for "${name}" could not be read, so it carries no room`)
  for (const host of fleet.hosts) yield* Console.log(`  ${host.name}: ${usedBy(active, host.name)}/${host.sessions}`)
})

const relayCommand = Effect.fn('relay command')(function* (words: ReadonlyArray<string>, args: ReadonlyArray<string>) {
  const { fleet } = yield* loadFleet(args)
  const name = words[0]
  if (name === undefined) {
    return yield* Effect.fail(usageError('`relay` needs a host and at least one branch.', `Configured hosts: ${FleetConfig.hostNames(fleet).join(', ')}`))
  }
  const host = FleetConfig.findHost(fleet, name ?? '')
  if (host === undefined) {
    return yield* Effect.fail(usageError(`No host named "${name}".`, `Configured hosts: ${FleetConfig.hostNames(fleet).join(', ')}`))
  }
  const branches = words.slice(1)
  if (branches.length === 0) {
    return yield* Effect.fail(usageError('`relay` needs at least one branch to beam home.', 'For example: node --run fleet -- relay alpha flash-2'))
  }
  const plan = relayPlan(host, branches, fleet.relaySkip ?? [])
  for (const argv of plan.run) yield* Console.log(`run: ${argv.join(' ')}`)
  for (const skipped of plan.skipped) yield* Console.log(`skip ${skipped.branch}: ${skipped.reason}`)
  if (plan.run.length === 0) yield* Console.log('nothing to relay')
})

const program = Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  const words = positional(args)
  const command = words[0]
  if (command === undefined || args.includes('--help') || args.includes('-h')) {
    yield* Console.log(usage)
    return
  }
  const rest = words.slice(1)
  switch (command) {
    case 'bookmark-glob':
      if (rest.length !== 1) return yield* Effect.fail(usageError('Provide one bookmark glob.', 'Example: bookmark-glob "agent-*"'))
      return yield* Console.log(bookmarkGlobArgument({ glob: rest[0] ?? '' }))
    case 'sweep': {
      const [owner, state, nowRaw, activityRaw] = rest
      if (rest.length !== 4 || !['alive', 'dead', 'unknown'].includes(state ?? '') || !/^\d+$/.test(nowRaw ?? '') || !/^\d+$/.test(activityRaw ?? '')) {
        return yield* Effect.fail(usageError('Invalid sweep inputs.', 'Use sweep <owner> <alive|dead|unknown> <now-ms> <last-activity-ms>.'))
      }
      return yield* Console.log(
        decideSweep({ owner: owner ?? null, alive: state === 'unknown' ? null : state === 'alive', now: Number(nowRaw), lastActivity: Number(activityRaw) }),
      )
    }
    case 'hosts':
      return yield* hostsCommand(args)
    case 'queue':
      return yield* queueCommand(rest, args)
    case 'place':
      return yield* placeCommand(args)
    case 'relay':
      return yield* relayCommand(rest, args)
    default:
      yield* Effect.fail(usageError(`Unknown command "${command}".`, 'Try hosts, queue, place or relay; --help lists every command.'))
  }
})

const codeOf = (error: unknown) => {
  if (error instanceof FleetConfigInvalid) return 3
  if (error instanceof QuotaEvidenceInvalid) return 2
  if (error instanceof FleetUsage) return error.code
  return 1
}

const explain = (error: unknown) => {
  if (error instanceof FleetConfigInvalid) return `\nfleet-lead: ${error.message}\nhint: ${error.hint}\n`
  if (error instanceof FleetUsage) return `\nfleet-lead: ${error.message}\nhint: ${error.hint}\n`
  if (error instanceof QuotaEvidenceInvalid) return `\nfleet-lead: ${error.message}\nhint: ${error.hint}\n`
  return `\nfleet-lead: ${String(error)}\n`
}

NodeRuntime.runMain(
  program.pipe(
    Effect.tapError(error => Console.error(explain(error))),
    Effect.provide(NodeServices.layer),
  ),
  {
    disableErrorReporting: true,
    teardown: (exit, onExit) => {
      if (Exit.isSuccess(exit)) {
        onExit(0)
        return
      }
      onExit(codeOf(Option.getOrUndefined(Cause.findErrorOption(exit.cause))))
    },
  },
)
