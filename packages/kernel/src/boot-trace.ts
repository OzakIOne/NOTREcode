import { Duration, Effect, Layer } from 'effect'

/** One row of the opt-in boot phase table (`NOTRECODE_BOOT_TRACE=1`). */
interface BootPhase {
  /** What the row measures: `pre-runtime`, `plugin setup` (one row per plugin, `detail` names it; serial under the trace, so own time, while an untraced boot stays concurrent), `plugin setups` (the wall around every setup), `registry build`, … */
  readonly phase: string
  readonly millis: number
  /** The plugin a `plugin setup` row belongs to; nothing for a phase that happens once. */
  readonly detail?: string
}

/**
 * The switch, armed by the host before it starts this process's runtime (`apps/cli/src/main.ts` reads the one variable).
 * It stays a module flag rather than an Effect service: a row must be recordable before the runtime exists, and a boot
 * is one-shot, so nothing here is shared across scopes or threads.
 */
let tracing = false
let rows: Array<BootPhase> | undefined

const on = (): boolean => tracing

/** Milliseconds since this process started: what `pre-runtime` and the total row measure from. */
const sinceSpawn = (): number => Date.now() - performance.timeOrigin

const record = (phase: string, millis: number, detail: string | undefined): void => {
  rows ??= []
  rows.push(detail === undefined ? { phase, millis } : { phase, millis, detail })
}

/**
 * The phases a `mao` one-shot spends its start in: pre-runtime, plugin resolution, each plugin's setup, the registry
 * build, config decode, the DB open, and command dispatch. `NOTRECODE_BOOT_TRACE=1` prints the table to stderr when the
 * command ends; otherwise a call site keeps the effect it had: no span, no allocation, one boolean compare on a path
 * that runs once per boot. It is a startup measurement, so it lives beside the kernel it measures and never on an
 * operation's hot path.
 */
export class BootTrace {
  /** Arms the trace. Called once, before the runtime this process measures starts. */
  static enable(): void {
    tracing = true
  }

  static enabled(): boolean {
    return on()
  }

  /**
   * Disarms the trace and drops the rows, for the one caller a one-shot boot cannot serve: a test that must observe a
   * boot without the trace. Test files share one module graph (`isolate: false`), so an earlier file in the same worker
   * may already have armed this module.
   */
  static forget(): void {
    tracing = false
    rows = undefined
  }

  /** Times `effect` as one row. `detail` is a value the caller already holds (a plugin id): passing it costs no work. */
  static phase<A, E, R>(phase: string, effect: Effect.Effect<A, E, R>, detail?: string): Effect.Effect<A, E, R> {
    return on()
      ? Effect.timed(effect).pipe(
          Effect.tap(([elapsed]) => Effect.sync(() => record(phase, Duration.toMillis(elapsed), detail))),
          Effect.map(([, result]) => result),
        )
      : effect
  }

  /** A row for a boundary no effect wraps: `pre-runtime`, measured from the moment the process started. */
  static instant(phase: string): void {
    if (on()) record(phase, sinceSpawn(), undefined)
  }

  /** Times building `layer` as one row (the SQLite connection opens when its layer builds). */
  static layer<A, E, R>(phase: string, layer: Layer.Layer<A, E, R>): Layer.Layer<A, E, R> {
    return on()
      ? Layer.unwrap(
          Effect.gen(function* () {
            const scope = yield* Effect.scope
            const context = yield* BootTrace.phase(phase, Layer.buildWithScope(layer, scope))
            return Layer.succeedContext(context)
          }),
        )
      : layer
  }

  /** The table, or `''` when tracing is off or nothing was recorded. The caller writes it, to stderr. */
  static report(): string {
    if (rows === undefined || rows.length === 0) return ''
    const width = Math.max(...rows.map(row => row.phase.length), 'total'.length) + 2
    const line = (phase: string, millis: number, detail?: string) =>
      `  ${phase.padEnd(width)}${millis.toFixed(1).padStart(7)}${detail === undefined ? '' : `  ${detail}`}`
    return ['mao boot phases (ms) · NOTRECODE_BOOT_TRACE=1', ...rows.map(row => line(row.phase, row.millis, row.detail)), line('total', sinceSpawn())].join(
      '\n',
    )
  }
}
