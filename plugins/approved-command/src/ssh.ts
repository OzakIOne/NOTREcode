/* oxlint-disable antislop/no-export-bag -- one dialler: the arguments, the one process and the words a failure carries are read as a set by every operation that reaches a machine. */
import { Ssh } from '@notrecode/compute/ssh'
import { runOnce, type ProgramOutcome } from './child.ts'
import { ApprovedCommandFailure } from './contracts.ts'
import type { ApprovedCommandPrograms } from './programs.ts'
import { ChildProcessSpawner } from 'effect/process'
import { Effect, Scope } from 'effect'

/**
 * How this repository starts `ssh`: the arguments of `@notrecode/compute/ssh` (BatchMode, a connect timeout, one script
 * as the last word, no local shell), never a password question. A machine is reached by the name the settings give it.
 */

/** The ssh arguments for one machine: the same ones compute-ssh uses, so a machine behaves the same in both. */
export const sshArgs = (input: { readonly machine: string; readonly target: string; readonly connectSeconds: number; readonly script: string }) =>
  Ssh.args({ host: { name: input.machine, target: input.target }, connectTimeoutSeconds: input.connectSeconds, script: input.script })

/**
 * One ssh process for one script. `stdin` carries a file's bytes to `cat > file` on the other side, so no file and no
 * secret rides a command line; `what` and `hint` are the words a person reads when the machine does not answer.
 */
export const runSsh = (input: {
  readonly programs: ApprovedCommandPrograms
  readonly machine: string
  readonly target: string
  readonly script: string
  readonly stdin?: Uint8Array | undefined
  readonly timeoutMs: number
  readonly what: string
  readonly hint: string
}): Effect.Effect<ProgramOutcome, ApprovedCommandFailure, Scope.Scope | ChildProcessSpawner.ChildProcessSpawner> =>
  runOnce({
    program: input.programs.ssh,
    args: sshArgs({
      machine: input.machine,
      target: input.target,
      connectSeconds: input.programs.connectSeconds,
      script: input.script,
    }),
    ...(input.stdin === undefined ? {} : { stdin: input.stdin }),
    timeoutMs: input.timeoutMs,
    what: input.what,
    hint: input.hint,
  })

/** One script that must exit 0; its own last words become the failure when it does not. */
export const requireSuccess = (outcome: ProgramOutcome, input: { readonly what: string; readonly hint: string }) =>
  outcome.exitCode === 0
    ? Effect.succeed(outcome)
    : Effect.fail(
        new ApprovedCommandFailure({
          message: `${input.what} exited ${outcome.exitCode}: ${outcome.stderr.trim().split('\n').slice(-3).join(' | ') || outcome.stdout.trim().slice(-300) || 'no output'}`,
          hint: input.hint,
        }),
      )

/** One word as a POSIX shell word: single-quoted, with embedded quotes closed and escaped. */
export const shellWord = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`
