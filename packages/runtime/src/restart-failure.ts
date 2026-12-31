import { rotateRequestedLog } from './serve-log.ts'
import { RestartFailure, restartFailurePath } from '@notrecode/runtime-contracts/serve-restart'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(RestartFailure))
const encode = Schema.encodeSync(Schema.fromJsonString(RestartFailure))

const fileOf = (path: Path.Path, home: string) => path.join(home, ...restartFailurePath)

/** The recorded failed restart of `home`'s server, or none. A file that does not decode counts as none. */
const read = Effect.fn('restart failure read')(function* (home: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const text = yield* fs.readFileString(fileOf(path, home)).pipe(Effect.option)

  return Option.flatMap(text, decode)
})

/** Records a restart whose next server stopped before it served. */
const write = Effect.fn('restart failure write')(function* (home: string, failure: RestartFailure) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const file = fileOf(path, home)
  yield* fs.makeDirectory(path.dirname(file), { recursive: true, mode: 0o700 })
  yield* fs.writeFileString(file, encode(failure), { mode: 0o600 })
})

/** Forgets the recorded failure: a server serves now. */
const clear = Effect.fn('restart failure clear')(function* (home: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  yield* fs.remove(fileOf(path, home)).pipe(Effect.ignore)
})

/**
 * What a server that stopped at boot printed, from the log lines it wrote: its last `error:` line and the `hint:` after
 * it (the CLI's error format). None when it printed no error.
 */
const fromOutput = (output: string): Option.Option<{ readonly error: string; readonly hint: string }> => {
  const lines = output.split('\n').map(line => line.trim())
  const at = lines.findLastIndex(line => line.startsWith('error:'))
  if (at < 0) return Option.none()
  const error = (lines[at] ?? '').slice('error:'.length).trim()
  const hintLine = lines.slice(at + 1).find(line => line.startsWith('hint:'))
  return Option.some({ error, hint: hintLine === undefined ? '' : hintLine.slice('hint:'.length).trim() })
}

/**
 * Why a restart failed and what to do, from what the next server printed: its own error and hint when it printed one,
 * else where to read its output. `retry` is how to restart again from where the person is.
 */
const describe = (input: { readonly output: string; readonly log: string; readonly retry: string }): { readonly error: string; readonly hint: string } =>
  Option.match(fromOutput(input.output), {
    onNone: () => ({ error: 'it stopped before it served, printing no error', hint: `Read why in ${input.log}, fix what it reports, then ${input.retry}.` }),
    onSome: said => ({
      error: said.error,
      hint: `${said.hint === '' ? 'Fix what it reports.' : said.hint} Then ${input.retry} (full output: ${input.log}).`,
    }),
  })

/** The log text written since `offset` (bytes): what a server started at that point printed. */
const outputSince = Effect.fn('restart failure output')(function* (log: string, offset: number) {
  const fs = yield* FileSystem.FileSystem
  const bytes = yield* fs.readFile(log).pipe(Effect.orElseSucceed(() => new Uint8Array()))

  return new TextDecoder().decode(bytes.subarray(Math.min(offset, bytes.length)))
})

/** The log's size now, so the output of a server started next can be read alone. */
const prepareLog = Effect.fn('restart failure log size')(function* (log: string) {
  const fs = yield* FileSystem.FileSystem
  yield* rotateRequestedLog(log, fs)
  return yield* fs.stat(log).pipe(
    Effect.map(info => Number(info.size)),
    Effect.orElseSucceed(() => 0),
  )
})

export class RestartFailures {
  static readonly read = read
  static readonly write = write
  static readonly clear = clear
  static readonly fromOutput = fromOutput
  static readonly describe = describe
  static readonly outputSince = outputSince
  static readonly prepareLog = prepareLog
}
