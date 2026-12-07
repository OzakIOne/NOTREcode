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
  workstreamAsksCapture,
  workstreamAsksGet,
  workstreamAsksStale,
  type ThreadWork,
  workstreamChangelog,
  workstreamCheck,
  WorkstreamFailure,
  workstreamLink,
  WorkstreamOptions,
  workstreamRecap,
  workstreamThread,
  workstreamUnlink,
} from './contracts.ts'
import { type WorkFile, WorkstreamMarkdown } from './markdown.ts'
import { proposeCaptures } from './asks.ts'
import { WorkstreamStale } from './stale.ts'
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
    {
      _tag: 'Tool',
      operation: workstreamAsksGet.id,
      cli: { flags: { id: 'id' } },
      render: { _tag: 'Text', lines: ['{state} {text} ({path}:{line}) owner:{owner} claimed:{claimed} canonical:{canonical}'] },
    },
    {
      _tag: 'Tool',
      operation: workstreamAsksCapture.id,
      render: { _tag: 'Text', lines: [{ each: 'proposed', lines: ['{state} {text} ({seen})[[ dupe {dupe}]]'], empty: 'no new ask.' }] },
    },
    {
      _tag: 'Tool',
      operation: workstreamAsksStale.id,
      render: {
        _tag: 'Text',
        lines: [{ each: 'agentLines', lines: ['{kind} {text} ({ageMs}ms)'], empty: 'no ask to chase.' }],
      },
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
          const files = workFiles(yield* WorkstreamRepo.workingFiles({ root, roots }))
          const nodes = new Map<string, ThreadWork['nodes'][number]>()
          for (const file of files) {
            nodes.set(file.id, { id: file.id, kind: file.kind, title: file.title, path: file.path, linkedAt: now })
            for (const item of file.items)
              if (item.id !== null) nodes.set(item.id, { id: item.id, kind: 'item', title: item.text, path: file.path, linkedAt: now })
            for (const ask of file.asks) nodes.set(ask.id, { id: ask.id, kind: 'ask', title: ask.text, path: file.path, linkedAt: now })
          }
          const missing = ids.filter(id => !nodes.has(id))
          if (missing.length > 0)
            return yield* new WorkstreamFailure({
              message: `no work file under ${roots.join(', ')} holds ${missing.join(', ')}`,
              hint: 'Check the id (`^id` on a checklist line, `id:` in front matter); `mao workstream check` lists the work files it reads.',
            })
          return ids.flatMap(id => {
            const node = nodes.get(id)
            return node === undefined ? [] : [node]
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
              const proven = yield* WorkstreamRepo.ancestors({ root, revisions: WorkstreamCheck.landedRevs(files) })
              return { files: files.length, revisions: revisions.length, issues: WorkstreamCheck.run({ files, revisions, proven }) }
            }).pipe(Effect.provideContext(services), Effect.withSpan('workstream check')),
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
        contribute(workstreamAsksGet).impl({
          name: 'jj',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const root = yield* rootOf(input.root)
              const files = workFiles(yield* WorkstreamRepo.workingFiles({ root, roots }))
              const asks = files.flatMap(file => file.asks.map(ask => ({ ask, path: file.path })))
              const found = asks.find(each => each.ask.id === input.id)
              if (found === undefined)
                return yield* new WorkstreamFailure({
                  message: `no ask ^${input.id} in the work files under ${roots.join(', ')}`,
                  hint: 'Capture it first (`mao workstream asks capture --apply`), or list the asks `node --run plans:check` reads.',
                })
              const ask = found.ask
              const answerSeq = ask.answer?.startsWith('#') === true ? Number(ask.answer.slice(1)) : null
              const answerMessage = answerSeq === null ? null : (input.messages?.find(message => message.seq === answerSeq) ?? null)
              const proven = yield* WorkstreamRepo.ancestors({ root, revisions: ask.revs })
              const threads = yield* store.threadsOf(ask.id)
              return {
                id: ask.id,
                text: ask.text,
                state: ask.state,
                seen: ask.seen,
                answer: ask.answer,
                revs: ask.revs,
                owner: ask.owner,
                dupe: ask.dupe,
                reason: ask.reason,
                claimed: ask.claimed,
                path: found.path,
                line: ask.line,
                canonical: ask.dupe !== null && asks.some(each => each.ask.id === ask.dupe) ? ask.dupe : null,
                answerMessage,
                commits: ask.revs.map(id => ({ id, onTrunk: proven.has(id) })),
                threads,
              }
            }).pipe(Effect.provideContext(services), Effect.withSpan('workstream asks get')),
        }),
        contribute(workstreamAsksCapture).impl({
          name: 'jj',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const root = yield* rootOf(input.root)
              const files = workFiles(yield* WorkstreamRepo.workingFiles({ root, roots }))
              const existing = files.flatMap(file => file.asks)
              const result = proposeCaptures({ messages: input.messages, annotations: input.annotations ?? [], existing, cursor: input.cursor })
              if (input.apply !== true) return { applied: false, proposed: [...result.proposed], written: [], skipped: result.skipped }
              const target = input.path ?? `${roots[0] ?? 'plans'}/work/asks.md`
              const file = files.find(each => each.path === target)
              if (file === undefined)
                return yield* new WorkstreamFailure({
                  message: `no work file to capture into at ${target}`,
                  hint: 'Seed `plans/work/asks.md` with front matter `work: workstream` and an `id:` (plans/work/work-hierarchy.md §3), or pass --path <work file>.',
                })
              const fs = yield* FileSystem.FileSystem
              const path = yield* Path.Path
              const fullPath = path.join(root, target)
              const asksFileFailure = (error: { readonly message: string }) =>
                new WorkstreamFailure({
                  message: `the asks file could not be read or written: ${error.message}`,
                  hint: 'Check that the work file is writable and not locked, then retry; the file is unchanged.',
                })
              const current = yield* fs.readFileString(fullPath).pipe(Effect.mapError(asksFileFailure))
              const ids = new Set(files.flatMap(each => each.asks.map(ask => ask.id)))
              const fresh = result.proposed.filter(proposal => !ids.has(proposal.id))
              if (fresh.length === 0) return { applied: true, proposed: [...result.proposed], written: [], skipped: result.skipped + result.proposed.length }
              const lines = fresh.map(proposal =>
                WorkstreamMarkdown.renderAsk({
                  id: proposal.id,
                  text: proposal.text,
                  checked: false,
                  state: proposal.state,
                  seen: proposal.seen,
                  answer: null,
                  revs: [],
                  owner: null,
                  dupe: proposal.dupe,
                  reason: null,
                }),
              )
              const endsWithNewline = current.endsWith('\n')
              const firstLine = current.split('\n').length + (endsWithNewline ? 0 : 1)
              yield* fs.writeFileString(fullPath, `${current}${endsWithNewline ? '' : '\n'}${lines.join('\n')}\n`).pipe(Effect.mapError(asksFileFailure))
              return {
                applied: true,
                proposed: [...result.proposed],
                written: fresh.map((proposal, index) => ({ id: proposal.id, path: target, line: firstLine + index })),
                skipped: result.skipped + (result.proposed.length - fresh.length),
              }
            }).pipe(Effect.provideContext(services), Effect.withSpan('workstream asks capture')),
        }),
        contribute(workstreamAsksStale).impl({
          name: 'jj',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const root = yield* rootOf(input.root)
              const files = workFiles(yield* WorkstreamRepo.workingFiles({ root, roots }))
              const asks = files.flatMap(file => file.asks)
              const revs = yield* WorkstreamRepo.commitTimes({ root, revisions: asks.flatMap(ask => ask.revs) })
              const now = input.now ?? (yield* Clock.currentTimeMillis)
              const view = WorkstreamStale.compute({
                asks,
                messages: input.messages ?? [],
                revs,
                now,
                since: input.since,
                answeredHours: input.answeredHours ?? 12,
                builtHours: input.builtHours ?? 24,
                landedHours: input.landedHours ?? 48,
                expireDays: input.expireDays ?? 14,
                nudgeDays: input.nudgeDays ?? 7,
                maxAgentLines: input.maxAgentLines ?? 5,
                maxNudges: input.maxNudges ?? 3,
              })
              return {
                flags: [...view.flags],
                agentLines: [...view.agentLines],
                nudges: [...view.nudges],
                expired: [...view.expired],
                medianCloseMs: view.medianCloseMs,
              }
            }).pipe(Effect.provideContext(services), Effect.withSpan('workstream asks stale')),
        }),
        whenLoaded(exposures),
        contributeUi({ plugin: 'workstream', entries: [workCard] }),
      ]
    }),
  })
