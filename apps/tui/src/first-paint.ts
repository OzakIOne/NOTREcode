import { resolveHome } from '@maocode/host'
import { readFileSettings } from '@maocode/runtime-contracts/cli-settings'
import { Effect, type FileSystem, Option, Path } from 'effect'
import type * as Terminal from 'effect/Terminal'
import { FirstFrame } from './app/first-frame.ts'
import { mouseEnabled, parseArguments } from './arguments.ts'

export { Paint } from './render/paint.ts'

/**
 * What a command paints before it has picked a runtime: the frame a previous session left (`FirstFrame.paint`), at the
 * colour depth and with the mouse reporting its own flags and settings ask for. `argv` is the TUI's own argv, so the
 * parser here reads exactly what `main.ts` would; nothing else is loaded — no loop, no screen module, no transport.
 *
 * `false` means this argv draws no frame: `--help`, an unknown flag, or `--url` without a token. The caller then keeps
 * its own answer (usage, or a refusal naming the flag) instead of a frame it would have to take back.
 */
export const firstPaint = (options: {
  readonly argv: ReadonlyArray<string>
  readonly env: Readonly<Record<string, string | undefined>>
}): Effect.Effect<false | { readonly mouse: boolean }, never, FileSystem.FileSystem | Path.Path | Terminal.Terminal> =>
  Effect.gen(function* () {
    const parsed = parseArguments(options.argv, options.env)
    if (parsed._tag !== 'Run') return false
    const path = yield* Path.Path
    const read = yield* Effect.option(readFileSettings({ home: parsed.options.home ?? resolveHome({ env: options.env, path }) }))
    const mouse = mouseEnabled({
      flag: parsed.options.mouse,
      setting: read.pipe(
        Option.map(found => found.settings.tui?.mouse),
        Option.getOrUndefined,
      ),
      env: options.env,
    })
    yield* FirstFrame.paint({
      home: parsed.options.home,
      env: options.env,
      color: parsed.options.color,
      mouse,
      target: parsed.options.url,
    })
    return { mouse }
  })
