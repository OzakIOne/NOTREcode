import { Host } from '@notrecode/host'
import { contribute } from '@notrecode/kernel/contribution'
import { Participants } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { InstallationDirectories } from '@notrecode/runtime-contracts/installation-directories'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { Effect, FileSystem, JsonSchema, Option, Path, Schema, SchemaRepresentation } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import {
  DshCompatError,
  dshImport,
  dshInspect,
  dshPolicies,
  dshProfile,
  type DshReport,
  dshSync,
  operations,
  type PolicyConversion,
  type SyncRow,
} from './contracts.ts'
import { describeRunner, runnerPath } from './describe.ts'
import { type DshPackage, DshPackages, RunnerSpec } from './package.ts'
import { DshPolicies } from './policies.ts'
import { DshProfile } from './profile.ts'
import { buildReport } from './report.ts'

export interface DshCompatOptions {
  /** The notrecode home: imported plugins are generated under `<home>/dsh-compat/<plugin id>/` before plugins.install copies them. */
  readonly home: string
  /** Where `@dshfiles/<name>` packages live, for dsh.profile. Default: `$DSHFILES_HOME/plugins/@dshfiles`, else the checkout's own place. */
  readonly pluginsRoot?: string
  /** Mark the operations as tools (`tools.exposed` must be loaded: the mcp built-in). */
  readonly expose?: boolean
}

/** What an import remembers next to the generated plugin, so dsh.sync can redo it with the same choices. */
const ImportRecord = Schema.Struct({
  profile: Schema.NullOr(Schema.String),
  grant: Schema.Array(Schema.String),
  guard: Schema.Array(Schema.String),
  /** The operations the import served, so a sync can say what an upstream change added or removed. */
  operations: Schema.Array(Schema.String),
})
type ImportRecord = typeof ImportRecord.Type

const InstallOutput = Schema.Struct({ id: Schema.String, version: Schema.String })

const decodeConfigObject = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Json))

const failed = (message: string, hint: string) => new DshCompatError({ message, hint })

const configSchemaOf = (schema: { readonly [key: string]: Schema.Json }) =>
  Schema.make<Schema.Codec<unknown, unknown>>(
    SchemaRepresentation.fromJsonSchemaDocument(JsonSchema.fromSchemaDraft2020_12(schema), { patterns: 'ignore' }).ast,
  )

/** How a report reads on the CLI, the TUI and the palette: mapped rows, skipped rows with their reason, the next step. */
const reportRender = (prefix: string, extra: ReadonlyArray<string | { readonly each: string; readonly lines: ReadonlyArray<string> }> = []) => ({
  _tag: 'Text' as const,
  lines: [
    `{${prefix}package.name} {${prefix}package.version} → {${prefix}pluginId} ({${prefix}state})`,
    { each: `${prefix}mapped`, lines: ['  mapped   {kind}: {from} → {to}[[ ({note})]]'] },
    { each: `${prefix}skipped`, lines: ['  skipped  {kind}: {name}: {reason}'] },
    `[[  settings {${prefix}settings.namespace}: {${prefix}settings.keys|count} key(s) passed]]`,
    ...extra,
    `{${prefix}hint}`,
  ],
})

/**
 * DSH host compatibility as operations: inspect a DSH/Cordis plugin package, import it as an isolated notrecode plugin
 * (its tools become operations on every channel), re-import every imported one after an upstream change, and map a DSH
 * profile onto notrecode. The DSH plugin itself runs in `runner.ts` under the language host.
 */
export const dshCompatPlugin = (options: DshCompatOptions) =>
  definePlugin({
    id: 'dsh-compat',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const host = yield* Host
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const services = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        )
      const importsDirectory = path.join(options.home, 'dsh-compat')
      // The checkout goes through one resolver: `DSHFILES_HOME` names another one, and no plugin spells the folder itself.
      const checkout = InstallationDirectories.harnessesOf({
        env: yield* InstallationDirectories.environment,
        platform: host.platform,
        path,
      }).dshfiles
      const pluginsRoot =
        options.pluginsRoot ??
        (checkout === undefined
          ? path.join(path.dirname(options.home), 'dev', 'dshfiles', 'plugins', '@dshfiles')
          : path.join(checkout, 'plugins', '@dshfiles'))

      /** Reads the package, takes its settings from the profile row, applies it once confined, and reports. */
      const inspect = (input: {
        readonly path: string
        readonly profile?: string | undefined
        readonly guard?: ReadonlyArray<string> | undefined
        readonly forwardEvents?: boolean
      }) =>
        Effect.gen(function* () {
          const pkg = yield* DshPackages.read(input.path)
          const row = input.profile === undefined ? Option.none() : yield* DshProfile.rowFor({ profile: input.profile, packageName: pkg.name })
          const entry = Option.match(row, { onNone: () => pkg.entry, onSome: each => each.id })
          const config = Option.match(row, {
            onNone: () => ({}),
            onSome: each => Option.getOrElse(decodeConfigObject(each.config), () => ({})),
          })
          const unrunnable = DshPackages.unrunnable(pkg)
          const forwardEvents = input.forwardEvents ?? false
          const guardOperations = input.guard ?? []
          const spec =
            Option.isNone(pkg.module) || Option.isNone(pkg.cordis)
              ? Option.none<RunnerSpec>()
              : Option.some(DshPackages.specOf({ pkg, module: pkg.module.value, cordis: pkg.cordis.value, entry, config, guardOperations, forwardEvents }))
          const runner = Option.isNone(spec) ? Option.none() : Option.some(yield* describeRunner(spec.value))

          const served = Option.match(runner, { onNone: () => [], onSome: each => each.tools.map(tool => tool.operation) })
          const report = buildReport({
            pkg,
            runner,
            unrunnable,
            entry,
            guardOperations,
            forwardEvents,
            profile: Option.map(row, each => ({
              source: input.profile ?? '',
              id: each.id,
              enabled: each.enabled,
              keys: DshProfile.keysOf(each.config),
              secretKeys: each.secretKeys,
              dynamicKeys: each.dynamicKeys,
            })),
          })
          return { pkg, spec, report, served, enabled: Option.match(row, { onNone: () => true, onSome: each => each.enabled }) }
        }).pipe(Effect.withSpan('dsh plugin inspect'))

      /** The settings the profile supplies, decoded with the plugin's own settings Schema before anything is written. */
      const validateConfig = (report: DshReport, spec: RunnerSpec) =>
        report.settings === null
          ? Effect.void
          : Schema.decodeUnknownEffect(configSchemaOf(report.settings.schema))(spec.config).pipe(
              Effect.asVoid,
              Effect.mapError(issue =>
                failed(
                  `the profile's settings for ${report.package.name} do not match its settings Schema: ${issue.message}`,
                  'Fix the row in the DSH profile (cordis.patch.yml), or import without --profile to use the plugin defaults.',
                ),
              ),
            )

      /** Writes `<home>/dsh-compat/<id>/{notrecode.plugin.json,dsh.json,import.json}`: the directory plugins.install copies. */
      const generate = (options: { readonly pkg: DshPackage; readonly spec: RunnerSpec; readonly record: ImportRecord }) =>
        Effect.gen(function* () {
          const directory = path.join(importsDirectory, options.spec.plugin.id)
          yield* fs.makeDirectory(directory, { recursive: true })
          const manifest = {
            id: options.spec.plugin.id,
            name: `${options.pkg.name} (DSH)`,
            description: `DSH plugin ${options.pkg.name} ${options.pkg.version}, loaded unmodified through dsh-compat.`,
            version: options.spec.plugin.version,
            kind: 'stdio',
            entry: 'dsh.json',
            command: [host.execPath, yield* runnerPath, 'dsh.json'],
            capabilities: {
              operations: [`${options.spec.plugin.id}.*`],
              ...(options.spec.forwardEvents ? { access: { operations: ['events.publish'] } } : {}),
            },
          }
          yield* fs.writeFileString(path.join(directory, 'notrecode.plugin.json'), `${JSON.stringify(manifest, null, 2)}\n`)
          yield* fs.writeFileString(path.join(directory, 'dsh.json'), `${JSON.stringify(options.spec, null, 2)}\n`)
          yield* fs.writeFileString(path.join(directory, 'import.json'), `${JSON.stringify(options.record, null, 2)}\n`)

          return directory
        }).pipe(Effect.mapError(error => failed(`the generated plugin could not be written: ${error.message}`, `Check that ${importsDirectory} is writable.`)))

      const install = (input: { readonly directory: string; readonly grant: ReadonlyArray<string>; readonly enable: boolean }) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const output = yield* kernel
            .invokeEncoded('plugins.install', { source: input.directory, enable: input.enable, ...(input.grant.length === 0 ? {} : { grant: input.grant }) })
            .pipe(
              Participants.asPartOf('dsh-compat'),
              Effect.mapError(error =>
                failed(
                  `plugins.install refused the generated plugin: ${error.message}`,
                  'Read the message: grant what it asks (--grant), or enable the plugin-manager built-in (notre plugins enable plugin-manager).',
                ),
              ),
            )
          return yield* Schema.decodeUnknownEffect(InstallOutput)(output).pipe(
            Effect.mapError(() => failed('plugins.install answered in an unknown shape', 'Update notrecode: dsh-compat and plugin-manager disagree.')),
          )
        })

      /** The profile's `@dshfiles/policies` rules as native rules; `apply` saves each through policies.save (a person only). */
      const convertPolicies = (input: { readonly profile: string; readonly apply?: boolean | undefined; readonly confirm?: boolean | undefined }) =>
        Effect.gen(function* () {
          if (input.apply === true && input.confirm !== true)
            return yield* failed('saving converted policies needs confirm: true', 'Preview first (`notre dsh policies <profile>`), then add --apply --confirm.')
          const row = yield* DshProfile.rowFor({ profile: input.profile, packageName: '@dshfiles/policies' })
          const converted = DshPolicies.convert(Option.match(row, { onNone: () => ({}), onSome: each => each.config }))
          const enabled = Option.match(row, { onNone: () => true, onSome: each => each.enabled })
          const saved: Array<string> = []
          if (input.apply === true) {
            const kernel = yield* Kernel
            // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- one save per rule, in profile order, stopping at the first refusal
            for (const rule of converted.rules) {
              yield* kernel
                .invokeEncoded('policies.save', { name: rule.name, tool: rule.tool, match: rule.match, reason: rule.reason, enabled: rule.enabled && enabled })
                .pipe(
                  Effect.mapError(error =>
                    failed(
                      `policies.save refused "${rule.name}": ${error.message}`,
                      'Enable the native plugin first (`notre plugins enable policies`); only a person may save policies.',
                    ),
                  ),
                )
              saved.push(rule.name)
            }
          }

          const count = converted.rules.length
          const result: PolicyConversion = {
            profile: input.profile,
            rules: converted.rules,
            unconverted: converted.unconverted,
            saved,
            applied: input.apply === true,
            hint:
              count === 0
                ? `The profile configures no @dshfiles/policies rules${Option.isNone(row) ? ' (it has no row for the package)' : ''}: nothing to convert.`
                : input.apply === true
                  ? `Saved ${saved.length} native rule(s): \`notre policies list\` shows them, \`notre policies check <tool>\` tries one.`
                  : `${count} rule(s) would become native policies. Nothing was saved: re-run with --apply --confirm (\`notre plugins enable policies\` first).`,
          }
          return result
        }).pipe(Effect.withSpan('dsh policies convert'))

      /** A native plugin replaces the package: say so on import, and preview the policy conversion when a profile is given. */
      const nativePortOf = (packageName: string, profile: string | undefined) =>
        Effect.gen(function* () {
          const plugin = DshPolicies.nativePorts[packageName]
          if (plugin === undefined) return undefined
          const policies = plugin === 'policies' && profile !== undefined ? yield* convertPolicies({ profile }) : null

          return {
            plugin,
            hint: `notrecode has a native ${plugin} plugin (\`notre plugins enable ${plugin}\`); this import keeps the DSH version running isolated.${policies === null ? '' : ` ${policies.hint.replace('re-run with --apply --confirm', `run \`notre dsh policies ${profile ?? ''} --apply --confirm\``)}`}`,
            policies,
          }
        })

      const importOne = (input: {
        readonly path: string
        readonly profile?: string | undefined
        readonly grant?: ReadonlyArray<string> | undefined
        readonly guard?: ReadonlyArray<string> | undefined
        readonly dryRun?: boolean | undefined
      }) =>
        Effect.gen(function* () {
          const grant = input.grant ?? []
          const forwardEvents = grant.includes('trusted') || grant.includes('operation:events.publish') || grant.includes('operation:events.*')
          const inspected = yield* inspect({ ...input, forwardEvents })
          const nativePort = yield* nativePortOf(inspected.pkg.name, input.profile)
          const port = nativePort === undefined ? {} : { nativePort }
          if (!inspected.report.importable || Option.isNone(inspected.spec)) return { report: inspected.report, installed: null, ...port }
          yield* validateConfig(inspected.report, inspected.spec.value)
          const record: ImportRecord = { profile: input.profile ?? null, grant: [...grant], guard: [...(input.guard ?? [])], operations: inspected.served }
          const directory = yield* generate({ pkg: inspected.pkg, spec: inspected.spec.value, record })
          if (input.dryRun === true) return { report: inspected.report, installed: null, ...port }
          const installed = yield* install({ directory, grant, enable: inspected.enabled })

          const hint = `Imported as ${installed.id}: its operations are ${installed.id}.* on every channel (notre ${installed.id} --help); notre plugins disable ${installed.id} turns it off, notre dsh sync re-imports it after an upstream change.`
          return { report: { ...inspected.report, hint }, installed: { id: installed.id, version: installed.version, directory }, ...port }
        }).pipe(Effect.withSpan('dsh plugin import'))

      const readImports = Effect.gen(function* () {
        const exists = yield* fs.exists(importsDirectory).pipe(Effect.orElseSucceed(() => false))
        if (!exists) return []
        const names = yield* fs.readDirectory(importsDirectory).pipe(Effect.orElseSucceed(() => []))

        const read = (name: string) =>
          Effect.gen(function* () {
            const directory = path.join(importsDirectory, name)
            const spec = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(RunnerSpec))(yield* fs.readFileString(path.join(directory, 'dsh.json')))
            const record = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(ImportRecord))(yield* fs.readFileString(path.join(directory, 'import.json')))

            return { spec, record }
          }).pipe(Effect.option)
        return (yield* Effect.forEach(names, read)).flatMap(Option.toArray)
      })

      /** Re-inspects every import from its upstream package; reinstalls the ones whose build or operations changed. */
      const sync = (input: { readonly dryRun?: boolean | undefined }) =>
        Effect.gen(function* () {
          const imports = yield* readImports
          return yield* Effect.forEach(imports, ({ spec, record }) =>
            Effect.gen(function* () {
              const forwardEvents = spec.forwardEvents
              const inspected = yield* inspect({
                path: spec.package.root,
                ...(record.profile === null ? {} : { profile: record.profile }),
                guard: record.guard,
                forwardEvents,
              })
              const before = new Set(record.operations)
              const after = new Set(inspected.served)
              const added = [...after].filter(id => !before.has(id))
              const removed = [...before].filter(id => !after.has(id))
              const to = Option.match(inspected.spec, { onNone: () => spec.plugin.version, onSome: each => each.plugin.version })
              const changed = to !== spec.plugin.version || added.length > 0 || removed.length > 0
              if (changed && input.dryRun !== true && inspected.report.importable && Option.isSome(inspected.spec)) {
                yield* validateConfig(inspected.report, inspected.spec.value)
                const directory = yield* generate({ pkg: inspected.pkg, spec: inspected.spec.value, record: { ...record, operations: inspected.served } })
                yield* install({ directory, grant: record.grant, enable: inspected.enabled })
              }

              return {
                id: spec.plugin.id,
                package: spec.package.name,
                from: spec.plugin.version,
                to,
                changed,
                state: inspected.report.state,
                added,
                removed,
              } satisfies SyncRow
            }),
          )
        }).pipe(Effect.withSpan('dsh plugins sync'))

      return [
        contribute(dshInspect).impl({
          name: 'cordis',
          strength: 'default',
          run: input => services(Effect.map(inspect(input), each => each.report)),
        }),
        contribute(dshImport).impl({ name: 'cordis', strength: 'default', run: input => services(importOne(input)) }),
        contribute(dshSync).impl({ name: 'cordis', strength: 'default', run: input => services(sync(input)) }),
        contribute(dshPolicies).impl({ name: 'yaml', strength: 'default', run: input => services(convertPolicies(input)) }),
        contribute(dshProfile).impl({
          name: 'yaml',
          strength: 'default',
          run: input => services(DshProfile.plan({ profile: input.profile, pluginsRoot: input.pluginsRoot ?? pluginsRoot })),
        }),
        ...(options.expose === true
          ? [
              exposeTools({
                name: 'dsh-compat',
                entries: [
                  { _tag: 'Tool', operation: 'dsh.inspect', title: 'Inspect a DSH plugin', render: reportRender(''), cli: { positional: ['path'] } },
                  {
                    _tag: 'Tool',
                    operation: 'dsh.import',
                    title: 'Import a DSH plugin',
                    render: reportRender('report.', [
                      '[[installed {installed.id} {installed.version}: {installed.directory}]]',
                      { each: 'nativePort.policies.rules', lines: ['  policy   {name}: {from} → {tool}[[ /{match}/]][[ ({note})]]'] },
                      '[[{nativePort.hint}]]',
                    ]),
                    cli: { positional: ['path'] },
                  },
                  {
                    _tag: 'Tool',
                    operation: 'dsh.policies',
                    title: 'Convert DSH policies',
                    render: {
                      _tag: 'Text',
                      lines: [
                        { each: 'rules', lines: ['{name}\t{from} → {tool}[[\t/{match}/]][[\t{reason}]]{enabled|no:\t(off)}'] },
                        { each: 'unconverted', lines: ['not converted: {name} ({tool}): {reason}'] },
                        { status: '{hint}' },
                      ],
                    },
                    cli: { positional: ['profile'] },
                  },
                  {
                    _tag: 'Tool',
                    operation: 'dsh.sync',
                    title: 'Re-import DSH plugins',
                    render: {
                      _tag: 'Table',
                      columns: [
                        { label: 'plugin', value: '{id}' },
                        { label: 'state', value: '{state}' },
                        { label: 'from', value: '{from}' },
                        { label: 'to', value: '{to}' },
                        { label: 'changed', value: '{changed|yes:yes|no:no}' },
                        { label: 'added', value: '{added|join:, }' },
                        { label: 'removed', value: '{removed|join:, }' },
                      ],
                      empty: 'No DSH plugin is imported yet: notre dsh import <path>.',
                    },
                  },
                  {
                    _tag: 'Tool',
                    operation: 'dsh.profile',
                    title: 'Map a DSH profile',
                    render: {
                      _tag: 'Table',
                      rows: 'rows',
                      columns: [
                        { label: 'row', value: '{id}' },
                        { label: 'package', value: '{package}' },
                        { label: 'enabled', value: '{enabled|yes:yes|no:no}' },
                        { label: 'action', value: '{action}' },
                        { label: 'target', value: '{target}' },
                        { label: 'keys', value: '{configKeys|count}' },
                        { label: 'secret keys (not imported)', value: '{secretKeys|join:, }' },
                      ],
                      after: ['{patches|count} patch row(s) target rows a bundle layer defines (not composed).'],
                    },
                    cli: { positional: ['profile'] },
                  },
                ],
              }),
            ]
          : []),
      ]
    }),
  })
