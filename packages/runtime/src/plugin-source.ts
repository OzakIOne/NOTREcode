import { Effect, FileSystem, Path } from 'effect'
import type { QuarantinedInstall } from '@notrecode/runtime-contracts/services'
import { contentDirectory, type InstalledPin, installedPins, listFiles } from './content-hash.ts'

/**
 * Which file of a plugin is the source a person edits, and which is what a build wrote (plans/work/plugin-source.md,
 * "One source rule at every boundary"). One rule, read on both sides: the plugin manager refuses a tree without source
 * when it installs, updates, syncs or restores one, and the boot quarantines an installed plugin that arrived before
 * that rule and carries only output. Nothing here is imported, evaluated or fetched: the files are read, and nothing is
 * written.
 */

/** Folders a build writes into, read to name the file an entry came from: `dist/main.js` reads as `src/main.ts`. */
const buildFolders = new Set(['dist', 'build', 'out', 'lib'])

/**
 * What a person edits: TypeScript, TSX and JSX. A `.d.ts` is generated from the code beside it and a `vite.config.ts`
 * configures a build, so neither is the source of an entry.
 */
const editableFile = /(?<!\.d)\.(?:ts|tsx|mts|cts|jsx)$/u
const configFile = /(?:^|\/)[^/]*\.config\.[a-z]+$/u

const longLine = 1_000

/** Patterns a bundle leaves behind, by bundler: a match flags the file for inspection and refuses nothing. */
const wrappers: ReadonlyArray<{ readonly pattern: RegExp; readonly reason: string }> = [
  { pattern: /__webpack_require__|webpackBootstrap|webpackChunk/u, reason: 'looks like a webpack bundle' },
  { pattern: /__esm\(|__commonJS\(|__toESM\(/u, reason: 'looks like an esbuild bundle' },
  { pattern: /createCommonjsModule|__rollup/u, reason: 'looks like a rollup bundle' },
]

/** Whether what imports may point at is source a person edits: not a declaration, not a config file. */
const isEditable = (file: string): boolean => editableFile.test(file) && !configFile.test(file)

/** A file in a `src` folder that is not itself inside a build folder: output written under `dist/src/` is not source. */
const inSourceFolder = (file: string): boolean => {
  const segments = file.split('/').slice(0, -1)
  const source = segments.lastIndexOf('src')
  return source !== -1 && !segments.slice(0, source).some(segment => buildFolders.has(segment))
}

/** The names a built entry came from: the same file under the `src` folder beside its build folder. */
const mirroredSource = (built: string): ReadonlyArray<string> => {
  const segments = built.split('/')
  const folder = segments.findIndex(segment => buildFolders.has(segment))
  const prefix = folder <= 0 ? [] : segments.slice(0, folder)
  const base = (segments[segments.length - 1] ?? 'main.js').replace(SourceRule.builtFile, '')
  return ['.ts', '.tsx', '.mts', '.cts', '.jsx'].map(extension => [...prefix, 'src', `${base}${extension}`].join('/'))
}

/** The rule, as one namespace: the manager reads it to refuse a tree, the boot to keep one out. */
export class SourceRule {
  /**
   * The folders whose name is itself evidence of a build. `lib` is not one: a hand-written `lib/main.js` is ordinary
   * source. A file's own text saying it is a bundle, a source map comment or a minified line is the other evidence.
   */
  static readonly outputFolders = new Set(['dist', 'build', 'out'])

  /** What a build writes: a JavaScript module, and the only file kind an install can supply in place of its source. */
  static readonly builtFile = /\.(?:js|mjs|cjs)$/u

  /** The file a person would edit beside a build folder: `dist/main.js` needs `src/main.ts`. */
  static readonly editablePath = (built: string): string => {
    const segments = built.split('/')
    const folder = Math.max(
      segments.findIndex(segment => buildFolders.has(segment)),
      0,
    )
    const base = (segments[segments.length - 1] ?? 'main.js').replace(SourceRule.builtFile, '')
    return [...segments.slice(0, folder), 'src', `${base}.ts`].join('/')
  }

  /** The source a built entry came from: its own name under the `src` folder, or else an editable file in a source folder. */
  static readonly sourceOf = (built: string, files: ReadonlySet<string>): string | undefined => {
    const mirrored = mirroredSource(built).find(candidate => files.has(candidate))
    if (mirrored !== undefined) return mirrored
    return [...files].sort((left, right) => left.localeCompare(right)).find(file => isEditable(file) && inSourceFolder(file))
  }

  /** What one file's text looks like enough of a build to be worth a look, in plain words. */
  static readonly outputSigns = (text: string): ReadonlyArray<string> => {
    const reasons: Array<string> = []
    if (text.split('\n').some(line => line.length > longLine)) reasons.push('has a line over 1 000 characters, as a minified file does')
    if (/\/\/# sourceMappingURL=/u.test(text)) reasons.push('ends with a //# sourceMappingURL comment, as built output does')
    for (const wrapper of wrappers) {
      if (!wrapper.pattern.test(text)) continue
      reasons.push(wrapper.reason)
      break
    }
    return reasons
  }
}

/**
 * Whether an installed tree is built output only, and which file to edit instead: its entry is a JavaScript module, the
 * tree carries no source beside it, and either the entry sits in a build folder or its own text reads like a build. A
 * hand-written `lib/main.js` is ordinary source, and a tree with any source is not output only.
 */
const outputOnlyEntry = (input: {
  readonly entry: string
  readonly files: ReadonlySet<string>
  /** The entry's own text, when it could be read. */
  readonly text: string
}): { readonly entry: string; readonly editable: string } | undefined => {
  if (!input.files.has(input.entry) || !SourceRule.builtFile.test(input.entry)) return undefined
  if (SourceRule.sourceOf(input.entry, input.files) !== undefined) return undefined
  const evidence = SourceRule.outputSigns(input.text).length > 0 || input.entry.split('/').some(segment => SourceRule.outputFolders.has(segment))
  return evidence ? { entry: input.entry, editable: SourceRule.editablePath(input.entry) } : undefined
}

/** The line a person reads in `plugins list`: what is wrong, and the two commands that answer it. */
const quarantineOf = (id: string, found: { readonly entry: string; readonly editable: string }): QuarantinedInstall => ({
  note: `${id} is quarantined: it arrived without the source a person edits, and its files are built output only (${found.entry}, and no ${found.editable} beside it), so none of it loads.`,
  hint: `Reinstall it from a release that carries its source (\`notre plugins update ${id}\`), or remove it (\`notre plugins remove ${id}\`).`,
})

/**
 * The installed plugins the boot keeps out (plans/work/plugin-source.md, item 5): an entry installed before the source
 * rule, whose locked tree is built output only. Read from `plugins.lock.json` and the files it pins, before discovery,
 * and never fetched: the bytes, the edits, the configuration and the history stay where they are, so a person can
 * reinstall from source or remove the plugin. A tree nobody can read is not judged here. The boot asks about the
 * plugins it loads; `plugins enable` asks about the one it is about to switch on, which the boot never judged.
 */
export const quarantinedInstalls = Effect.fn('installed quarantine')(function* (input: {
  readonly home: string
  /** The installed plugins to judge: what the boot would load, or the one plugin a switch is written for. */
  readonly ids: ReadonlyArray<string>
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const pins = yield* installedPins(input.home).pipe(Effect.orElseSucceed((): Readonly<Record<string, InstalledPin>> => ({})))
  const judged = yield* Effect.forEach(
    input.ids,
    id =>
      Effect.gen(function* () {
        const pin = pins[id]
        if (pin === undefined) return undefined
        const root = path.join(input.home, 'plugins', id, contentDirectory(pin.integrity))
        if (!(yield* fs.exists(root))) return undefined
        const entry = pin.entry.replace(/^\.\//u, '')
        const files = new Set(yield* listFiles(root))
        const text = files.has(entry) ? yield* fs.readFileString(path.join(root, entry)) : ''
        const found = outputOnlyEntry({ entry, files, text })

        return found === undefined ? undefined : ([id, quarantineOf(id, found)] as const)
      }).pipe(Effect.orElseSucceed(() => undefined)),
    { concurrency: 4 },
  )
  const quarantined: Record<string, QuarantinedInstall> = {}
  for (const one of judged) if (one !== undefined) quarantined[one[0]] = one[1]

  return quarantined
})
