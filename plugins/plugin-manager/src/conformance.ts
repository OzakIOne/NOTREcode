import { type ConformanceReport, exposureBase, type IsolationTarget, runConformance } from '@notrecode/conformance'
import { type Finding, Results } from '@notrecode/conformance/report'
import { callerIsPerson } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { type AnyOperation } from '@notrecode/kernel/operation'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import { type IsolationNetwork, makePluginHost } from '@notrecode/plugin-host'
import { type Exposure, toolsExposed } from '@notrecode/runtime-contracts/exposure'
import { type BuiltinPlugin, local, type RuntimeServices } from '@notrecode/runtime'
import { Cause, ConfigProvider, Effect, Exit, FileSystem, Layer, Path, Schema } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { PluginOperationFailed } from './contracts.ts'
import { Grants } from './grants.ts'

const isOperationFailed = Schema.is(PluginOperationFailed)

/** What every channel classifies by: the plugins' own marks plus the harness catalog. Empty without the mcp built-in. */
const exposuresOf = (kernel: KernelShape) => kernel.invoke(toolsExposed, {}).pipe(Effect.orElseSucceed((): ReadonlyArray<Exposure> => []))

const resolved = (entry: BuiltinPlugin, config: Schema.Json) =>
  entry.resolve(config).pipe(
    Effect.mapError(
      error =>
        new PluginOperationFailed({
          message: `the config of ${entry.id} does not decode: ${error.message}`,
          hint: `Fix plugins.builtin.${entry.id}.config (notre plugins info ${entry.id} shows its schema), then run the conformance again.`,
        }),
    ),
  )

/**
 * A built-in entry's plugins through the suite, each beside the other plugins of its entry and the entries its manifest
 * requires, inside a scratch runtime on a temporary home: the setups run against a throwaway database, never this
 * installation's data.
 */
const builtinConformance = (options: { readonly catalog: ReadonlyArray<BuiltinPlugin>; readonly entry: BuiltinPlugin; readonly config: Schema.Json | null }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-conformance-' })
      const scratch = local({ project: null, builtins: () => options.catalog, pluginLoad: 'off', eventsBackend: 'in-process' }).pipe(
        Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } }))),
      )
      return yield* Effect.gen(function* () {
        const exposures = yield* exposuresOf(yield* Kernel)
        const members = yield* resolved(options.entry, options.config ?? {})
        const required = options.catalog.filter(entry =>
          (options.entry.manifest?.requires?.plugins ?? []).some(each => (typeof each === 'string' ? each : each.id) === entry.id),
        )
        const requires = (yield* Effect.forEach(required, entry =>
          Effect.orElseSucceed(entry.resolve({}), (): ReadonlyArray<Plugin<RuntimeServices>> => []),
        )).flat()
        return yield* Effect.forEach(members, plugin =>
          runConformance(plugin, { exposures, requires, companions: members.filter(other => other.id !== plugin.id) }),
        )
      }).pipe(
        Effect.provide(scratch),
        Effect.mapError(error =>
          isOperationFailed(error)
            ? error
            : new PluginOperationFailed({
                message: `the scratch runtime for the conformance run did not boot: ${error instanceof Error ? error.message : String(error)}`,
                hint: 'Check that the temporary folder is writable and that this build ships the SQLite driver (the Node runtime does), then retry.',
              }),
        ),
      )
    }),
  ).pipe(Effect.withSpan('plugins conformance', { attributes: { plugin: options.entry.id, kind: 'builtin' } }))

/**
 * An installed or hot plugin, from the operations it serves in this generation: its code is never loaded a second time
 * in this process (an installed plugin may be untrusted), so setup and reload are not checked here. An installed plugin
 * is loaded once more the way the plugin host runs it untrusted, with exactly the permissions its manifest requests.
 */
const servedConformance = (options: {
  readonly id: string
  readonly version: string
  readonly operations: ReadonlyArray<AnyOperation>
  readonly kernel: KernelShape
  readonly isolation: IsolationTarget | undefined
}) =>
  Effect.gen(function* () {
    const served = definePlugin({ id: options.id, version: options.version, operations: options.operations, setup: Effect.succeed([]) })
    const base = { exposures: yield* exposuresOf(options.kernel), skip: ['isolated-setup', 'hot-reload'] as const }
    const report: ConformanceReport =
      options.isolation === undefined ? yield* runConformance(served, base) : yield* runConformance(served, { ...base, isolation: options.isolation })

    return [report]
  }).pipe(Effect.withSpan('plugins conformance', { attributes: { plugin: options.id, kind: 'served' } }))

/** The first line of a failed load's reason, cut to what one report line holds. */
const firstLine = (reason: string): string => {
  const line = reason
    .split('\n')
    .map(each => each.trim())
    .find(each => each !== '')
  return line === undefined ? 'no reason given' : line.length > 200 ? `${line.slice(0, 199)}…` : line
}

/**
 * What a caller that is not a person asked for and this check did not try, one finding per right: a `warn`, so the run
 * still passes, in the wording a person reads on the card.
 */
const notTriedFindings = (options: { readonly requested: ReadonlyArray<string>; readonly tried: ReadonlySet<string> }) =>
  options.requested
    .filter(token => !options.tried.has(token))
    .map((token): Finding => ({
      severity: 'warn',
      message: `${token}: requested, not tried: a person's check or the apply step covers them`,
      fix: 'Run the check as a person, or apply the change: the step that applies it asks a person for these rights.',
    }))

/** The report with those findings on the check that loads the draft, so a reader sees them where the load is reported. */
const withNotTried = (report: ConformanceReport, findings: ReadonlyArray<Finding>): ConformanceReport =>
  findings.length === 0
    ? report
    : { ...report, checks: report.checks.map(check => (check.check === 'isolated-grants' ? { ...check, findings: [...check.findings, ...findings] } : check)) }

/** A draft that did not load at all: the same report, with the one check that decides it, in the host's own words. */
const unloadable = (options: { readonly id: string; readonly version: string; readonly message: string }): ReadonlyArray<ConformanceReport> => [
  {
    plugin: options.id,
    version: options.version,
    operations: [],
    checks: [
      Results.of('isolated-grants', [
        {
          severity: 'error',
          message: options.message,
          fix: 'Fix what the message names in the draft, then check it again: nothing was installed and nothing running changed.',
        },
      ]),
    ],
  },
]

/**
 * A draft folder (plans/work/plugin-source.md, step 2): a plugin that is not installed, loaded the way an installed one
 * is — in its own permission-limited process, with permissions read from the caller — on a scratch home, then put
 * through the same suite from the operations its own code registered. A person's check gives the draft what its
 * manifest requests; a caller that is not a person gives it its own folder and this scratch home's data folder, and the
 * report names each right it did not try. Nothing is installed, and the home, the plugin host and the child all live in
 * a temporary folder, so nothing this installation runs changes.
 */
const draftConformance = (options: {
  readonly id: string
  readonly version: string
  readonly directory: string
  readonly entry: string
  /** The permission tokens its manifest asks for (`Grants.requestedOf`): what a person's check gives the draft. */
  readonly requested: ReadonlyArray<string>
  /**
   * How this installation answers a child that is not granted `net` (its `plugins.isolationNetwork`). A person's check
   * follows it; a check by a caller that is not a person never lets the network through: `allowUnenforced` is turned off
   * for it, so a host with no sandbox refuses the child instead of running it with the network.
   */
  readonly network: IsolationNetwork | undefined
  /**
   * The operation ids its manifest declares: the draft's contract, since the scratch kernel also holds the plugin
   * host's own operations (`plugins.history`, `plugins.revert`…) and those are not the draft's to answer for.
   */
  readonly operations: ReadonlyArray<string>
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      // A child needs the platform services its host runs on: FileSystem, Path and the spawner come from the caller.
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-draft-conformance-' })
      const shims = path.join(home, 'plugins')
      yield* fs.makeDirectory(shims, { recursive: true })
      // What the draft may write as `$data` is a folder of this scratch home, never this installation's data directory.
      const data = path.join(home, 'data', options.id)
      yield* fs.makeDirectory(data, { recursive: true })
      const root = path.relative(shims, yield* fs.realPath(options.directory))
      // What a caller that is not a person may reach: the draft's own folder, which the child reads to load it, and this
      // scratch home's data folder. No program, no network, no secret, no operation of this installation, no other path.
      const reach = [`fs.read:${options.directory}`, 'fs.read:$data', 'fs.write:$data']
      const person = yield* callerIsPerson
      const tried = new Set(person ? options.requested : reach)
      const notTried = person ? [] : notTriedFindings({ requested: options.requested, tried })
      const grant = Grants.isolationGrantOf({ granted: [...tried], dataDirectory: data })
      const spec = { id: options.id, version: options.version, root, entry: options.entry, grant }
      yield* fs.writeFileString(path.join(shims, `${options.id}.plugin.ts`), `export const isolated = ${JSON.stringify(spec)}\n`)

      // The base contract a plugin's own `exposeTools` marks are read against; the draft's code never runs here.
      const base = [exposureBase]
      const kernel = yield* makeKernel(base)
      // A person's check follows this installation's answer; a check by anyone else withholds the network whatever it
      // says, so a host with no sandbox refuses the draft rather than handing it one.
      const network = person ? options.network : { denyWrapper: options.network?.denyWrapper ?? null, allowUnenforced: false }
      const isolation = network === undefined ? undefined : { network }
      const host = yield* makePluginHost({
        kernel,
        sources: [{ name: 'installed', directory: shims }],
        historyDirectory: path.join(home, 'history'),
        base,
        ...(isolation === undefined ? {} : { isolation }),
      })
      const outcome = yield* Effect.exit(host.reload)
      if (Exit.isFailure(outcome))
        return unloadable({
          id: options.id,
          version: options.version,
          message: `the draft did not load isolated: ${firstLine(Cause.pretty(outcome.cause))}`,
        }).map(report => withNotTried(report, notTried))
      if (outcome.value._tag !== 'Reloaded')
        return unloadable({
          id: options.id,
          version: options.version,
          message: `the draft did not load isolated: ${'reason' in outcome.value ? firstLine(outcome.value.reason) : outcome.value._tag}`,
        }).map(report => withNotTried(report, notTried))

      // What the draft's own code registered, of the operations its manifest declares: the scratch kernel's other
      // operations belong to the plugin host.
      const operations = (yield* kernel.operations).filter(operation => options.operations.includes(operation.id))
      const target: IsolationTarget = {
        directory: options.directory,
        entry: options.entry,
        grant,
        ...(isolation === undefined ? {} : { options: isolation }),
      }
      const report = yield* runConformance(definePlugin({ id: options.id, version: options.version, operations, setup: Effect.succeed([]) }), {
        exposures: yield* exposuresOf(kernel),
        isolation: target,
        skip: ['isolated-setup', 'hot-reload'],
      })

      return [withNotTried(report, notTried)]
    }).pipe(
      // A scratch host that cannot even start (no spawner, an unwritable temporary folder) is a draft that was not
      // checked: the report says so instead of failing the call with an error the reader cannot act on.
      Effect.catchCause(cause =>
        Effect.succeed(
          unloadable({ id: options.id, version: options.version, message: `the draft was not checked: ${firstLine(Cause.pretty(cause))}` }).map(report =>
            withNotTried(report, []),
          ),
        ),
      ),
      Effect.provide(Digest.layerWebCrypto),
    ),
  ).pipe(Effect.withSpan('plugins conformance', { attributes: { plugin: options.id, kind: 'draft' } }))

/**
 * The three runs the plugin manager asks of the suite: a built-in entry in a scratch runtime, an installed plugin from
 * what it serves, and a draft folder before anything goes live (plans/work/plugin-source.md, step 2).
 */
export class ConformanceRuns {
  static readonly builtin = builtinConformance
  static readonly served = servedConformance
  static readonly draft = draftConformance
}
