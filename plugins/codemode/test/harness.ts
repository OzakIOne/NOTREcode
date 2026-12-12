import * as NodeServices from '@effect/platform-node/NodeServices'
import { agentLoopPlugin, type AgentLoopSettings } from '@maocode/agent-loop'
import { contribute, CurrentInvocation, defineOperation, definePlugin, layer, makeApprovalIssuer, type Plugin, Verdict } from '@maocode/kernel'
import { modelsPlugin, scriptedModels, type ScriptedStep } from '@maocode/models'
import { builtin, builtinPlugins, local, type Runtime } from '@maocode/runtime'
import { SqlitePlatform } from '@maocode/storage-sqlite'
import { approvalsPlugin, type ApprovalsOptions, ShellJobs, toolsCorePlugin, Workspace } from '@maocode/tools-core'
import type { Kernel } from '@maocode/kernel'
import { ConfigProvider, Effect, FileSystem, Layer, Path, Ref, Schema } from 'effect'
import type { ChildProcessSpawner } from 'effect/process'
import type { SqlClient } from 'effect/sql'
import type { CodemodeSettings } from '../src/contracts.ts'
import { codemodePlugin, codemodeToolModePlugin } from '../src/plugin.ts'

/** Provides a plugin's setup with services the runtime does not offer (a spawner, a workspace, the shell job table). */
const withSetupServices = <Rest, A>(plugin: Plugin<Rest | A>, services: Layer.Layer<A>): Plugin<Rest> =>
  definePlugin({
    id: plugin.id,
    version: plugin.version,
    operations: plugin.operations ?? [],
    setup: Effect.flatMap(Layer.build(services), context => Effect.provide(plugin.setup, context)),
  })

export const codemode = (settings: CodemodeSettings = {}) =>
  withSetupServices<SqlClient.SqlClient | Path.Path, ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem>(
    codemodePlugin(settings),
    NodeServices.layer,
  )

export const mathAdd = defineOperation({
  id: 'math.add',
  kind: 'query',
  description: 'Adds two numbers.',
  input: Schema.Struct({ a: Schema.Finite, b: Schema.Finite }),
  output: Schema.Struct({ sum: Schema.Finite }),
})

class NoteMissing extends Schema.TaggedError<NoteMissing>()('NoteMissing', { name: Schema.String, hint: Schema.String }) {}

export const notesGet = defineOperation({
  id: 'notes.get',
  kind: 'query',
  description: 'Reads a note by name.',
  input: Schema.Struct({ name: Schema.String }),
  output: Schema.Struct({ name: Schema.String, text: Schema.String }),
  error: NoteMissing,
})

export const ledgerBump = defineOperation({
  id: 'ledger.bump',
  kind: 'mutation',
  description: 'Counts calls that really ran.',
  input: Schema.Struct({}),
  output: Schema.Struct({ count: Schema.Int }),
})

const ledgerRecord = defineOperation({
  id: 'ledger.record',
  kind: 'mutation',
  description: 'Records who ran it; agents need approval.',
  input: Schema.Struct({ note: Schema.String }),
  output: Schema.Struct({ participant: Schema.String, note: Schema.String }),
})

export const ticker = defineOperation({
  id: 'ticker.watch',
  kind: 'subscription',
  description: 'A stream, which code mode cannot call.',
  input: Schema.Struct({}),
  output: Schema.Struct({ tick: Schema.Int }),
})

export interface Ledger {
  readonly bumps: Ref.Ref<number>
  readonly records: Ref.Ref<ReadonlyArray<string>>
}

export const makeLedger = Effect.all({ bumps: Ref.make(0), records: Ref.make<ReadonlyArray<string>>([]) })

/** Test operations: two queries, a counting mutation and a mutation agents must get approved. */
export const fixtures = (ledger: Ledger) =>
  definePlugin({
    id: 'fixtures',
    version: '1.0.0',
    operations: [mathAdd, notesGet, ledgerBump, ledgerRecord, ticker],
    setup: Effect.succeed([
      contribute(mathAdd).impl({ name: 'add', run: input => Effect.succeed({ sum: input.a + input.b }) }),
      contribute(notesGet).impl({
        name: 'get',
        run: input =>
          input.name === 'todo'
            ? Effect.succeed({ name: 'todo', text: 'write tests' })
            : Effect.fail(new NoteMissing({ name: input.name, hint: 'Use notes.get with name "todo".' })),
      }),
      contribute(ledgerBump).impl({
        name: 'bump',
        run: () =>
          Effect.map(
            Ref.updateAndGet(ledger.bumps, count => count + 1),
            count => ({ count }),
          ),
      }),
      contribute(ledgerRecord).admit({
        name: 'agents-ask',
        guard: () =>
          Effect.map(Effect.service(CurrentInvocation), invocation =>
            invocation.participant.kind === 'agent' ? Verdict.ask('agents ask before ledger.record') : Verdict.allow,
          ),
      }),
      contribute(ledgerRecord).impl({
        name: 'record',
        run: input =>
          Effect.gen(function* () {
            const invocation = yield* CurrentInvocation
            yield* Ref.update(ledger.records, records => [...records, invocation.participant.id])
            return { participant: invocation.participant.id, note: input.note }
          }),
      }),
    ]),
  })

/** A bare kernel with code mode, the fixtures and an in-memory SQLite journal. */
/** The test is the composition root: it approves as the human, and code mode resumes with grants from the same issuer. */
export const approvals = makeApprovalIssuer()

export const kernelLayer = (options: { readonly ledger: Ledger; readonly settings?: CodemodeSettings }) =>
  layer([codemode(options.settings), fixtures(options.ledger)], { approvalIssuer: approvals, approvalIssuers: ['codemode'] }).pipe(
    Layer.provide(Layer.mergeAll(SqlitePlatform.node({ filename: ':memory:' }), NodeServices.layer)),
    Layer.orDie,
  )

/** A fresh installation home and workspace directory. */
export const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-codemode-' })
  const home = path.join(root, 'home')
  const workspace = path.join(root, 'workspace')
  yield* fs.makeDirectory(workspace, { recursive: true })
  return {
    root,
    home,
    workspace,
    write: (name: string, text: string) => fs.writeFileString(path.join(workspace, name), text),
    read: (name: string) => fs.readFileString(path.join(workspace, name)),
  }
})

const NoConfig = Schema.Struct({})

export interface SessionOptions {
  readonly home: string
  readonly workspace: string
  readonly turns: ReadonlyArray<ScriptedStep>
  readonly agentLoop: AgentLoopSettings
  readonly codemode: CodemodeSettings
  readonly approvals?: ApprovalsOptions
}

/** One process lifetime on `home`: the local runtime with scripted models, tools-core, the agent loop and code mode. */
export const session = <A, E>(options: SessionOptions, use: Effect.Effect<A, E, Kernel | Runtime>) => {
  const tools = withSetupServices<never, Workspace | ShellJobs | ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path>(
    toolsCorePlugin(),
    Layer.mergeAll(NodeServices.layer, Workspace.layer(options.workspace), ShellJobs.layer),
  )
  const extra = [
    builtin({
      id: 'models',
      description: 'Models with the scripted provider.',
      enabledByDefault: true,
      config: NoConfig,
      plugins: () => [modelsPlugin(), scriptedModels({ turns: options.turns })],
    }),
    builtin({
      id: 'tools',
      description: 'File and shell tools.',
      enabledByDefault: true,
      config: NoConfig,
      plugins: () => (options.approvals === undefined ? [tools] : [tools, approvalsPlugin(options.approvals)]),
    }),
    builtin({
      id: 'agent-loop',
      description: 'Native agent loop.',
      enabledByDefault: true,
      config: NoConfig,
      plugins: () => [agentLoopPlugin(options.agentLoop)],
    }),
    builtin({
      id: 'codemode',
      description: 'Code mode.',
      enabledByDefault: true,
      config: NoConfig,
      plugins: () => [codemode(options.codemode), codemodeToolModePlugin(options.codemode)],
    }),
  ]
  const runtime = local({ project: null, pluginLoad: 'off', builtins: [...builtinPlugins, ...extra] })
  const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: options.home } })))
  return use.pipe(Effect.provide(runtime.pipe(Layer.provide(environment))))
}
