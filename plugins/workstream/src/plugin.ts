import { contribute, CurrentInvocation, definePlugin, Kernel, whenLoaded } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { contributeUi } from '@maocode/runtime-contracts/ui'
import { migrate } from '@maocode/storage'
import { Clock, Effect, FileSystem, Option, Path, Schema } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { SqlClient } from 'effect/sql'
import { WorkstreamCheck } from './check.ts'
import {
  operations,
  workstreamChangelog,
  workstreamCheck,
  workstreamNodes,
  type WorkNode,
  WorkstreamFailure,
  workstreamLink,
  WorkstreamOptions,
  workstreamRecap,
  workstreamThread,
  workstreamUnlink,
} from './contracts.ts'
import { type WorkFile, WorkstreamMarkdown } from './markdown.ts'
import { WorkstreamRecap } from './recap.ts'
import { WorkstreamRepo } from './repo.ts'
import { makeLinkStore, migrations } from './store.ts'
import { workCard } from './ui-metadata.ts'

const itemLines = {
  each: 'items',
  lines: ['{state} {text} — {workstreamTitle}[[ › {planTitle}]]'],
  empty: 'nothing changed in this window.',
}

const exposures = exposeTools({
  name: 'workstream',
  entries: [
    {
      _tag: 'Tool',
      operation: workstreamRecap.id,
      render: { _tag: 'Text', lines: [itemLines] },
    },
    {
      _tag: 'Tool',
      operation: workstreamChangelog.id,
      render: {
        _tag: 'Text',
        lines: [
          { each: 'lines', lines: ['{area}: {text} ({source})'], empty: 'nothing for users in this window.' },
          { each: 'missing', lines: ['no Changelog: line in {.}'] },
        ],
      },
    },
    {
      _tag: 'Tool',
      operation: workstreamCheck.id,
      render: { _tag: 'Text', lines: [{ each: 'issues', lines: ['{path}:{line} {rule}: {message}'], empty: 'no workstream issue in {files} files.' }] },
    },
    {
      _tag: 'Tool',
      operation: workstreamNodes.id,
      render: { _tag: 'Text', lines: [{ each: 'nodes', lines: ['{kind} {id}  {title} ({path})'], empty: 'no work file holds an id.' }] },
    },
    {
      _tag: 'Tool',
      operation: workstreamLink.id,
      cli: { flags: { threadId: 'thread' } },
      render: { _tag: 'Text', lines: [{ each: 'nodes', lines: ['{kind} {title}'] }] },
    },
    {
      _tag: 'Tool',
      operation: workstreamUnlink.id,
      cli: { flags: { threadId: 'thread' } },
      render: { _tag: 'Text', lines: [{ each: 'nodes', lines: ['{kind} {title}'], empty: 'no links left.' }] },
    },
    {
      _tag: 'Tool',
      operation: workstreamThread.id,
      cli: { flags: { threadId: 'thread' } },
      render: { _tag: 'Text', lines: [{ each: 'nodes', lines: ['{kind} {title} ({path})'], empty: 'this thread works on no workstream node.' }] },
    },
  ],
})

const noRoot = new WorkstreamFailure({
  message: 'no repository to read: maocode runs outside a project and no root was given',
  hint: 'Pass --root <repository>, or run `mao` from inside the jj repository.',
})

/** The repository the caller named, else the project the runtime runs in (`runtime.info`). */
const RuntimeInfo = Schema.Struct({ project: Schema.NullOr(Schema.String) })
const decodeRuntimeInfo = Schema.decodeUnknownOption(RuntimeInfo)

const rootOf = Effect.fn('workstream root resolve')(function* (named: string | undefined) {
  if (named !== undefined) return named
  const kernel = yield* Kernel
  if (Option.isNone(yield* Effect.option(kernel.operation('runtime.info')))) return yield* noRoot
  const info = yield* Effect.option(kernel.invokeEncoded('runtime.info', {}))
  const project = Option.flatMap(info, decodeRuntimeInfo)
  if (Option.isNone(project) || project.value.project === null) return yield* noRoot
  return project.value.project
})

const threadOf = Effect.fn('workstream thread resolve')(function* (input: { readonly threadId?: string | undefined }) {
  if (input.threadId !== undefined) return input.threadId
  const thread = (yield* CurrentInvocation).scope.thread
  if (thread !== undefined) return thread
  return yield* new WorkstreamFailure({ message: 'no thread given', hint: 'Pass --thread <id> (threadId); only a call made inside a thread defaults to it.' })
})

const workFiles = (sources: ReadonlyArray<{ readonly path: string; readonly text: string }>): ReadonlyArray<WorkFile> =>
  sources.flatMap(source => {
    const file = WorkstreamMarkdown.parse(source)
    return file === undefined ? [] : [file]
  })

/** Every id the work files hold, keyed by id: what `workstream.nodes` answers and `workstream.link` resolves against. */
const workNodesOf = (files: ReadonlyArray<WorkFile>): ReadonlyMap<string, WorkNode> => {
  const nodes = new Map<string, WorkNode>()
  for (const file of files) {
    nodes.set(file.id, { id: file.id, kind: file.kind, title: file.title, path: file.path })
    for (const item of file.items) if (item.id !== null) nodes.set(item.id, { id: item.id, kind: 'item', title: item.text, path: file.path })
  }
  return nodes
}

/**
 * The workstream plugin: recap and changelog from landed revisions, the shared check, and a thread's links to work nodes
 * with their context-column card. Reads the repository with jj, read-only; the links live in the entry point's SQLite.
 */
export const workstreamPlugin = (options: WorkstreamOptions = {}) =>
  definePlugin({
    id: 'workstream',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      const settings = yield* Schema.decodeUnknownEffect(WorkstreamOptions)(options)
      const roots = settings.roots ?? ['plans']
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'workstream', migrations })
      const store = makeLinkStore(sql)
      const services = yield* Effect.context<ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path>()

      const recap = (input: { readonly root?: string | undefined; readonly from: string; readonly to?: string | undefined }) =>
        Effect.gen(function* () {
          const root = yield* rootOf(input.root)
          const from = yield* WorkstreamRepo.commitOf({ root, revision: input.from })
          const to = yield* WorkstreamRepo.commitOf({ root, revision: input.to ?? 'trunk()' })
          const history = yield* WorkstreamRepo.history({ root, from, to })
          const before = workFiles(yield* WorkstreamRepo.filesAt({ root, revision: from, roots }))
          const after = workFiles(yield* WorkstreamRepo.filesAt({ root, revision: to, roots }))
          return { from, to, ...WorkstreamRecap.compute({ history, before, after }) }
        }).pipe(Effect.provideContext(services), Effect.withSpan('workstream recap'))

      const resolve = (root: string, ids: ReadonlyArray<string>, now: number) =>
        Effect.gen(function* () {
          const nodes = workNodesOf(workFiles(yield* WorkstreamRepo.workingFiles({ root, roots })))
          const missing = ids.filter(id => !nodes.has(id))
          if (missing.length > 0)
            return yield* new WorkstreamFailure({
              message: `no work file under ${roots.join(', ')} holds ${missing.join(', ')}`,
              hint: 'Check the id (`^id` on a checklist line, `id:` in front matter); `mao workstream check` lists the work files it reads.',
            })
          return ids.flatMap(id => {
            const node = nodes.get(id)
            return node === undefined ? [] : [{ ...node, linkedAt: now }]
          })
        }).pipe(Effect.provideContext(services))

      const view = (threadId: string) => Effect.map(store.list(threadId), nodes => ({ threadId, nodes }))

      return [
        contribute(workstreamRecap).impl({
          name: 'jj',
          strength: 'default',
          run: input =>
            Effect.map(recap(input), result => ({
              from: result.from,
              to: result.to,
              items: result.items,
              unattributed: result.unattributed,
              unknown: result.unknown,
            })),
        }),
        contribute(workstreamChangelog).impl({
          name: 'jj',
          strength: 'default',
          run: input => Effect.map(recap(input), result => ({ from: result.from, to: result.to, ...WorkstreamRecap.changelog(result) })),
        }),
        contribute(workstreamCheck).impl({
          name: 'jj',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const root = yield* rootOf(input.root)
              const files = yield* WorkstreamRepo.workingFiles({ root, roots })
              const revisions = yield* WorkstreamRepo.pending({ root, revset: 'trunk()..@' })
              return { files: files.length, revisions: revisions.length, issues: WorkstreamCheck.run({ files, revisions }) }
            }).pipe(Effect.provideContext(services), Effect.withSpan('workstream check')),
        }),
        contribute(workstreamNodes).impl({
          name: 'files',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const root = yield* rootOf(input.root)
              const nodes = [...workNodesOf(workFiles(yield* WorkstreamRepo.workingFiles({ root, roots }))).values()].sort((left, right) =>
                left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
              )
              return { nodes }
            }).pipe(Effect.provideContext(services), Effect.withSpan('workstream nodes')),
        }),
        contribute(workstreamLink).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const threadId = yield* threadOf(input)
              const nodes = yield* resolve(yield* rootOf(input.root), [...new Set(input.nodes)], yield* Clock.currentTimeMillis)
              yield* store.link(threadId, nodes)
              return yield* view(threadId)
            }).pipe(Effect.withSpan('workstream link', { attributes: { nodes: input.nodes.length } })),
        }),
        contribute(workstreamUnlink).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const threadId = yield* threadOf(input)
              yield* store.unlink(threadId, input.nodes)
              return yield* view(threadId)
            }),
        }),
        contribute(workstreamThread).impl({ name: 'sqlite', strength: 'default', run: input => Effect.flatMap(threadOf(input), view) }),
        whenLoaded(exposures),
        contributeUi({ plugin: 'workstream', entries: [workCard] }),
      ]
    }),
  })
