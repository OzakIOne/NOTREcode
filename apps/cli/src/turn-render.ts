import { type Command, Prompt } from 'effect/cli'
import { Effect, Stdio } from 'effect'
import { cliErrors } from './errors.ts'
import { Output } from './output.ts'
import { CliSettings } from './settings.ts'
import type { Decide, Emitted, TurnEvent } from './turn.ts'

/**
 * Human diagnostics for one event (stderr): tool calls, approvals and the run lifecycle. Deltas go to stdout instead.
 * A completed run prints nothing: the command that started it prints `run <id>: completed` itself, and a plain answer
 * then carries one status line, not two.
 */
const diagnosticOf = (event: TurnEvent): string | undefined => {
  switch (event.type) {
    case 'tool_call':
      return `[tool ${event.operationId}]`
    case 'tool_result':
      return event.isError ? '[failed]' : '[done]'
    case 'approval':
      return `[approval needed: ${event.reason}]`
    case 'compacted':
      return `[compacted: pruned ${event.pruned} tool results]`
    case 'run':
      if (event.state === 'completed' && event.reason === null) return undefined
      // The state alone: the failure's own sentence is rendered once, by the command that exits on it.
      return `[run ${event.state}]`
    case 'run_activity':
      return `[run activity ${event.name} ${event.status}]`
    case 'run_compensation':
      return `[run compensation ${event.state}, ${event.steps} step(s)${event.error === null ? '' : `: ${event.error}`}]`
    case 'steer':
      return `[steer ${event.state}${event.mode === 'now' ? ' (now)' : ''}]`
    default:
      return undefined
  }
}

/** The run's own trace: activity steps and the transient states, shown only with `--verbose` (a quiet turn shows its answer). */
const isRunTrace = (event: TurnEvent): boolean =>
  event.type === 'run_activity' || (event.type === 'run' && (event.state === 'queued' || event.state === 'running'))

/** Text mode: the transcript chunk on stdout, the diagnostic line on stderr. */
const textRenderer = (push: (event: TurnEvent) => string) => (emitted: Emitted) =>
  Effect.gen(function* () {
    const out = yield* Output
    const settings = yield* CliSettings
    const chunk = push(emitted.event)
    // With --json, stdout holds only the final document; the text still accumulates for it.
    if (chunk.length > 0 && !settings.json) yield* out.write(chunk)
    const diagnostic = diagnosticOf(emitted.event)
    // RESTING states, approvals and failures always print: they are what the user must see, not the run's own trace.
    if (diagnostic !== undefined && (settings.verbose || !isRunTrace(emitted.event))) yield* out.status(diagnostic)
  })

interface ApprovalPolicy {
  /** `--yes`: approve every parked call. */
  readonly yes: boolean
  /** Prompt on a terminal. False for `--json`/`stream-json`, which never prompt. */
  readonly interactive: boolean
}

/**
 * The one-shot approval policy: `--yes` approves, a terminal asks `y/n`, anything else fails with both non-interactive
 * ways out instead of hanging. The run stays parked, so `mao runs approve` can still answer it.
 */
const oneShotDecide =
  (policy: ApprovalPolicy): Decide<Output | Command.Environment> =>
  (pending, run) =>
    Effect.gen(function* () {
      if (policy.yes) return 'approve' as const
      const stdio = yield* Stdio.Stdio
      const terminal = policy.interactive && (yield* stdio.stdinIsTerminal)
      if (!terminal)
        return yield* cliErrors.failure(
          `the run needs approval for a tool call (${pending.reason}), but stdin is not a terminal`,
          `Re-run with --yes to approve tool calls automatically, or approve it in another shell with \`mao runs approve ${run.runId}\`.`,
        )
      const out = yield* Output
      yield* out.status(`approval needed: ${pending.reason}`)
      const approved = yield* Prompt.run(Prompt.Confirm({ message: 'Approve this call?', initial: false })).pipe(
        Effect.catchTag('QuitError', () => Effect.succeed(false)),
      )
      return approved ? ('approve' as const) : ('reject' as const)
    })

/** How a turn is shown and answered outside the REPL: text-mode rendering and the one-shot approval policy. */
export const turnRender = { diagnosticOf, textRenderer, oneShotDecide }
