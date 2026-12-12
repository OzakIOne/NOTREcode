import { localInvocation } from '@maocode/runtime'
import { detectColorDepth, kernelConnection, openTuiReplay, processInput, runTui, startTuiRecording, tuiReplayProjectors } from '@maocode/tui'
import type { ColorDepth } from '@maocode/tui'
import { Config, Effect, FileSystem, Option, Path } from 'effect'
import * as Terminal from 'effect/Terminal'
import { cliErrors } from '../errors.ts'
import { Output } from '../output.ts'
import { rawTerminal } from '../raw-terminal.ts'
import { withCliRuntime } from '../runtime.ts'
import { version } from '../version.ts'
import { TextKit } from '@maocode/runtime-contracts/text'

/**
 * `mao replay`: the two surfaces a person needs to keep and share what happened. `record` runs the real TUI with the
 * session written through `@maocode/tui`'s recorder — every call, answer, input and frame — so the file opens later
 * without this machine, this home or a kernel. `play` opens that file in the TUI player: the recorded frames drawn full
 * screen, with play/pause, step and jump, and no connection at all.
 *
 * A recording is scrubbed by the projectors in `apps/tui/src/replay/scene.ts`: an operation's declared fields are written,
 * everything else is dropped and named as a gap, and a value that is not plain JSON is a gap rather than a redacted
 * marker. A `.maoreplay` is a data artifact, never executable, and nothing here can reach a network.
 */

/** The depth a bare `--color` or no flag resolves to: `NO_COLOR`, `COLORTERM` and `TERM`, read like `mao tui` does. */
const sourceColor: Effect.Effect<ColorDepth> = Effect.gen(function* () {
  const names = ['NO_COLOR', 'COLORTERM', 'TERM'] as const
  const values = yield* Effect.forEach(names, name =>
    Config.option(Config.String(name)).pipe(Effect.map(value => [name, Option.getOrUndefined(value)] as const)),
  )
  return detectColorDepth(Object.fromEntries(values))
}).pipe(Effect.orElseSucceed(() => detectColorDepth({})))

const colorDepth = (flag: string | undefined): Effect.Effect<ColorDepth> => {
  if (flag === 'truecolor' || flag === '256' || flag === '16' || flag === 'none') return Effect.succeed(flag)
  return sourceColor
}

/** This installation's home, so a recording without `--out` lands beside the rest of this machine's data. */
const homeOf = Effect.gen(function* () {
  const path = yield* Path.Path
  const explicit = Option.getOrUndefined(yield* Config.option(Config.String('NOTRECODE_HOME')).pipe(Effect.orElseSucceed(() => Option.none<string>())))
  if (explicit !== undefined && explicit !== '') return path.resolve(explicit)
  const home = Option.getOrUndefined(yield* Config.option(Config.String('HOME')).pipe(Effect.orElseSucceed(() => Option.none<string>())))
  return home === undefined || home === '' ? path.resolve('.maocode') : path.join(home, '.maocode')
})

export interface ReplayRecordOptions {
  /** The file to write; omitted writes `<home>/replays/<timestamp>.maoreplay`. */
  readonly out: string | undefined
  readonly color: string | undefined
  /** `--mouse` / `--no-mouse`; undefined keeps the TUI's default (on). */
  readonly mouse: boolean | undefined
}

/** One field a capture could not write, in terms safe to show: an operation name and a field path, never a value. */
const gapLine = (gap: { readonly operation: string; readonly field: string; readonly reason: string }) => `  gap ${gap.operation}.${gap.field}: ${gap.reason}`

/**
 * `mao replay record`: the real TUI, recorded. The session ends where the person ends it, and the archive is written
 * then — never mid-call, because the recorder waits for the loop to settle before it writes its footer.
 */
export const record = (options: ReplayRecordOptions) =>
  withCliRuntime(({ kernel, runtime, project }) =>
    Effect.gen(function* () {
      const out = yield* Output
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const color = yield* colorDepth(options.color)
      const target = options.out ?? path.join(yield* homeOf, 'replays', `${new Date().toISOString().replace(/[:.]/gu, '-')}.maoreplay`)
      const file = path.resolve(target)
      yield* fs.makeDirectory(path.dirname(file), { recursive: true })
      const terminal = yield* Terminal.Terminal
      const columns = yield* terminal.columns
      const rows = yield* terminal.rows
      const size = { columns: columns > 0 ? columns : 80, rows: rows > 0 ? rows : 24 }
      const recording = yield* startTuiRecording({
        size,
        projectors: tuiReplayProjectors,
        producer: { name: 'mao tui', revision: version },
      })
      const participant = runtime.config.participant
      const connection = kernelConnection({ kernel, participant, invocation: () => localInvocation({ participant, project }) })
      yield* out.status(`recording this session to ${file}; quit with q or ctrl+c when the replay should end`)
      yield* runTui({
        connection: recording.connection(connection),
        color,
        mouse: options.mouse ?? true,
        input: processInput,
        onMessage: recording.onMessage,
        onFrame: (frame, model, bytes) => recording.onFrame(frame, model, bytes),
      }).pipe(Effect.provide(rawTerminal))
      // A session that stopped between a message and the call it starts cannot be closed: the recorder reports it, and
      // the archive it writes carries that gap instead of pretending the last call has an answer.
      const settled = yield* recording.settled({ timeoutMs: 5_000 }).pipe(Effect.exit)
      const outcome = yield* recording.finish({ durationMillis: 0 })
      if (outcome.kind !== 'written')
        return yield* cliErrors.failure(
          `the recording could not be written: ${outcome.error.message}`,
          'Nothing was written. Run `mao replay record --out <file>` again and quit the TUI with q or ctrl+c.',
          'invalid_value',
        )
      yield* fs.writeFileString(file, outcome.bytes)
      const gaps = yield* recording.gaps
      yield* out.line(file)
      yield* out.status(gaps.length === 0 ? 'every call recorded' : `${TextKit.plural({ count: gaps.length, one: 'gap' })}: the bytes say so`)
      yield* Effect.forEach(gaps, gap => out.line(gapLine(gap)), { discard: true })
      if (settled._tag === 'Failure') yield* out.status('the session may have stopped mid-call: play it and check the last frame')
    }),
  )

export interface ReplayPlayOptions {
  readonly file: string
  readonly color: string | undefined
  /** How long one frame stays while playing, in milliseconds. */
  readonly frameMillis: number | undefined
}

/**
 * `mao replay play <file>`: the recording, not the machine. Every answer comes from the archive, so the frames are what
 * the session drew, at the depth this terminal has; the player never opens a connection.
 */
export const play = (options: ReplayPlayOptions) =>
  Effect.gen(function* () {
    const out = yield* Output
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const file = path.resolve(options.file)
    const exists = yield* fs.exists(file)
    if (!exists)
      return yield* cliErrors.failure(
        `${options.file} does not exist`,
        'Record one with `mao replay record`, or ask for the `.maoreplay` a bug report attached.',
        'not_found',
      )
    const archive = yield* fs
      .readFileString(file)
      .pipe(
        Effect.mapError(() =>
          cliErrors.failure(`could not read ${options.file}`, 'Check the path and its permissions, then run `mao replay play` again.', 'not_found'),
        ),
      )
    const color = yield* colorDepth(options.color)
    yield* out.status(`${path.basename(file)}: space play/pause, ← → step, home/end first/last, q quit`)
    const player = { archive, name: path.basename(file), color }
    const viewer = yield* openTuiReplay(options.frameMillis === undefined ? player : { ...player, frameMillis: options.frameMillis }).pipe(
      Effect.provide(rawTerminal),
    )
    yield* out.line(`${path.basename(file)}: ${TextKit.plural({ count: viewer.frames.length, one: 'frame' })} replayed offline`)
    return viewer
  })

/** The command's exports, grouped so the module has one entry point. */
export const replay = { record, play }
