import { contributeUi } from '@maocode/runtime-contracts/ui'
import { contribute, CurrentInvocation, definePlugin, Kernel, Verdict, whenLoaded } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { configResolve } from '@maocode/runtime-contracts/config-resolve'
import { Effect, Clock, FileSystem, Option, Path, Schema, type Types } from 'effect'
import { fileFor, loadCatalog, type PresetLocations } from './catalog.ts'
import {
  AgentPreset,
  agentPresetsCreate,
  agentPresetsDisable,
  agentPresetsEnable,
  agentPresetsList,
  agentPresetsRemove,
  agentPresetsResolve,
  agentPresetsSet,
  agentPresetsShow,
  agentPresetsUpdate,
  operations,
  PresetChoice,
  PresetNotFound,
  type PresetResolution,
  PresetResolveFailed,
  PresetWriteFailed,
} from './contracts.ts'
import { agentPresetsExposures } from './exposures.ts'
import { AgentPresetsOptions } from './plugin-options.ts'
import { PresetPolicy } from './policy.ts'

/** The setting a thread's preset and the installation default are stored in, read through `config.resolve`. */
export const presetSetting = 'agent-presets.preset'

/** The setting that hides presets: the `agentPresets.disable|enable` operations write it, so it exports with the profile. */
export const disabledSetting = 'agent-presets.disabled'

/**
 * How long after a preset file's mtime its stamp may be trusted: an edit landing in the same mtime tick as the read
 * would otherwise hide behind an unchanged timestamp, the "racy git" rule (the instruction cache uses the same window).
 */
const racyWindowMillis = 2_000

const RuntimeWhere = Schema.Struct({
  home: Schema.String,
  project: Schema.NullOr(Schema.String),
  trust: Schema.NullOr(Schema.Struct({ status: Schema.String })),
})
const decodeRuntimeWhere = Schema.decodeUnknownOption(RuntimeWhere)
const decodeChoice = Schema.decodeUnknownOption(PresetChoice)
const decodeDisabled = (value: unknown): ReadonlyArray<string> => (Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [])
const encodePreset = Schema.encodeUnknownEffect(Schema.toCodecJson(AgentPreset))

const registered = (operationId: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => Effect.map(Effect.option(kernel.operation(operationId)), Option.isSome))

/** The home, the project and whether it is trusted, from `runtime.info`; without it (a bare kernel), no file layers. */
const runtimeLocations = Effect.gen(function* () {
  if (!(yield* registered('runtime.info'))) return { home: null, project: null, projectTrusted: false } satisfies PresetLocations
  const kernel = yield* Kernel
  const info = decodeRuntimeWhere(yield* kernel.invokeEncoded('runtime.info', {}))
  if (Option.isNone(info)) return { home: null, project: null, projectTrusted: false } satisfies PresetLocations
  return { home: info.value.home, project: info.value.project, projectTrusted: info.value.trust?.status === 'trusted' } satisfies PresetLocations
}).pipe(Effect.orElseSucceed((): PresetLocations => ({ home: null, project: null, projectTrusted: false })))

const notFound = (id: string, presets: ReadonlyArray<{ readonly id: string; readonly active?: string }>) =>
  new PresetNotFound({
    preset: id,
    known: presets.filter(preset => preset.active !== 'disabled').map(preset => preset.id),
    hint: `Use one of ${presets
      .filter(preset => preset.active !== 'disabled')
      .map(preset => preset.id)
      .join(', ')} (mao presets list), or create it with mao presets create.`,
  })

const writeFailed = (id: string, message: string, hint: string) => new PresetWriteFailed({ preset: id, message, hint })

/** One load of every preset layer: where it looked and what it found there. */
type PresetCatalog = { readonly locations: PresetLocations } & Effect.Success<ReturnType<typeof loadCatalog>>

interface Bound {
  readonly id: string | null
  readonly selectedBy: PresetResolution['selectedBy']
}

const clearDefault = 'Or clear the default with mao presets set none.'
/** What a missing preset's refusal offers besides creating it, by who chose it. */
const presetRecovery = {
  thread: 'Or follow the default with mao presets set inherit <thread>, or run without a preset with mao presets set none <thread>.',
  agent: "Or pick another tool preset for the agent in the Agents panel (agents.save), or set the thread's own with mao presets set <id> <thread>.",
  default: clearDefault,
  'opted-out': clearDefault,
  none: clearDefault,
} satisfies Record<PresetResolution['selectedBy'], string>

/** Whose preset a refusal names. */
const presetOwner = { thread: "thread's", agent: "agent's", default: 'default', 'opted-out': 'default', none: 'default' } satisfies Record<
  PresetResolution['selectedBy'],
  string
>

export interface AgentPresetsDependencies {
  /** Where the file layers are; default: `runtime.info` per call (home, project and its trust). */
  readonly locations?: Effect.Effect<PresetLocations, never, Kernel>
  /**
   * The hidden list (`agent-presets.disabled`): default, the config plugin and this plugin's own setting, so
   * `disable`/`enable` reach every call at once. A host without config passes its own (tests do).
   */
  readonly disabled?: Effect.Effect<ReadonlyArray<string>, never, Kernel>
}

/**
 * Agent presets as data (VISION §3.3): named roles with a prompt, a model, a tool policy and limits that only tighten,
 * chosen per thread or as the installation default. The agent loop asks `agentPresets.resolve` at turn start.
 */
export const agentPresetsPlugin = (options: AgentPresetsOptions = {}, dependencies: AgentPresetsDependencies = {}) =>
  definePlugin({
    id: 'agent-presets',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      const settings = yield* Schema.decodeUnknownEffect(AgentPresetsOptions)(options)
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const locate = dependencies.locations ?? runtimeLocations

      /**
       * Writes the hidden list through the config plugin, like `mao config set agent-presets.disabled '<json>'`: one
       * setting at the layer that already sets it (or the profile), so a disabled built-in exports with the profile.
       */
      const writeDisabled = (ids: ReadonlyArray<string>) =>
        Effect.gen(function* () {
          if (!(yield* registered('config.set')))
            return yield* writeFailed(
              [...ids].join(', '),
              'config.set is not loaded, so the hidden list cannot be saved',
              'Load the config built-in, or run mao presets disable <id> from mao.',
            )
          const kernel = yield* Kernel
          yield* kernel
            .invokeEncoded('config.set', { key: disabledSetting, value: ids })
            .pipe(
              Effect.mapError(error =>
                writeFailed(
                  [...ids].join(', '),
                  `saving ${disabledSetting} failed: ${error._tag}`,
                  `Check the setting with mao config get ${disabledSetting}, then retry.`,
                ),
              ),
            )
        })

      /** The hidden list the `agentPresets.disable|enable` operations write, read afresh: it is config, not a file cache. */
      const hidden = Effect.gen(function* () {
        if (!(yield* registered(configResolve.id))) return settings.disabled ?? []
        const kernel = yield* Kernel
        const resolved = yield* kernel.invoke(configResolve, { key: disabledSetting }).pipe(Effect.orElseSucceed(() => ({ value: undefined })))
        return decodeDisabled(resolved.value)
      })
      const configDisabled = dependencies.disabled ?? hidden

      /** The three strings a catalog depends on: a layer set changes with the project, its trust, or the home. */
      const keyOf = (locations: PresetLocations) => `${locations.home}\u0000${locations.project}\u0000${locations.projectTrusted}`
      /**
       * What a load depends on beside its locations: every preset file under those directories with its mtime and size,
       * and the newest of those times. Reading it costs one listing and one `stat` per preset file, never a decode.
       */
      const stampOf = (directories: ReadonlyArray<string>) =>
        Effect.gen(function* () {
          const infos = yield* Effect.forEach(directories, directory =>
            Effect.gen(function* () {
              const names = yield* fs.readDirectory(directory).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
              const files = [...names]
                .filter(name => name.endsWith('.json'))
                .sort()
                .map(name => path.join(directory, name))
              return yield* Effect.forEach(files, file => Effect.map(fs.stat(file).pipe(Effect.option), info => ({ file, info })))
            }),
          )
          const stamps = infos
            .flat()
            .flatMap(({ file, info }) =>
              Option.isNone(info)
                ? []
                : [{ file, mtime: Option.match(info.value.mtime, { onNone: () => 0, onSome: date => date.getTime() }), size: Number(info.value.size) }],
            )
          return {
            stamp: stamps.map(({ file, mtime, size }) => `${file}\u0000${mtime}\u0000${size}`).join('\n'),
            newest: stamps.reduce((newest, entry) => Math.max(newest, entry.mtime), 0),
          }
        })

      /**
       * The catalog reads and decodes every preset file, so one load serves every `resolve`/`list`/`find` of the
       * generation while the files still match the stamp it was read from; a write through this plugin clears it and so
       * does any edit on disk. A load is trusted only when the read landed more than `racyWindowMillis` after the newest
       * preset file, else an edit in the same mtime tick as the read hides behind an unchanged timestamp (the rule the
       * instruction cache applies); an edit a person makes reaches the next call, so a long `mao serve` needs no restart.
       */
      let cached: { readonly key: string; readonly stamp: string; readonly readAt: number; readonly loaded: PresetCatalog } | undefined
      const invalidate = Effect.sync(() => {
        cached = undefined
      })
      const catalog: Effect.Effect<PresetCatalog, never, Kernel> = Effect.gen(function* () {
        const locations = yield* locate
        const key = keyOf(locations)
        const readAt = yield* Clock.currentTimeMillis
        if (cached !== undefined && cached.key === key) {
          const stamp = yield* stampOf(cached.loaded.directories)
          if (cached.stamp === stamp.stamp && stamp.newest + racyWindowMillis <= cached.readAt) return cached.loaded
        }
        const loaded: PresetCatalog = {
          locations,
          ...(yield* loadCatalog({ fs, path, locations, config: settings.presets ?? [], disabled: yield* configDisabled })),
        }
        cached = { key, stamp: (yield* stampOf(loaded.directories)).stamp, readAt, loaded }
        return loaded
      }).pipe(Effect.withSpan('agent presets load'))

      const find = (id: string) =>
        Effect.flatMap(catalog, loaded => {
          const found = loaded.presets.find(preset => preset.id === id)
          if (found === undefined) return Effect.fail(notFound(id, loaded.presets))
          // A hidden preset is still listed (so it can be enabled again) but never runs: fail closed like a missing one.
          if (found.active === 'disabled')
            return Effect.fail(
              new PresetNotFound({
                preset: id,
                known: loaded.presets.filter(preset => preset.active === 'active').map(preset => preset.id),
                hint: `${id} is disabled: enable it with mao presets enable ${id} (or turn it on in the Agents panel's Tool presets tab).`,
              }),
            )
          return Effect.succeed({ found, loaded })
        })

      const visibility = (id: string, disabled: ReadonlyArray<string>, changed: boolean) =>
        Effect.succeed({ id, changed, disabled, active: disabled.includes(id) ? ('disabled' as const) : ('active' as const) })

      /**
       * Hides or shows a preset through the `agent-presets.disabled` setting. An agent asks a person (what a thread may do
       * changes for every thread using it); a preset nothing defines is refused with the ids there are rather than hidden
       * by mistake.
       */
      const setHidden = (input: { readonly id: string; readonly hidden: boolean; readonly confirmed: boolean }) =>
        Effect.gen(function* () {
          const loaded = yield* catalog
          if (!loaded.presets.some(preset => preset.id === input.id)) return yield* Effect.fail(notFound(input.id, loaded.presets))
          const current = yield* hidden
          if (!input.confirmed) return yield* visibility(input.id, current, false)
          const next = input.hidden ? (current.includes(input.id) ? current : [...current, input.id]) : current.filter(id => id !== input.id)
          if (next.length === current.length) return yield* visibility(input.id, current, false)
          yield* writeDisabled(next).pipe(Effect.andThen(invalidate))
          return yield* visibility(input.id, next, true)
        })

      /**
       * The preset id a thread runs with: its own setting (`none` opts it out), else the project, profile or installation
       * default (where `none` means no default), else none.
       */
      const binding = (threadId: string | undefined) =>
        Effect.gen(function* () {
          const bindingOf = (value: string | undefined, fromThread: boolean): Bound => {
            if (value === undefined || value === 'inherit') return { id: null, selectedBy: 'none' }
            if (value === 'none') return { id: null, selectedBy: fromThread ? 'opted-out' : 'none' }
            return { id: value, selectedBy: fromThread ? 'thread' : 'default' }
          }
          if (!(yield* registered(configResolve.id))) return bindingOf(settings.preset, false)
          const kernel = yield* Kernel
          const resolved = yield* kernel.invoke(configResolve, threadId === undefined ? { key: presetSetting } : { key: presetSetting, threadId })
          return bindingOf(Option.getOrUndefined(decodeChoice(resolved.value)), resolved.source === 'thread')
        })

      const resolve = (threadId: string | undefined, agentPreset: string | undefined) =>
        Effect.gen(function* () {
          const chosen = yield* binding(threadId).pipe(
            Effect.mapError(
              error =>
                new PresetResolveFailed({
                  preset: '',
                  message: `reading ${presetSetting} failed: ${error.message}`,
                  hint: 'Check the setting with mao config get agent-presets.preset, then retry.',
                }),
            ),
          )
          // The agent's own preset stands in for the default, never for the thread's own choice (a preset or `none`).
          const ownChoice = chosen.selectedBy === 'thread' || chosen.selectedBy === 'opted-out'
          const bound: Bound = agentPreset === undefined || ownChoice ? chosen : { id: agentPreset, selectedBy: 'agent' }
          if (bound.id === null) return { threadId: threadId ?? null, preset: null, selectedBy: bound.selectedBy, source: null } satisfies PresetResolution
          const id = bound.id
          const { found } = yield* find(id).pipe(
            Effect.mapError(
              error =>
                new PresetResolveFailed({
                  preset: id,
                  message: `the ${presetOwner[bound.selectedBy]} agent preset ${id} does not exist`,
                  hint: `${error.hint} ${presetRecovery[bound.selectedBy]}`,
                }),
            ),
          )
          return {
            threadId: threadId ?? null,
            preset: PresetPolicy.overlayOf(found),
            selectedBy: bound.selectedBy,
            source: found.source,
          } satisfies PresetResolution
        }).pipe(Effect.withSpan('agent preset resolve', { attributes: { threadId: threadId ?? null } }))

      const writeFile = (input: { readonly preset: AgentPreset; readonly where: 'home' | 'project'; readonly locations: PresetLocations }) =>
        Effect.gen(function* () {
          const target = fileFor({ path, locations: input.locations, where: input.where, id: input.preset.id })
          if (target === null)
            return yield* writeFailed(
              input.preset.id,
              input.where === 'home' ? 'this runtime has no home directory' : 'this runtime has no project',
              input.where === 'home' ? 'Run it from mao, which knows NOTRECODE_HOME.' : 'Run it inside the project, or write it to the home (where: "home").',
            )
          if (input.where === 'project' && !input.locations.projectTrusted)
            return yield* writeFailed(
              input.preset.id,
              'the project is not trusted, so its presets would not load',
              'Trust it with mao trust grant, or write to the home.',
            )
          const encoded = yield* encodePreset(input.preset).pipe(Effect.orDie)
          yield* fs.makeDirectory(target.directory, { recursive: true }).pipe(
            Effect.andThen(fs.writeFileString(target.file, `${JSON.stringify(encoded, null, 2)}\n`)),
            Effect.mapError(error =>
              writeFailed(input.preset.id, `writing ${target.file} failed: ${error.message}`, 'Check that the directory is writable, then retry.'),
            ),
          )
          return target.file
        })

      const written = (id: string) => Effect.map(find(id), ({ found }) => found)

      /**
       * Writes the setting through the config plugin, like `mao config set agent-presets.preset <id> [--thread]`. On a
       * thread `inherit` removes its value and `none` stores the opt-out; for the default both remove it.
       */
      const writeBinding = (input: { readonly threadId: string | undefined; readonly preset: string }) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const id = input.preset
          const unset = input.preset === 'inherit' || (input.preset === 'none' && input.threadId === undefined)
          if (!(yield* registered('config.set')))
            return yield* writeFailed(
              id,
              'config.set is not loaded, so the choice cannot be saved',
              'Load the config built-in, or run mao config set agent-presets.preset <id>.',
            )
          const where = input.threadId === undefined ? { scope: 'installation' } : { scope: 'thread', thread: input.threadId }
          const call = unset
            ? kernel.invokeEncoded('config.unset', { key: presetSetting, ...where })
            : kernel.invokeEncoded('config.set', { key: presetSetting, value: input.preset, ...where })
          yield* call.pipe(
            Effect.mapError(error =>
              writeFailed(id, `saving ${presetSetting} failed: ${error._tag}`, 'Check the thread id and the config with mao config get agent-presets.preset.'),
            ),
          )
        })

      /**
       * An agent switching presets: allowed only when the switch does not loosen it, else a person approves (the call
       * parks like any approval and the kernel's decision log records the ask with its reason).
       */
      const agentSwitch = (input: typeof agentPresetsSet.input.Type) =>
        Effect.gen(function* () {
          const invocation = yield* CurrentInvocation
          if (invocation.participant.kind !== 'agent') return Verdict.allow
          if (input.threadId === undefined)
            return Verdict.ask(`agent ${invocation.participant.id} wants to change the installation's default agent preset; only a person can`)
          const current = yield* resolve(input.threadId, undefined)
          // What the thread would run with after the switch: the default for `inherit`, nothing for `none`.
          const next =
            input.preset === 'inherit'
              ? (yield* resolve(undefined, undefined)).preset
              : input.preset === 'none'
                ? null
                : PresetPolicy.overlayOf((yield* find(input.preset)).found)
          const why = PresetPolicy.loosening(current.preset, next)
          yield* Effect.logInfo('agent preset switch checked').pipe(
            Effect.annotateLogs({
              agent: invocation.participant.id,
              threadId: input.threadId,
              from: current.preset?.id ?? null,
              to: next?.id ?? null,
              looser: why ?? null,
            }),
          )
          return why === undefined
            ? Verdict.allow
            : Verdict.ask(`agent ${invocation.participant.id} wants to switch this thread to preset ${input.preset}, which ${why}; a person must approve`)
        }).pipe(Effect.catchCause(() => Effect.succeed(Verdict.ask('the preset switch could not be checked; a person must approve it'))))

      const agentsAsk = (what: string) =>
        Effect.map(Effect.service(CurrentInvocation), invocation =>
          invocation.participant.kind === 'agent'
            ? Verdict.ask(`agent ${invocation.participant.id} wants to ${what}; presets decide what agents may do, so a person must approve`)
            : Verdict.allow,
        )

      const ui =
        settings.picker === false
          ? []
          : [
              contributeUi({
                plugin: 'agent-presets',
                entries: [
                  {
                    _tag: 'SlotItem',
                    plugin: 'agent-presets',
                    slot: 'thread.composer.start',
                    id: 'agent-presets.picker',
                    title: 'Tools for this thread',
                    after: ['core:attach'],
                    source: { _tag: 'Island', module: '@maocode/agent-presets/ui/tools' },
                  },
                ],
              }),
            ]

      return [
        contribute(agentPresetsList).impl({
          name: 'files',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const loaded = yield* catalog
              const bound = yield* binding(undefined).pipe(Effect.orElseSucceed(() => ({ id: null })))
              const tag = input.tag
              return {
                presets: tag === undefined ? loaded.presets : loaded.presets.filter(preset => preset.tags?.includes(tag) === true),
                skipped: loaded.skipped,
                default: bound.id,
              }
            }),
        }),
        contribute(agentPresetsShow).impl({ name: 'files', strength: 'default', run: input => written(input.id) }),
        contribute(agentPresetsResolve).impl({ name: 'files', strength: 'default', run: input => resolve(input.threadId, input.agentPreset) }),
        contribute(agentPresetsCreate).impl({
          name: 'files',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const loaded = yield* catalog
              const where = input.where ?? 'home'
              const existing = loaded.presets.find(preset => preset.id === input.preset.id)
              if (existing !== undefined && (existing.source === where || existing.shadows.includes(where)))
                return yield* writeFailed(
                  input.preset.id,
                  `${where} already has a preset ${input.preset.id}`,
                  `Change it with mao presets update ${input.preset.id}.`,
                )
              yield* writeFile({ preset: input.preset, where, locations: loaded.locations })
              yield* invalidate
              return yield* written(input.preset.id)
            }),
        }),
        contribute(agentPresetsUpdate).impl({
          name: 'files',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const { found, loaded } = yield* find(input.id)
              const where = input.where ?? (found.source === 'project' ? 'project' : 'home')
              const model = input.model === undefined ? found.model : (input.model ?? undefined)
              const budget = input.budget === undefined ? found.budget : (input.budget ?? undefined)
              const tools = input.tools ?? found.tools
              const approvals = input.approvals ?? found.approvals
              const memory = input.memory ?? found.memory
              const tags = input.tags ?? found.tags
              const preset: Types.Mutable<AgentPreset> = {
                id: found.id,
                name: input.name ?? found.name,
                description: input.description ?? found.description,
                instructions: input.instructions ?? found.instructions,
              }
              if (model !== undefined) preset.model = model
              if (tools !== undefined) preset.tools = tools
              if (approvals !== undefined) preset.approvals = approvals
              if (memory !== undefined) preset.memory = memory
              if (budget !== undefined) preset.budget = budget
              if (tags !== undefined) preset.tags = tags
              yield* writeFile({ preset, where, locations: loaded.locations })
              yield* invalidate
              return yield* written(input.id)
            }),
        }),
        contribute(agentPresetsRemove).impl({
          name: 'files',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const { found } = yield* find(input.id)
              if (found.file === null)
                return yield* writeFailed(
                  input.id,
                  `${input.id} is a ${found.source} preset, which has no file to remove`,
                  found.source === 'config'
                    ? `Remove it from plugins.builtin.agent-presets.config.presets, or hide it with mao presets disable ${input.id}.`
                    : `A built-in preset cannot be removed: hide it with mao presets disable ${input.id}.`,
                )
              const file = found.file
              const now = found.shadows[0] ?? null
              // Rule 17: without the opt-in nothing is deleted, and the caller reads what the removal would do.
              if (input.confirm !== true) return { id: input.id, confirmed: false, file, now }
              yield* fs
                .remove(file)
                .pipe(
                  Effect.mapError(error => writeFailed(input.id, `removing ${file} failed: ${error.message}`, 'Check that the file is writable, then retry.')),
                )
              yield* invalidate
              const after = yield* catalog
              return { id: input.id, confirmed: true, file, now: after.presets.find(preset => preset.id === input.id)?.source ?? null }
            }),
        }),
        contribute(agentPresetsDisable).impl({
          name: 'setting',
          strength: 'default',
          run: input => setHidden({ id: input.id, hidden: true, confirmed: input.confirm === true }),
        }),
        contribute(agentPresetsEnable).impl({
          name: 'setting',
          strength: 'default',
          run: input => setHidden({ id: input.id, hidden: false, confirmed: true }),
        }),
        contribute(agentPresetsSet).admit({ name: 'agents-cannot-loosen', guard: agentSwitch }),
        contribute(agentPresetsCreate).admit({ name: 'agents-ask', guard: input => agentsAsk(`create preset ${input.preset.id}`) }),
        contribute(agentPresetsUpdate).admit({ name: 'agents-ask', guard: input => agentsAsk(`change preset ${input.id}`) }),
        contribute(agentPresetsRemove).admit({ name: 'agents-ask', guard: input => agentsAsk(`remove preset ${input.id}`) }),
        contribute(agentPresetsDisable).admit({ name: 'agents-ask', guard: input => agentsAsk(`disable preset ${input.id}`) }),
        contribute(agentPresetsEnable).admit({ name: 'agents-ask', guard: input => agentsAsk(`enable preset ${input.id}`) }),
        contribute(agentPresetsSet).impl({
          name: 'config',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              if (input.preset !== 'none' && input.preset !== 'inherit') yield* find(input.preset)
              const previous = yield* binding(input.threadId).pipe(Effect.orElseSucceed((): Bound => ({ id: null, selectedBy: 'none' })))
              yield* writeBinding({ threadId: input.threadId, preset: input.preset })
              const scope = input.threadId === undefined ? ('installation' as const) : ('thread' as const)
              yield* invalidate
              return {
                threadId: input.threadId ?? null,
                preset: input.preset,
                previous: previous.id ?? (previous.selectedBy === 'opted-out' ? 'none' : null),
                scope,
              }
            }),
        }),
        whenLoaded(exposeTools({ name: 'agent-presets', entries: agentPresetsExposures })),
        ...ui,
      ]
    }),
  })
