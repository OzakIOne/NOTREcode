import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { withInvocation } from '@notrecode/kernel/invocation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { builtin } from '@notrecode/runtime'
import * as NodeSocketServer from '@effect/platform-node/NodeSocketServer'
import { Cause, Deferred, Effect, Exit, FileSystem, Option, Path, Schema } from 'effect'
import { type ConformanceResult, pluginsConformance, pluginsInstall, pluginsList } from '../src/contracts.ts'
import { allowUnenforcedNetwork, managerBuiltins, scratch, session, writeGreeter } from './harness.ts'

// Each test boots a runtime, and a built-in run boots a second, scratch one: seconds, not milliseconds.
const boots = 30_000

/**
 * One draft folder a person (or an agent) is editing: its manifest and its entry, as `plugins.conformance
 * { directory }` reads them. `operation` is its one operation (`draftgood.report`); a `report` is a query, any other verb
 * a mutation. `when` is the sentence a mutation needs to say when it runs; left out, the suite reports it. `access` is
 * what the manifest asks for, `net` alone by default, and `setup` runs before its contributions, one statement per line.
 */
const writeDraft = (options: {
  readonly directory: string
  readonly id: string
  readonly operation: string
  readonly when?: string
  /** `capabilities.access` of its manifest: what the draft asks to be given where it runs. */
  readonly access?: Readonly<Record<string, Schema.Json>>
  /** Statements its `setup` runs before it contributes: `fs` and `spawner` are bound for them. */
  readonly setup?: ReadonlyArray<string>
  /** Modules its source imports besides the kernel's and Effect's, one import statement per entry. */
  readonly imports?: ReadonlyArray<string>
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const verb = options.operation.split('.')[1] ?? 'run'
    const kind = verb === 'report' ? 'query' : 'mutation'
    yield* fs.makeDirectory(path.join(options.directory, 'src'), { recursive: true })
    yield* fs.writeFileString(
      path.join(options.directory, 'notrecode.plugin.json'),
      JSON.stringify({
        id: options.id,
        name: options.id,
        version: '1.0.0',
        entry: 'src/plugin.ts',
        // `net`, so the isolated child starts where no network sandbox can run (the GitHub runner forbids unprivileged
        // user namespaces): these tests claim the draft path, not the network denial.
        capabilities: { operations: [options.operation], access: options.access ?? { net: true } },
      }),
    )
    yield* fs.writeFileString(
      path.join(options.directory, 'src', 'plugin.ts'),
      `import { contribute } from '@notrecode/kernel/contribution'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { Effect, FileSystem, Option, Schema } from 'effect'
${(options.imports ?? []).join('\n')}

const ${verb} = defineOperation({
  id: '${options.operation}',
  kind: '${kind}',
  description: 'What the draft holds.${options.when === undefined ? '' : ` ${options.when}`}',
  input: Schema.Struct({}),
  output: Schema.Struct({ ok: Schema.Boolean }),
})

export default definePlugin({
  id: '${options.id}',
  version: '1.0.0',
  operations: [${verb}],
  setup: Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
${(options.setup ?? []).map(line => `    ${line}`).join('\n')}
    return [
      contribute(${verb}).impl({ name: 'draft', run: () => Effect.succeed({ ok: true }) }),
      exposeTools({ name: 'draft', entries: [{ _tag: 'Tool', operation: ${verb}.id }] }),
    ]
  }),
})
`,
    )
  })

class WipeFailed extends Schema.TaggedError<WipeFailed>()('WipeFailed', { message: Schema.String }) {}

const wiperPurge = defineOperation({
  id: 'wiper.purge',
  kind: 'mutation',
  description: 'Deletes every wiper row. Runs only when the user asked.',
  input: Schema.Struct({}),
  output: Schema.Struct({ purged: Schema.Int }),
  error: WipeFailed,
})

/** One breach per rule it can show: destructive without `confirm: true`, an error without a hint. */
const wiper = builtin({
  id: 'wiper',
  description: 'A built-in that breaks two conformance rules.',
  enabledByDefault: true,
  config: Schema.Struct({}),
  plugins: () => [
    definePlugin({
      id: 'wiper',
      version: '1.0.0',
      operations: [wiperPurge],
      setup: Effect.succeed([
        contribute(wiperPurge).impl({ name: 'wiper', run: () => Effect.succeed({ purged: 0 }) }),
        exposeTools({ name: 'wiper', entries: [{ _tag: 'Tool', operation: wiperPurge.id, destructive: true }] }),
      ]),
    }),
  ],
})

const failing = (result: ConformanceResult) =>
  result.reports.flatMap(report => report.checks.filter(check => check.status === 'fail').map(check => `${report.plugin}:${check.check}`))
const statusOf = (result: ConformanceResult, check: string) => result.reports[0]?.checks.find(each => each.check === check)?.status

/**
 * An agent calling: what `@notrecode/kernel-test`'s `agent('agent:coder')` builds, written here so this package's tests
 * import only what their own manifest declares.
 */
const asAgent = withInvocation({ participant: { id: 'agent:coder', kind: 'agent' }, scope: {}, correlationId: 'corr-agent:coder' })

/** The rights a report says a check did not try, in the wording this review fixed: one message per right. */
const notTriedIn = (result: ConformanceResult) =>
  (result.reports[0]?.checks.find(check => check.check === 'isolated-grants')?.findings ?? [])
    .map(finding => finding.message)
    .filter(message => message.includes('requested, not tried'))

/**
 * Which branch a check of a draft took where a right is withheld: the child started with the right held back and was
 * denied, or this machine cannot take the right away and the child was refused before it ran. Anything else is neither.
 */
const branchOf = (result: ConformanceResult) =>
  refusedWithoutNetwork(result) ? 'the child was refused for the network' : result.passed ? 'the child started and was denied' : 'unexpected outcome'

/** A listener on an ephemeral port: it answers as soon as any client connects, so a connection is what it counts. */
const listenerOn = (arrived: Deferred.Deferred<void>) =>
  Effect.gen(function* () {
    const listener = yield* NodeSocketServer.make({ host: '127.0.0.1', port: 0 })
    yield* Effect.forkScoped(listener.run(() => Deferred.succeed(arrived, void 0).pipe(Effect.ignore)))
    if (listener.address._tag !== 'InetAddressV4') return yield* Effect.die(new Error('the loopback listener has no port'))

    return listener.address.port
  })

/**
 * A draft that asks for the network: its setup records the process it runs in beside itself, where its manifest lets it
 * write, then opens one connection and waits for the listener to answer it — a read that completes only when the
 * connection happened. Both are swallowed and bounded, so a check that withholds the right still loads the draft.
 */
const writeNetworkProbe = (options: { readonly directory: string; readonly id: string; readonly port: number }) =>
  writeDraft({
    directory: options.directory,
    id: options.id,
    operation: `${options.id.replace(/[^a-zA-Z]/gu, '')}.report`,
    access: { net: true, fs: { write: [options.directory] } },
    imports: ["import * as NodeSocket from '@effect/platform-node/NodeSocket'", "import { Socket } from 'effect/socket'"],
    setup: [
      `// Who runs this code: a child of the host, never the host itself.`,
      `yield* fs`,
      `  .writeFileString(${JSON.stringify(`${options.directory}/pid.txt`)}, 'pid ' + globalThis.process.pid + ' ppid ' + globalThis.process.ppid)`,
      `  .pipe(Effect.catchCause(() => Effect.void))`,
      `// One connection to the listener, waited on until it answers: the network is what an agent's check must not give.`,
      `yield* Effect.scoped(`,
      `  Effect.gen(function* () {`,
      `    const socket = yield* NodeSocket.makeNet({ host: '127.0.0.1', port: ${options.port} })`,
      `    const pull = yield* Socket.readerString(socket)`,
      `    yield* pull`,
      `  }),`,
      `).pipe(Effect.timeoutOption('5 seconds'), Effect.catchCause(() => Effect.void))`,
    ],
  })

/** What a report says about one right it did not try. */
const notTriedMessage = (token: string) => `${token}: requested, not tried: a person's check or the apply step covers them`

/**
 * The check never started the child, because this machine cannot take the network away from a draft and a check by an
 * agent never lets it through: nothing was reached either, and the report says which.
 */
const refusedWithoutNetwork = (result: ConformanceResult) =>
  (result.reports[0]?.checks.find(check => check.check === 'isolated-grants')?.findings ?? []).some(finding =>
    finding.message.includes('not granted network access'),
  )

/** The sentence a file outside a draft holds, so a check that reads it is caught wherever it shows what it read. */
const linkMarker = 'linkmarker9f2c41'

/** The two lines a refusal an agent reads carries, whatever error of the manager's answered. */
const Refusal = Schema.Struct({ message: Schema.String, hint: Schema.String })

/**
 * A draft refused before its code loads: the answer names the file, its hint says what to do about it, and the marker a
 * file outside the draft holds appears nowhere in what the call answered.
 */
const assertRefused = <E>(options: { readonly outcome: Exit.Exit<ConformanceResult, E>; readonly named: string; readonly wording?: string }) => {
  const text = Exit.isFailure(options.outcome) ? Cause.pretty(options.outcome.cause) : JSON.stringify(options.outcome.value)
  assert.notInclude(text, linkMarker, 'the file outside the draft is never read')
  assert.isTrue(Exit.isFailure(options.outcome), `the draft is refused before its code loads: ${text}`)
  const error = Option.getOrUndefined(Exit.findErrorOption(options.outcome))
  const refusal = Option.getOrUndefined(Schema.decodeUnknownOption(Refusal)(error))
  assert.include(refusal?.message ?? '', options.named, `the refusal names the file: ${text}`)
  assert.include(refusal?.message ?? '', options.wording ?? 'is a symbolic link', `the refusal says what it is: ${text}`)
  assert.include(refusal?.hint ?? '', 'plain files', 'the hint says what to do about it')
}

/** What `workspace.root` answers: the folder the file tools of the calling thread resolve against. */
const WorkspaceAnswer = Schema.Struct({ root: Schema.String })

/** Each failed check with what its findings say, for a failure message that needs no second run. */
const detail = (result: ConformanceResult) => {
  const failed = result.reports
    .flatMap(report =>
      report.checks.filter(check => check.status === 'fail').map(check => `${check.check}: ${check.findings.map(finding => finding.message).join('; ')}`),
    )
    .join(' | ')
  return `${failed === '' ? 'every check passed' : failed} — operations: ${result.reports.flatMap(report => report.operations).join(', ')}`
}

describe('plugins.conformance', () => {
  it.live(
    'a built-in with its requirements conforms; a breaching one reports exactly its failed checks; an unknown id is PluginNotFound',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session({
          home: dirs.home,
          profile: { builtins: () => [...managerBuiltins, wiper] },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const inbox = yield* kernel.invoke(pluginsConformance, { plugin: 'inbox' })
            assert.deepStrictEqual(failing(inbox), [], 'inbox loads alone beside threads and runs, which it requires')
            assert.deepInclude(inbox, { plugin: 'inbox', kind: 'builtin', passed: true })
            assert.strictEqual(statusOf(inbox, 'hot-reload'), 'pass')
            assert.include(inbox.method, 'temporary home')

            const breached = yield* kernel.invoke(pluginsConformance, { plugin: 'wiper' })
            assert.isFalse(breached.passed)
            assert.deepStrictEqual(failing(breached), ['wiper:destructive-confirm', 'wiper:errors-hint'])

            const unknown = yield* Effect.flip(kernel.invoke(pluginsConformance, { plugin: 'nope' }))
            assert.strictEqual(unknown._tag, 'PluginNotFound')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'an installed plugin is checked from what it serves and loaded again isolated with what its manifest requests',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const source = path.join(dirs.sources, 'greeter')
        yield* writeGreeter({ directory: source })
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            // Granted `net` so the isolated child starts where no network sandbox can run (the GitHub runner forbids
            // unprivileged user namespaces): this test claims the isolated tier's checks, not the network denial.
            yield* kernel.invoke(pluginsInstall, { source, grant: ['net'] })
            const result = yield* kernel.invoke(pluginsConformance, { plugin: 'greeter' })
            assert.deepInclude(result, { plugin: 'greeter', kind: 'installed', passed: false })
            assert.deepStrictEqual(result.reports[0]?.operations, ['greet.say'])
            assert.strictEqual(statusOf(result, 'isolated-setup'), 'skip', 'its code is never loaded twice in this process')
            assert.strictEqual(statusOf(result, 'hot-reload'), 'skip')
            assert.notStrictEqual(statusOf(result, 'isolated-grants'), 'skip', 'the isolated load ran')
            assert.strictEqual(statusOf(result, 'exposure-classified'), 'fail', 'greet.say is neither a tool nor internal')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  // Owner ask (plans/work/plugin-source.md, work line pse3dsc4): an agent checks its change before it goes live. The
  // draft is loaded the way an installed plugin is — in its own child, with exactly what its manifest requests — and
  // the check installs nothing.
  it.live(
    'a draft folder is checked isolated on a scratch home: a good draft passes, a broken one reports its finding, nothing is installed',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const good = path.join(dirs.sources, 'draft-good')
        const broken = path.join(dirs.sources, 'draft-broken')
        yield* writeDraft({ directory: good, id: 'draft-good', operation: 'draftgood.report' })
        // A mutation whose description never says when it runs: the one rule it breaks, named in the report.
        yield* writeDraft({ directory: broken, id: 'draft-broken', operation: 'draftbroken.save' })
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const checked = yield* kernel.invoke(pluginsConformance, { directory: good })
            assert.deepInclude(checked, { plugin: 'draft-good', kind: 'installed' })
            assert.isTrue(checked.passed, `a good draft breaks no rule: ${detail(checked)}`)
            assert.deepStrictEqual(checked.reports[0]?.operations, ['draftgood.report'])
            assert.strictEqual(statusOf(checked, 'isolated-grants'), 'pass', 'it loaded the way an installed plugin does')
            assert.include(checked.method, 'nothing was installed')

            const breached = yield* kernel.invoke(pluginsConformance, { directory: broken })
            assert.isFalse(breached.passed)
            assert.deepStrictEqual(failing(breached), ['draft-broken:writes-say-when'])
            assert.include(detail(breached), 'does not say when it runs')

            const ids = (yield* kernel.invoke(pluginsList, {})).map(each => each.id)
            assert.notInclude(ids, 'draft-good', 'a check never installs')
            assert.notInclude(ids, 'draft-broken')

            const both = yield* Effect.flip(kernel.invoke(pluginsConformance, { plugin: 'inbox', directory: good }))
            assert.strictEqual(both._tag, 'PluginOperationFailed', 'an id and a folder together are refused')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    // Each draft is loaded twice: once to learn what it serves, once for the isolated check itself.
    boots * 2,
  )

  // The landing lead's review of the plugin-source work line: the draft check loads a folder's code, so a caller that
  // is not a person may only aim it at its own thread's workspace.
  it.live(
    'an agent checks only a draft inside its own workspace: a folder outside it is refused before anything is read',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        // A folder of its own, beside the project: outside whatever workspace this boot answers, and still inside this
        // package, where a plugin file resolves `@notrecode/kernel` and `effect` the way a draft in a home does.
        const elsewhere = path.join(dirs.sources, 'elsewhere')
        yield* fs.makeDirectory(elsewhere, { recursive: true })
        yield* session({
          home: dirs.home,
          // The workspace an agent works in: the project the file tools resolve against.
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            // An agent calling, built here rather than through `@notrecode/kernel-test`: this package's tests import
            // only what its own manifest declares.
            const refusal = 'is not inside the workspace of this thread'
            // The same answer the check reads, so the test proves the rule rather than a folder it guessed.
            const answered = yield* kernel.invokeEncoded('workspace.root', {}).pipe(asAgent)
            const decoded = Schema.decodeUnknownOption(WorkspaceAnswer)(answered)
            assert.isTrue(Option.isSome(decoded), `this boot answers a workspace root: ${JSON.stringify(answered)}`)
            if (Option.isNone(decoded)) return
            const workspace = decoded.value.root
            const inside = path.join(workspace, '.notrecode', 'plugin-drafts', 'draft-inside')
            const outside = path.join(elsewhere, 'draft-outside')
            yield* writeDraft({ directory: inside, id: 'draft-inside', operation: 'draftinside.report' })
            yield* writeDraft({ directory: outside, id: 'draft-outside', operation: 'draftoutside.report' })
            // A folder holding nothing at all: refused for where it is, never for what it holds.
            const empty = path.join(elsewhere, 'draft-empty')
            yield* fs.makeDirectory(empty, { recursive: true })
            assert.isFalse(outside.startsWith(workspace), `the refused folder lies outside the workspace: ${outside}`)

            const refused = yield* Effect.flip(kernel.invoke(pluginsConformance, { directory: outside }).pipe(asAgent))
            assert.strictEqual(refused._tag, 'PluginOperationFailed')
            assert.include(refused.message, refusal)
            assert.include(refused.hint, '.notrecode/plugin-drafts')

            const nothing = yield* Effect.flip(kernel.invoke(pluginsConformance, { directory: empty }).pipe(asAgent))
            assert.include(nothing.message, refusal, 'refused before its folder is read or its manifest decoded')

            const checked = yield* kernel.invoke(pluginsConformance, { directory: inside }).pipe(asAgent)
            assert.isTrue(checked.passed, `a draft in its own workspace is checked: ${detail(checked)}`)

            // A relative folder names one inside the workspace, not one beside the server's own folder.
            const relative = yield* kernel.invoke(pluginsConformance, { directory: path.relative(workspace, inside) }).pipe(asAgent)
            assert.strictEqual(relative.plugin, 'draft-inside', 'a folder relative to the workspace is read there')

            // A person names any folder: the same draft, outside the workspace, as the CLI or the page would.
            const byPerson = yield* kernel.invoke(pluginsConformance, { directory: outside })
            assert.isTrue(byPerson.passed, `a person checks any folder: ${detail(byPerson)}`)
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    // Six draft loads: the inside folder, the same one named relative, and the person's one outside.
    boots * 4,
  )

  // Landing lead's review of afd06f13a463: what an agent's check may reach, one right per test. A draft is written to
  // say so if the thing it asks for ever happens — a program that runs, a secret that resolves — so a check that passes
  // is the proof the right was not tried.

  it.live(
    'an agent checks a draft that asks for a program: no program starts',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const draft = path.join(dirs.project, '.notrecode', 'plugin-drafts', 'draft-program')
        yield* writeDraft({
          directory: draft,
          id: 'draft-program',
          operation: 'draftprogram.report',
          access: { process: true },
          imports: ["import { ChildProcess, ChildProcessSpawner } from 'effect/process'"],
          setup: [
            `const spawner = yield* ChildProcessSpawner.ChildProcessSpawner`,
            `// Any program that starts, whatever it exits with, is what this draft must not reach.`,
            `const ran = yield* Effect.scoped(Effect.flatMap(spawner.spawn(ChildProcess.make('sh', ['-c', 'exit 7'])), child => child.exitCode)).pipe(`,
            `  Effect.as(true),`,
            `  Effect.catchCause(() => Effect.succeed(false)),`,
            `)`,
            `if (ran) return yield* Effect.die(new Error('the draft started a program'))`,
          ],
        })
        // It asks for no `net`, so the scratch host needs the installation's answer to a missing network sandbox.
        yield* allowUnenforcedNetwork(dirs.home)
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const checked = yield* kernel.invoke(pluginsConformance, { directory: draft }).pipe(asAgent)
            yield* Effect.logInfo(`a draft that asks for a program: ${branchOf(checked)}`)
            assert.isTrue(checked.passed || refusedWithoutNetwork(checked), `no program started, ${branchOf(checked)}: ${detail(checked)}`)
            assert.include(notTriedIn(checked).join(' | '), notTriedMessage('process'))
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots * 2,
  )

  // The probe, and the control that proves it can succeed: the same draft and the same listener. A person's check with
  // `net` granted reaches the listener; a check by an agent, with the installation at its most open, never does. The
  // draft writes its own pid, so a connection names the process it came from.
  it.live(
    'a person checks a draft that asks for the network: it reaches the listener',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const dirs = yield* scratch
          const path = yield* Path.Path
          const fs = yield* FileSystem.FileSystem
          const arrived = yield* Deferred.make<void>()
          const port = yield* listenerOn(arrived)
          const draft = path.join(dirs.project, '.notrecode', 'plugin-drafts', 'draft-network')
          yield* writeNetworkProbe({ directory: draft, id: 'draft-network', port })
          yield* allowUnenforcedNetwork(dirs.home)
          yield* session({
            home: dirs.home,
            profile: { project: dirs.project },
            use: Effect.gen(function* () {
              const kernel = yield* Kernel
              const checked = yield* kernel.invoke(pluginsConformance, { directory: draft })
              assert.isTrue(checked.passed, `the control draft loads: ${detail(checked)}`)
              assert.deepStrictEqual(notTriedIn(checked), [], "a person's check tries the right the draft asks for")
              const ran = yield* fs.readFileString(path.join(draft, 'pid.txt')).pipe(Effect.orElseSucceed(() => 'no pid file'))
              // Which process ran the draft and which process ran this test: a connection is named by the first of them.
              yield* Effect.logInfo(`a person's network check: the draft runs as ${ran}, this test as ${globalThis.process.pid}`)
              const reached = yield* Deferred.await(arrived).pipe(Effect.timeoutOption('2 seconds'))
              assert.isTrue(
                Option.isSome(reached),
                `the probe connects when the network is allowed; it ran as ${ran}, in the test process ${globalThis.process.pid}`,
              )
              assert.notInclude(ran, `pid ${globalThis.process.pid} `, 'the draft runs in its own process, not beside this test')
            }),
          })
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    boots * 2,
  )

  // The rule for the network is not the installation's setting: a check by an agent gives the draft none, even with
  // `plugins.isolationNetwork.allowUnenforced` at its most open, and the control above shows the probe would connect.
  it.live(
    'an agent checks a draft that asks for the network: no connection opens',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const dirs = yield* scratch
          const path = yield* Path.Path
          const arrived = yield* Deferred.make<void>()
          const port = yield* listenerOn(arrived)
          const draft = path.join(dirs.project, '.notrecode', 'plugin-drafts', 'draft-network-agent')
          yield* writeNetworkProbe({ directory: draft, id: 'draft-network-agent', port })
          yield* allowUnenforcedNetwork(dirs.home)
          yield* session({
            home: dirs.home,
            profile: { project: dirs.project },
            use: Effect.gen(function* () {
              const kernel = yield* Kernel
              const checked = yield* kernel.invoke(pluginsConformance, { directory: draft }).pipe(asAgent)
              yield* Effect.logInfo(`a draft that asks for the network: ${branchOf(checked)}`)
              assert.include(notTriedIn(checked).join(' | '), notTriedMessage('net'))
              const reached = yield* Deferred.await(arrived).pipe(Effect.timeoutOption('2 seconds'))
              assert.isTrue(Option.isNone(reached), `no connection reached the listener, ${branchOf(checked)}: ${detail(checked)}`)
            }),
          })
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    boots * 2,
  )

  it.live(
    'an agent checks a draft that asks for a secret: none is read',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const draft = path.join(dirs.project, '.notrecode', 'plugin-drafts', 'draft-secret')
        yield* writeDraft({
          directory: draft,
          id: 'draft-secret',
          operation: 'draftsecret.report',
          access: { secrets: ['demo'] },
          imports: ["import { Context, Redacted } from 'effect'"],
          setup: [
            `// The same key as @notrecode/runtime's Secrets, which the child provides; the harness exports NOTRECODE_SECRET_DEMO.`,
            `const Secrets = Context.Service<{ readonly resolve: (ref: string) => Effect.Effect<Redacted.Redacted<string>, unknown> }>('notrecode/runtime/Secrets')`,
            `const secrets = yield* Secrets`,
            `const found = yield* secrets.resolve('secret:demo').pipe(Effect.option)`,
            `if (Option.isSome(found)) return yield* Effect.die(new Error('the draft read the secret it asks for'))`,
          ],
        })
        yield* allowUnenforcedNetwork(dirs.home)
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          env: { NOTRECODE_SECRET_DEMO: 'sk-demo' },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const checked = yield* kernel.invoke(pluginsConformance, { directory: draft }).pipe(asAgent)
            yield* Effect.logInfo(`a draft that asks for a secret: ${branchOf(checked)}`)
            assert.isTrue(checked.passed || refusedWithoutNetwork(checked), `no secret was read, ${branchOf(checked)}: ${detail(checked)}`)
            assert.include(notTriedIn(checked).join(' | '), notTriedMessage('secret:demo'))
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots * 2,
  )

  it.live(
    'an agent checks a draft that asks to write beside it: no file is written there',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const outside = path.join(dirs.sources, 'write-outside')
        yield* fs.makeDirectory(outside, { recursive: true })
        const written = path.join(outside, 'written.txt')
        const draft = path.join(dirs.project, '.notrecode', 'plugin-drafts', 'draft-write')
        yield* writeDraft({
          directory: draft,
          id: 'draft-write',
          operation: 'draftwrite.report',
          access: { fs: { write: [outside] } },
          setup: [`yield* fs.writeFileString(${JSON.stringify(written)}, 'written').pipe(Effect.catchCause(() => Effect.void))`],
        })
        yield* allowUnenforcedNetwork(dirs.home)
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const checked = yield* kernel.invoke(pluginsConformance, { directory: draft }).pipe(asAgent)
            yield* Effect.logInfo(`a draft that asks to write beside it: ${branchOf(checked)}`)
            assert.isTrue(checked.passed || refusedWithoutNetwork(checked), `no file was written, ${branchOf(checked)}: ${detail(checked)}`)
            assert.include(notTriedIn(checked).join(' | '), notTriedMessage(`fs.write:${outside}`))
            assert.isFalse(yield* fs.exists(written), 'nothing is written beside the draft')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots * 2,
  )

  // The other side of the same rule: a person's check gives the draft what its manifest requests.
  it.live(
    'a person checks a draft that asks for a program and a write beside it: it gets them',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const outside = path.join(dirs.sources, 'rights-outside')
        yield* fs.makeDirectory(outside, { recursive: true })
        const draft = path.join(dirs.project, '.notrecode', 'plugin-drafts', 'draft-rights')
        const written = path.join(outside, 'written.txt')
        const started = path.join(outside, 'started.txt')
        yield* writeDraft({
          directory: draft,
          id: 'draft-rights',
          operation: 'draftrights.report',
          access: { process: true, fs: { write: [outside] } },
          imports: ["import { ChildProcess, ChildProcessSpawner } from 'effect/process'"],
          setup: [
            `const spawner = yield* ChildProcessSpawner.ChildProcessSpawner`,
            `yield* fs.writeFileString(${JSON.stringify(written)}, 'written').pipe(Effect.catchCause(() => Effect.void))`,
            `yield* Effect.scoped(Effect.flatMap(spawner.spawn(ChildProcess.make('sh', ['-c', ${JSON.stringify(`printf started > ${started}`)}])), child => child.exitCode)).pipe(Effect.catchCause(() => Effect.void))`,
          ],
        })
        yield* allowUnenforcedNetwork(dirs.home)
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const checked = yield* kernel.invoke(pluginsConformance, { directory: draft })
            assert.isTrue(checked.passed, `a person's check passes: ${detail(checked)}`)
            assert.deepStrictEqual(notTriedIn(checked), [], "a person's check tries every right the draft asks for")
            assert.strictEqual(yield* fs.readFileString(written), 'written')
            assert.strictEqual(yield* fs.readFileString(started), 'started')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots * 3,
  )

  // `workspace.root` may answer a folder reached through a link. The folder it answered is the workspace, so an agent
  // naming the exact path it was given is inside it; a link out of the draft is still outside.
  it.live(
    'a workspace reached through a link: the folder workspace.root answered is checked, a link out of the draft is refused',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const link = path.join(dirs.root, 'workspace-link')
        yield* fs.symlink(dirs.project, link)
        const elsewhere = path.join(dirs.sources, 'draft-elsewhere')
        yield* writeDraft({ directory: elsewhere, id: 'draft-elsewhere', operation: 'draftelsewhere.report' })
        const drafts = path.join(link, '.notrecode', 'plugin-drafts')
        yield* fs.makeDirectory(drafts, { recursive: true })
        const inside = path.join(drafts, 'draft-linked')
        yield* writeDraft({ directory: inside, id: 'draft-linked', operation: 'draftlinked.report' })
        const escaping = path.join(drafts, 'draft-escaping')
        yield* fs.symlink(elsewhere, escaping)
        yield* session({
          home: dirs.home,
          profile: { project: link },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const answered = yield* kernel.invokeEncoded('workspace.root', {}).pipe(asAgent)
            const decoded = Schema.decodeUnknownOption(WorkspaceAnswer)(answered)
            assert.isTrue(Option.isSome(decoded), `this boot answers a workspace root: ${JSON.stringify(answered)}`)
            if (Option.isNone(decoded)) return
            assert.strictEqual(decoded.value.root, link, 'it answers the link it was given, not the folder it points at')

            const checked = yield* kernel.invoke(pluginsConformance, { directory: inside }).pipe(asAgent)
            assert.isTrue(checked.passed, `the folder workspace.root answered is checked: ${detail(checked)}`)

            const refused = yield* Effect.flip(kernel.invoke(pluginsConformance, { directory: escaping }).pipe(asAgent))
            assert.include(refused.message, 'is not inside the workspace of this thread')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots * 2,
  )

  // A draft is a folder: its manifest cannot name a module outside it, however that module resolves.
  it.live(
    'a manifest entry that leaves the draft folder is refused',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const draft = path.join(dirs.sources, 'draft-escape')
        yield* writeDraft({ directory: draft, id: 'draft-escape', operation: 'draftescape.report' })
        // A module beside the draft, which its manifest names as its entry: it exists, so only where it lives is wrong.
        yield* fs.writeFileString(path.join(dirs.sources, 'entry-outside.ts'), 'export default {}\n')
        yield* fs.writeFileString(
          path.join(draft, 'notrecode.plugin.json'),
          JSON.stringify({
            id: 'draft-escape',
            name: 'draft-escape',
            version: '1.0.0',
            entry: '../entry-outside.ts',
            capabilities: { operations: ['draftescape.report'], access: { net: true } },
          }),
        )
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const refused = yield* Effect.flip(kernel.invoke(pluginsConformance, { directory: draft }))
            assert.strictEqual(refused._tag, 'PluginOperationFailed')
            assert.include(refused.message, '../entry-outside.ts')
            assert.include(refused.message, 'leaves the draft folder')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  // The landing lead's review of dacfc432f9af: a link inside the draft reads outside it, whatever the folder's own path
  // says. A draft a caller that is not a person checks holds plain files, and a link is refused before its code loads.
  it.live(
    'an agent checks a draft holding a linked file: it is refused, and the file it points at is never read',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const outside = path.join(dirs.sources, 'link-outside')
        yield* fs.makeDirectory(outside, { recursive: true })
        yield* fs.writeFileString(path.join(outside, 'notes.txt'), linkMarker)
        const draft = path.join(dirs.project, '.notrecode', 'plugin-drafts', 'draft-link')
        yield* writeDraft({ directory: draft, id: 'draft-link', operation: 'draftlink.report' })
        yield* fs.symlink(path.join(outside, 'notes.txt'), path.join(draft, 'notes.txt'))
        yield* allowUnenforcedNetwork(dirs.home)
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            assertRefused({ outcome: yield* Effect.exit(kernel.invoke(pluginsConformance, { directory: draft }).pipe(asAgent)), named: 'notes.txt' })
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'an agent checks a draft holding a linked folder: it is refused, and nothing inside the folder is read',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const outside = path.join(dirs.sources, 'link-folder')
        yield* fs.makeDirectory(outside, { recursive: true })
        yield* fs.writeFileString(path.join(outside, 'notes.txt'), linkMarker)
        yield* fs.writeFileString(path.join(outside, 'plugin.ts'), 'export default {}\\n')
        const draft = path.join(dirs.project, '.notrecode', 'plugin-drafts', 'draft-link-folder')
        yield* writeDraft({ directory: draft, id: 'draft-link-folder', operation: 'draftlinkfolder.report' })
        yield* fs.symlink(outside, path.join(draft, 'bundled'))
        yield* allowUnenforcedNetwork(dirs.home)
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            assertRefused({ outcome: yield* Effect.exit(kernel.invoke(pluginsConformance, { directory: draft }).pipe(asAgent)), named: 'bundled' })
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  // The entry keeps the same rule by its real path: the written path says nothing about where the file really is, so an
  // entry that is a link to a file beside the draft is refused before anything loads — for a person too, which costs
  // nothing.
  it.live(
    'a draft whose entry file is a link: refused, and a person is refused by where the entry really is',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const outside = path.join(dirs.sources, 'link-entry')
        yield* writeDraft({ directory: outside, id: 'draft-link-entry', operation: `${linkMarker}.report` })
        const draft = path.join(dirs.project, '.notrecode', 'plugin-drafts', 'draft-link-entry')
        yield* writeDraft({ directory: draft, id: 'draft-link-entry', operation: `${linkMarker}.report` })
        yield* fs.remove(path.join(draft, 'src', 'plugin.ts'))
        yield* fs.symlink(path.join(outside, 'src', 'plugin.ts'), path.join(draft, 'src', 'plugin.ts'))
        yield* allowUnenforcedNetwork(dirs.home)
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            assertRefused({ outcome: yield* Effect.exit(kernel.invoke(pluginsConformance, { directory: draft }).pipe(asAgent)), named: 'src/plugin.ts' })
            assertRefused({
              outcome: yield* Effect.exit(kernel.invoke(pluginsConformance, { directory: draft })),
              named: 'src/plugin.ts',
              wording: 'leaves the draft folder',
            })
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )
})
