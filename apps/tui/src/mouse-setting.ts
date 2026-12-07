import { resolveHome } from '@maocode/host'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'

const TuiSection = Schema.Struct({ tui: Schema.optional(Schema.Struct({ mouse: Schema.optional(Schema.Boolean) })) })
const decodeInstallation = Schema.decodeUnknownOption(Schema.fromJsonString(TuiSection))

/**
 * `tui.mouse` from `<home>/config.json` (home: `--home`, else `MAOCODE_HOME`, else `$HOME/.maocode`), read without
 * booting the runtime so the first frame stays instant. Missing or unreadable means unset (the default, on).
 */
export const readMouseSetting = (options: { readonly home: string | undefined; readonly env: Readonly<Record<string, string | undefined>> }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const home = options.home ?? resolveHome({ env: options.env, path })
    if (home === undefined) return undefined
    const text = yield* fs.readFileString(path.join(path.resolve(home), 'config.json'))
    return Option.getOrUndefined(Option.flatMap(decodeInstallation(text), document => Option.fromUndefinedOr(document.tui?.mouse)))
  }).pipe(Effect.orElseSucceed(() => undefined))
