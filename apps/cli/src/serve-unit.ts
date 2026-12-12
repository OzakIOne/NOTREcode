import { captureProcess } from '@maocode/kernel/bounded-output'
import { Config, Effect, Option } from 'effect'

/**
 * A `mao serve` a service manager runs (`mao serve install`) stays under it across a takeover (owner via the lead,
 * 2026-12-11): a successor that left the unit would leave it inactive, so a crash or a reboot would bring back the old
 * build, or nothing. The unit names itself in `NOTRECODE_SERVE_UNIT`, which every server it runs records.
 *
 * systemd: the successor starts inside the unit (the running server starts it, so it shares the unit's cgroup), and once
 * the successor passed its probation the old server, still the unit's main process, hands it the main pid
 * (`MAINPID=` through `systemd-notify`, which `NotifyAccess=all` lets a member of the cgroup send). launchd has no such
 * handover: the agent is restarted (`launchctl kickstart -k`), so the old server drains and launchd starts the new one.
 */

/** The variable the unit sets: its label (`maocode-serve.service`, `com.maocode.serve`). */
const variable = 'NOTRECODE_SERVE_UNIT'

const optionalVariable = (name: string) => Config.option(Config.String(name)).pipe(Effect.orElseSucceed(() => Option.none<string>()))

/** The label of the unit that runs this process, `undefined` when none does. */
const current = Effect.map(optionalVariable(variable), Option.getOrUndefined)

/**
 * systemd only: make `pid` the unit's main process. Does nothing outside a unit that accepts notifications (no
 * `NOTIFY_SOCKET`), and a refused notification is a warning: the server keeps serving, unsupervised, as before.
 */
const handMainPid = Effect.fn('serve unit main pid')(
  function* (pid: number) {
    if (Option.isNone(yield* optionalVariable('NOTIFY_SOCKET'))) return
    const run = yield* captureProcess({ command: 'systemd-notify', args: [`MAINPID=${String(pid)}`], timeout: '10 seconds', maxBytes: 4096 })
    if (run.exitCode !== 0) yield* Effect.logWarning(`serve unit: systemd-notify MAINPID=${String(pid)} answered ${String(run.exitCode)}: ${run.stderr.trim()}`)
  },
  Effect.catchCause(cause => Effect.logWarning('serve unit: could not hand the unit main pid to the successor', cause)),
)

/** launchd only: restart the agent, which drains this home's server and starts the one the agent names. */
const kickstart = Effect.fn('serve unit kickstart')(function* (label: string) {
  const uid = (yield* captureProcess({ command: 'id', args: ['-u'], timeout: '5 seconds', maxBytes: 64 })).stdout.trim()
  return yield* captureProcess({ command: 'launchctl', args: ['kickstart', '-k', `gui/${uid}/${label}`], timeout: '60 seconds', maxBytes: 16 * 1024 })
})

export const serviceUnit = { variable, current, handMainPid, kickstart } as const
