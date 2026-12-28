import { Effect, type FileSystem, Option, type Path, Schema } from 'effect'
import { AgentPreset, type PresetEntry, type PresetSource } from './contracts.ts'
import { builtinPresets } from './builtin-presets.ts'

/** Where the file layers live for one call; `project: null` (no project, or not trusted) skips the project layer. */
export interface PresetLocations {
  readonly home: string | null
  readonly project: string | null
  readonly projectTrusted: boolean
}

interface Skipped {
  readonly file: string
  readonly reason: string
}

const decodeFile = Schema.decodeUnknownEffect(Schema.fromJsonString(AgentPreset))

const directoryOf = (path: Path.Path, locations: PresetLocations, where: 'home' | 'project') =>
  where === 'home'
    ? locations.home === null
      ? null
      : path.join(locations.home, 'agents')
    : locations.project === null
      ? null
      : path.join(locations.project, '.notrecode', 'agents')

const readLayer = Effect.fn('layer read')(function* (options: { readonly fs: FileSystem.FileSystem; readonly path: Path.Path; readonly directory: string }) {
  const names = (yield* options.fs.readDirectory(options.directory).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))).filter(name =>
    name.endsWith('.json'),
  )
  const read = yield* Effect.forEach([...names].sort(), name =>
    Effect.gen(function* () {
      const file = options.path.join(options.directory, name)
      const text = yield* Effect.option(options.fs.readFileString(file))
      if (Option.isNone(text)) return { _tag: 'Skipped' as const, file, reason: 'unreadable: check the file permissions' }
      const decoded = yield* Effect.result(decodeFile(text.value))

      if (decoded._tag === 'Failure')
        return { _tag: 'Skipped' as const, file, reason: `invalid preset: ${decoded.failure.message}. Fix the file, then run notre presets list.` }
      if (`${decoded.success.id}.json` !== name)
        return {
          _tag: 'Skipped' as const,
          file,
          reason: `its id "${decoded.success.id}" does not match the file name: rename the file to ${decoded.success.id}.json`,
        }
      return { _tag: 'Loaded' as const, preset: decoded.success, file }
    }),
  )

  return {
    presets: read.flatMap(entry => (entry._tag === 'Loaded' ? [{ preset: entry.preset, file: entry.file }] : [])),
    skipped: read.flatMap((entry): ReadonlyArray<Skipped> => (entry._tag === 'Skipped' ? [{ file: entry.file, reason: entry.reason }] : [])),
  }
})

/**
 * Every preset by id, the strongest layer winning whole (no field merge: a preset is one role, and half of one from
 * each layer would be a role nobody wrote). A project that is not trusted contributes nothing and says so. The
 * directories it read come back with it, so a caller can tell whether its presets still match.
 */
export const loadCatalog = Effect.fn('catalog load')(function* (options: {
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly locations: PresetLocations
  readonly config: ReadonlyArray<AgentPreset>
  /** The ids `agentPresets.disabled` hides: they stay listed, marked disabled, and are no longer a choice. */
  readonly disabled: ReadonlyArray<string>
}) {
  type Layer = { readonly source: PresetSource; readonly presets: ReadonlyArray<{ readonly preset: AgentPreset; readonly file: string | null }> }
  const files = yield* Effect.forEach(['home', 'project'] as const, where =>
    Effect.gen(function* () {
      const directory = directoryOf(options.path, options.locations, where)
      if (directory === null) return { layer: undefined, skipped: [], directories: [] }
      if (where === 'project' && !options.locations.projectTrusted) {
        const present = yield* options.fs.exists(directory).pipe(Effect.orElseSucceed(() => false))
        const why: Skipped = { file: directory, reason: 'the project is not trusted, so its presets do not load: run notre trust grant to load them' }
        return { layer: undefined, skipped: present ? [why] : [], directories: [] }
      }
      const read = yield* readLayer({ fs: options.fs, path: options.path, directory })

      return { layer: { source: where, presets: read.presets } satisfies Layer, skipped: read.skipped, directories: [directory] }
    }),
  )
  const layers: Array<Layer> = files.flatMap(entry => (entry.layer === undefined ? [] : [entry.layer]))
  const skipped: ReadonlyArray<Skipped> = files.flatMap(entry => entry.skipped)
  layers.push({ source: 'config', presets: options.config.map(preset => ({ preset, file: null })) })
  layers.push({ source: 'builtin', presets: builtinPresets.map(preset => ({ preset, file: null })) })

  /** Call rules with no tool list: checked by the agent loop and the MCP server, never by an external CLI's own tools. */
  const rulesOutsideCli = (preset: AgentPreset): boolean => {
    const tools = preset.tools
    if (tools === undefined || tools === 'inherit') return false

    return (tools.rules?.length ?? 0) > 0 && tools.allow === undefined && (tools.deny?.length ?? 0) === 0
  }
  const byId = new Map<string, PresetEntry>()
  for (const layer of layers)
    for (const { preset, file } of layer.presets) {
      const existing = byId.get(preset.id)
      const active = options.disabled.includes(preset.id) ? ('disabled' as const) : ('active' as const)
      if (existing === undefined) byId.set(preset.id, { ...preset, source: layer.source, file, shadows: [], active, rulesOutsideCli: rulesOutsideCli(preset) })
      else if (!existing.shadows.includes(layer.source)) byId.set(preset.id, { ...existing, shadows: [...existing.shadows, layer.source] })
    }
  return {
    presets: [...byId.values()].sort((left, right) => left.id.localeCompare(right.id)),
    skipped,
    directories: files.flatMap(entry => entry.directories),
  }
})

/** The file a preset is written to in `where`; `null` when that place does not exist for this call. */
export const fileFor = (options: {
  readonly path: Path.Path
  readonly locations: PresetLocations
  readonly where: 'home' | 'project'
  readonly id: string
}) => {
  const directory = directoryOf(options.path, options.locations, options.where)
  return directory === null ? null : { directory, file: options.path.join(directory, `${options.id}.json`) }
}
