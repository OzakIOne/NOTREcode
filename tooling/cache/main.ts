#!/usr/bin/env node
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host, layerNode } from '@notrecode/host'
import { Config, Console, Effect, FileSystem, Layer, Option, Path, Schema, Stdio } from 'effect'
import { Digest, SecureRandom, Signature } from 'effect/crypto'
import { FetchHttpClient } from 'effect/http'
import { audit, type AuditRow, exitCodeOf } from './audit.ts'
import { type CacheContext, runTask, runTypecheck, type TaskOutcome, taskKey, type TypecheckOutcome, type VitestOutcome, vitestOk } from './cache.ts'
import { ChildEnd } from '../land/child-end.ts'
import { readTree } from './inputs.ts'
import { runVitest } from './run-unit.ts'
import {
  defaultSignerName,
  enrollKey,
  generateMachineKey,
  readSignerFile,
  readTrustedKeys,
  type SignerFile,
  signerFileOf,
  signerOf,
  trustedKeysJson,
  trustedKeysWriteTarget,
  writeSignerFile,
} from './keys.ts'
import { type Signer, type Store, Stores, TrustedKeys } from './store.ts'
import { CacheUrls } from './urls.ts'
import { tasks } from './tasks.ts'

const usage = `node tooling/cache/main.ts <command>

  run <task>...                 run lint | fmt-check | regen-check unless a result for these exact inputs exists
  run typecheck                 run the packages and units whose sources or dependencies moved, unless a result exists
  vitest [--root <checkout>] [--maxWorkers=<n>] [filter]...
                                run the unit test files that have no cached pass for their closure (--root: another
                                checkout than this tool's own)
  vitest --pool=<name> ...      run in another Vitest pool than the project's; its passes are not kept
  vitest --unsigned ...         never sign: keep this run's passes for later runs without a gate's trust, beside the store
  vitest --frozen-install ...   this run installed node_modules from the frozen lockfile itself (a gate, a fleet run): its
                                passes serve other checkouts. Without it they are unsigned and serve this checkout only
  vitest --plan ...             name the files that would run, and run nothing (a gate sizes its shards with it)
  audit [--since <24h|instant>] [--drop]
                                rerun every task whose signed pass the store holds, with the cache unread, and report
                                each task whose fresh verdict disagrees with the stored one (exit 1); --drop also
                                deletes those entries from every store
  key <task>                    print a task's key and input count (typecheck: one key per unit)
  keygen [--name <machine>] [--replace] [--print-seed]
                                make this machine an Ed25519 key, kept 0600 under the local store; prints only the public
                                half to enrol with \`enroll --write\`. Refuses when the file already holds a
                                key: --replace destroys that key (--print-seed: print the seed instead, for
                                a CI runner's secret store, and write nothing)
  enroll [--name <machine>] [--write]
                                add this machine's public key to the local trust list (.notrecode/trusted-keys.json in
                                the checkout, else ~/.notrecode/trusted-keys.json); --write edits the file, nothing is committed
  signer                        name this machine's signer and whether the trust list lists it (a gate hits nothing else)

  --no-read                     run everything, still storing results (the uncached baseline)
  --trust signed                count only entries a key in the trust list signed (what a gate uses)

Environment: NOTRECODE_CACHE_DIR (default ~/.cache/notrecode/task-cache), NOTRECODE_CACHE_URLS (an ordered list, or
NOTRECODE_CACHE_URL for one) + NOTRECODE_CACHE_TOKEN (+ NOTRECODE_CACHE_TEAM) for every Turborepo-API remote (each
read from any endpoint that answers, written to all of them), NOTRECODE_CACHE_CONFIG for a \`{ "urls": [...] }\` file
instead, NOTRECODE_CACHE_TIMEOUT_MS for how long one endpoint may take (default 5000), NOTRECODE_CACHE_SIGNER_FILE for
this machine's key, NOTRECODE_CACHE_SIGNER + NOTRECODE_CACHE_SIGNING_KEY to sign from the environment instead (CI), and
NOTRECODE_CACHE_SIGNED_ONLY=1 to refuse an unsigned local entry the way --trust signed does.`

class CacheUsage extends Schema.TaggedError<CacheUsage>()('CacheUsage', { message: Schema.String, hint: Schema.String }) {}

const options = Config.all({
  home: Config.String('HOME').pipe(Config.withDefault('.')),
  dir: Config.String('NOTRECODE_CACHE_DIR').pipe(Config.withDefault('')),
  token: Config.String('NOTRECODE_CACHE_TOKEN').pipe(Config.withDefault('')),
  team: Config.String('NOTRECODE_CACHE_TEAM').pipe(Config.withDefault('notrecode')),
  signer: Config.String('NOTRECODE_CACHE_SIGNER').pipe(Config.withDefault('')),
  seed: Config.String('NOTRECODE_CACHE_SIGNING_KEY').pipe(Config.withDefault('')),
  signerFile: Config.String('NOTRECODE_CACHE_SIGNER_FILE').pipe(Config.withDefault('')),
})

/** `--write`, and the machine name a flag names (`--name <machine>`), from the command line. */
const flag = (args: ReadonlyArray<string>, name: string) => {
  const at = args.indexOf(name)
  return at === -1 ? undefined : args[at + 1]
}

const machineName = (args: ReadonlyArray<string>, fallback: { readonly platform: string; readonly arch: string }) =>
  flag(args, '--name') ?? defaultSignerName(fallback)

/**
 * This machine's signing key, from the key file `keygen` wrote, else from the environment (CI signs with
 * `NOTRECODE_CACHE_SIGNER` + `NOTRECODE_CACHE_SIGNING_KEY`, so no file is needed). Without either, nothing is signed and
 * nothing is uploaded: an unsigned local pass still serves the inner loop under `--trust any`.
 */
const signerFor = Effect.fn('signer for')(function* (
  config: { readonly home: string; readonly dir: string; readonly signer: string; readonly seed: string; readonly signerFile: string },
  path: Path.Path,
) {
  if (config.signer !== '' && config.seed !== '') return Stores.signerFromSeed({ name: config.signer, seed: config.seed }) satisfies Signer
  const file = config.signerFile === '' ? signerFileOf({ home: config.home, dir: config.dir, path }) : config.signerFile
  // `readSignerFile` answers `None` when the machine has no key file, which is the normal state on CI and on a fresh
  // checkout: that is "nothing is signed", not a crash.
  const stored = yield* readSignerFile(file).pipe(Effect.orElseSucceed(() => Option.none<SignerFile>()))

  return Option.isNone(stored) ? undefined : signerOf(stored.value)
})

/**
 * The keys this machine trusts. A missing list trusts nothing, so a gate runs everything, and says once why and what to
 * run; other commands (`key`, `signer`) stay quiet. A list that does not decode is an error, never an empty trust.
 */
const trustedOf = Effect.fn('trusted of')(function* (input: {
  readonly root: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly signed: boolean
}) {
  return yield* readTrustedKeys(input).pipe(
    Effect.catchTag('TrustedKeysMissing', missing =>
      Effect.gen(function* () {
        if (input.signed) yield* Console.error(`cache: ${missing.message}; nothing is trusted, so every gate runs. ${missing.hint}`)

        return { keys: [] } satisfies TrustedKeys
      }),
    ),
    Effect.catchTag('TrustedKeysInvalid', invalid => new CacheUsage({ message: invalid.message, hint: invalid.hint })),
  )
})

const contextOf = Effect.fn('context of')(function* (args: ReadonlyArray<string>, command?: 'vitest') {
  const path = yield* Path.Path
  const config = yield* options
  const host = yield* Host
  const environment = yield* host.env
  const urls = yield* CacheUrls.cacheUrls({ environment })
  const frozenInstall = args.includes('--frozen-install')
  const unsigned = args.includes('--unsigned') || (command === 'vitest' && !frozenInstall)
  // Not even read: a run that must not sign never holds the key.
  const signer = unsigned ? undefined : yield* signerFor(config, path)
  const directory = config.dir === '' ? path.join(config.home, '.cache/notrecode/task-cache') : config.dir
  const local = Stores.localStore(directory)
  const stores: Array<Store> = [
    // An unsigned pass never replaces a signed one a gate would have read: it is written beside the store, not in it.
    ...(unsigned ? [Stores.localStore(`${directory}-unsigned`), { ...local, put: () => Effect.succeed(true) }] : [local]),
    ...CacheUrls.remoteStores({
      urls,
      token: config.token,
      team: config.team,
      canWrite: signer !== undefined,
      readTimeoutMs: CacheUrls.readTimeoutOf(environment),
    }),
  ]
  const trustFlag = args.indexOf('--trust')
  // A gate sets this in its environment, so a command line that never ran through a gate cannot weaken it.
  const signedOnly = environment['NOTRECODE_CACHE_SIGNED_ONLY'] === '1'
  const trust = signedOnly || (trustFlag >= 0 && args[trustFlag + 1] === 'signed') ? 'signed' : 'any'
  const cwd = flag(args, '--root') ?? path.resolve(import.meta.dirname, '../..')
  const trusted = yield* trustedOf({ root: cwd, env: environment, signed: trust === 'signed' })

  return {
    cwd,
    stores,
    trust,
    trusted,
    signer,
    environment,
    read: !args.includes('--no-read'),
    frozenInstall,
  } satisfies CacheContext
})

const positional = (args: ReadonlyArray<string>) =>
  args.filter(
    (arg, index) =>
      !arg.startsWith('--') &&
      args[index - 1] !== '--trust' &&
      args[index - 1] !== '--project' &&
      args[index - 1] !== '--name' &&
      args[index - 1] !== '--root' &&
      args[index - 1] !== '--since',
  )

const taskNamed = (name: string) =>
  Effect.fromNullishOr(tasks.find(task => task.name === name)).pipe(
    Effect.mapError(() => new CacheUsage({ message: `unknown task ${name}`, hint: `Use one of: ${tasks.map(task => task.name).join(', ')}.` })),
  )

/** One JSON line per task, the way `tooling/gates` reports its steps. */
type Report =
  | TaskOutcome
  | (VitestOutcome & { readonly task: 'vitest' })
  | (TypecheckOutcome & { readonly task: 'typecheck' })
  | { readonly task: string; readonly key: string; readonly inputs: number }
  | (AuditRow & { readonly audit: 'disagreement' })
  | { readonly audit: 'summary'; readonly checked: number; readonly skipped: number; readonly rows: number }
  | { readonly name: string; readonly publicKey: string; readonly file?: string }
  | { readonly enrolled: string; readonly changed: boolean; readonly file?: string }
  | { readonly signer: string | null; readonly trusted: boolean }

/** One `typecheck` report as lines a gate counts: one per unit, then the verdict. */
const reportTypecheck = Effect.fn('cache report typecheck')(function* (outcome: TypecheckOutcome) {
  for (const unit of outcome.units)
    yield* report({
      task: `typecheck ${unit.unit}`,
      key: unit.key.slice(0, 12),
      ok: outcome.ok,
      code: outcome.code,
      hit: unit.hit,
      millis: 0,
      detail: unit.hit === undefined ? 'ran' : 'cached',
    })
  yield* report({ task: 'typecheck', key: '-', ok: outcome.ok, code: outcome.code, hit: undefined, millis: outcome.millis, detail: outcome.detail })
})

const report = (line: Report) => Console.log(JSON.stringify(line))

/** The machine's key file it reads. */
const signerFileFor = Effect.fn('signer file for')(function* () {
  const path = yield* Path.Path
  const config = yield* options

  return config.signerFile === '' ? signerFileOf({ home: config.home, dir: config.dir, path }) : config.signerFile
})

/** Adds this machine's public key to the local trust list; nothing is committed, and the file never holds a seed. */
const enroll = Effect.fn('cache enroll')(function* (args: ReadonlyArray<string>) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const host = yield* Host
  const environment = yield* host.env
  const root = flag(args, '--root') ?? path.resolve(import.meta.dirname, '../..')
  const signerFile = yield* signerFileFor()
  const stored = yield* readSignerFile(signerFile)
  if (Option.isNone(stored))
    return yield* new CacheUsage({ message: `no machine key at ${signerFile}`, hint: 'Make one first: `node tooling/cache/main.ts keygen`, then enroll it.' })
  const name = flag(args, '--name') ?? stored.value.name
  const target = yield* trustedKeysWriteTarget({ root, env: environment })
  // A list that exists but does not decode stops the enrolment: writing over it would drop the other machines' keys.
  const trusted = yield* readTrustedKeys({ root, env: environment }).pipe(
    Effect.catchTag('TrustedKeysMissing', () => Effect.succeed({ keys: [] } satisfies TrustedKeys)),
    Effect.catchTag('TrustedKeysInvalid', invalid => new CacheUsage({ message: invalid.message, hint: invalid.hint })),
  )
  const verdict = enrollKey({ trusted, name, publicKey: stored.value.publicKey })
  if (verdict.refused !== undefined) return yield* new CacheUsage({ message: verdict.refused, hint: verdict.hint })
  if (args.includes('--write') && verdict.changed) {
    yield* fs.makeDirectory(path.dirname(target), { recursive: true })
    yield* fs.writeFileString(target, trustedKeysJson(verdict.trusted), { mode: 0o600 })
  }
  yield* report(args.includes('--write') ? { enrolled: name, changed: verdict.changed, file: target } : { enrolled: name, changed: verdict.changed })
  if (verdict.changed)
    yield* Console.error(
      args.includes('--write')
        ? `Enrolled ${name} in ${target}. Copy the other machines' keys into it, and keep it off the repository.`
        : `Run again with --write to enrol ${name} in ${target}.`,
    )
  yield* host.setExitCode(0)
})

const program = Effect.gen(function* () {
  const host = yield* Host
  const args = (yield* (yield* Stdio.Stdio).args).filter(arg => arg !== '--')
  const [command, ...rest] = args
  // Help never runs a command: `keygen --help` once generated a key and printed its private seed.
  if (command === undefined || command === 'help' || args.includes('--help') || args.includes('-h')) {
    yield* Console.log(usage)
    return
  }
  switch (command) {
    case 'run': {
      const context = yield* contextOf(rest)
      const codes: Array<number> = []
      for (const name of positional(rest)) {
        if (name === 'typecheck') {
          const outcome = yield* runTypecheck({ context })
          codes.push(outcome.code)
          yield* reportTypecheck(outcome)
          continue
        }
        const outcome = yield* runTask({ task: yield* taskNamed(name), context })
        codes.push(outcome.code)
        yield* report({ ...outcome, key: outcome.key.slice(0, 12) })
      }
      // The host's own code when it killed every red task, so the landing gate runs it again instead of refusing the line.
      const code = ChildEnd.combine(codes)
      if (code !== 0) yield* host.setExitCode(code)
      return
    }
    case 'vitest': {
      const context = yield* contextOf(rest, 'vitest')
      const plan = rest.includes('--plan')
      const passed = rest.filter(arg => arg.startsWith('--maxWorkers=') || arg.startsWith('--pool='))
      const outcome = yield* runVitest({ context, filters: positional(rest), args: passed, plan })
      yield* report({ task: 'vitest', ...outcome })
      if (!plan && !vitestOk(outcome)) yield* host.setExitCode(1)
      return
    }
    case 'audit': {
      const context = yield* contextOf(rest)
      const unknown = positional(rest)
      if (unknown.length > 0) return yield* new CacheUsage({ message: `unknown argument ${unknown[0]}`, hint: usage })
      const outcome = yield* audit({ context, tasks, since: flag(rest, '--since'), drop: rest.includes('--drop') })
      for (const row of outcome.rows) yield* report({ audit: 'disagreement', ...row, key: row.key.slice(0, 12) })
      yield* report({ audit: 'summary', checked: outcome.checked, skipped: outcome.skipped, rows: outcome.rows.length })
      if (outcome.rows.length > 0) {
        const refused = outcome.rows.flatMap(row => row.refused)
        yield* Console.error(
          rest.includes('--drop')
            ? `${outcome.rows.length} stored pass(es) disagree with a fresh run${refused.length === 0 ? '' : `, and ${refused.join(', ')} refused the delete`}: investigate the task, or delete the entries where the store allows it.`
            : `${outcome.rows.length} stored pass(es) disagree with a fresh run: rerun with --drop to delete them once you believe the fresh verdict.`,
        )
      }
      yield* host.setExitCode(exitCodeOf(outcome))
      return
    }
    case 'key': {
      const context = yield* contextOf(rest)
      for (const name of positional(rest)) {
        if (name === 'typecheck') {
          const outcome = yield* runTypecheck({ context, plan: true })
          for (const unit of outcome.units) yield* report({ task: `typecheck ${unit.unit}`, key: unit.key, inputs: 0 })
          continue
        }
        const tree = yield* readTree(context.cwd)
        yield* report({ task: name, ...(yield* taskKey({ task: yield* taskNamed(name), tree, context })) })
      }
      return
    }
    case 'keygen': {
      const name = machineName(rest, host)
      const generated = yield* generateMachineKey({ name })
      const signerFile = yield* signerFileFor()
      // Only `--print-seed` (a CI runner that keeps the seed in its own secret store) puts the private half on stdout.
      if (rest.includes('--print-seed')) {
        yield* Console.log(JSON.stringify(generated))
        return
      }
      // By default the seed stays in the 0600 file this writes; stdout gets the public half and the path.
      yield* writeSignerFile({ file: signerFile, signer: generated, replace: rest.includes('--replace') })
      yield* report({ name: generated.name, publicKey: generated.publicKey, file: signerFile })
      return
    }
    case 'enroll':
      return yield* enroll(rest)
    case 'signer': {
      const context = yield* contextOf(rest)
      if (context.signer === undefined) return yield* report({ signer: null, trusted: false })
      // The gate's own acceptance path: sign a probe and verify it against trusted-keys.json.
      const probe = yield* Stores.sign({
        entry: { version: 1, key: 'signer probe', task: 'signer', ok: true, millis: 0, at: new Date(0).toISOString(), log: '' },
        signer: context.signer,
      })
      return yield* report({ signer: context.signer.name, trusted: yield* Stores.verify({ entry: probe, trusted: context.trusted }) })
    }
    default:
      return yield* new CacheUsage({ message: command === undefined ? 'missing command' : `unknown command ${command}`, hint: usage })
  }
})

const crypto = Layer.mergeAll(Digest.layerWebCrypto, Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto)))

program.pipe(
  Effect.catchTag('CacheUsage', error =>
    Effect.gen(function* () {
      yield* Console.error(`${error.message}\n${error.hint}`)
      yield* (yield* Host).setExitCode(8)
    }),
  ),
  // Vitest's own process ended before it could say which files are green.
  Effect.catchTag('RunUnitFailed', error =>
    Effect.gen(function* () {
      yield* Console.error(`${error.message}\n${error.hint}`)
      yield* (yield* Host).setExitCode(error.code)
    }),
  ),
  Effect.catchTag('AuditUsage', error =>
    Effect.gen(function* () {
      yield* Console.error(`${error.message}\n${error.hint}`)
      yield* (yield* Host).setExitCode(8)
    }),
  ),
  Effect.catchTag(['SignerFileInvalid', 'SignerFileExists'], error =>
    Effect.gen(function* () {
      yield* Console.error(`${error.message}\n${error.hint}`)
      yield* (yield* Host).setExitCode(8)
    }),
  ),
  Effect.provide(Layer.mergeAll(NodeServices.layer, layerNode, FetchHttpClient.layer, crypto)),
  NodeRuntime.runMain,
)
