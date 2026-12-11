import { callerRootedAtOwner, contribute, type Contribution } from '@maocode/kernel'
import type { WebServer } from '@maocode/runtime-contracts/servers'
import { type Thread, threadsList } from '@maocode/threads/contracts'
import { type ThreadFacts, threadsFacts } from '@maocode/threads/facts'
import { ThreadPages } from '@maocode/threads/page-merge'
import { Duration, Effect, Option, Schema } from 'effect'
import type { ServerLinks } from './server-links.ts'

const prefix = 'server:'

/**
 * `server:<name>/<id>`: a thread (or run) a paired server holds, as this server lists and routes it. The name is the
 * pairing's own (`web-app.servers`), so the id reads as where the thread lives and never collides with a local id.
 */
export class ServerThreadIds {
  static readonly of = (server: string, id: string): string => `${prefix}${server}/${id}`

  static readonly parse = (value: string): { readonly server: string; readonly id: string } | undefined => {
    if (!value.startsWith(prefix)) return undefined
    const slash = value.indexOf('/', prefix.length)
    if (slash <= prefix.length || slash === value.length - 1) return undefined
    return { server: value.slice(prefix.length, slash), id: value.slice(slash + 1) }
  }
}

const defaultPageSize = 50

const decodeList = Schema.decodeUnknownEffect(Schema.toCodecJson(threadsList.output))
const decodeFacts = Schema.decodeUnknownEffect(Schema.toCodecJson(threadsFacts.output))

/** Only the server's own threads: a row it holds for yet another installation is that installation's to list. */
const ownRow = (thread: Thread) => !thread.id.startsWith(prefix) && !thread.id.startsWith('mao://')

export interface ServerThreadOptions {
  readonly servers: ReadonlyArray<WebServer>
  readonly links: ServerLinks
  /** How long the list waits for one paired server before it uses that server's last-known rows. Default 1.5 s. */
  readonly listBudget?: Duration.Input | undefined
}

/**
 * The owner's paired servers' threads beside this server's own (plans/work/fleet-threads-web.md): `threads.list` merges
 * each server's first rows, `threads.facts` asks the server that holds a row. Only a caller rooted at the owner gets
 * them, because each call spends the token the owner paired with; a guest or a paired device here never does.
 */
export const serverThreadContributions = (options: ServerThreadOptions): ReadonlyArray<Contribution> => {
  const budget = Duration.fromInputUnsafe(options.listBudget ?? '1500 millis')
  /** What each server last answered, so a server that goes quiet keeps its rows instead of dropping out of the list. */
  const lastKnown = new Map<string, ReadonlyArray<Thread>>()
  const lastFacts = new Map<string, ThreadFacts>()

  const pageOf = (server: WebServer, input: typeof threadsList.input.Type) =>
    Effect.gen(function* () {
      const client = yield* options.links.client(server)
      const first = { localOnly: true, limit: input.limit ?? defaultPageSize }
      const paged = input.cursor === undefined ? first : { ...first, cursor: input.cursor }
      const forwarded = input.includeArchived === undefined ? paged : { ...paged, includeArchived: input.includeArchived }
      const answer = yield* client.invokeById(threadsList.id, forwarded, { readOnly: true })
      const page = yield* decodeList(answer)
      // The project is that machine's folder: nothing here can open it, so the row carries none.
      const rows = page.threads.filter(ownRow).map(thread => ({ ...thread, id: ServerThreadIds.of(server.name, thread.id), project: null }))
      if (input.cursor === undefined) lastKnown.set(server.name, rows)
      return rows
    }).pipe(
      Effect.timeoutOption(budget),
      Effect.map(Option.getOrElse(() => (input.cursor === undefined ? (lastKnown.get(server.name) ?? []) : []))),
      Effect.orElseSucceed(() => (input.cursor === undefined ? (lastKnown.get(server.name) ?? []) : [])),
      Effect.withSpan('server threads list', { attributes: { server: server.name } }),
    )

  const factsOf = (server: WebServer, ids: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const client = yield* options.links.client(server)
      const answer = yield* client.invokeById(threadsFacts.id, { threads: [...ids] }, { readOnly: true })
      const decoded = yield* decodeFacts(answer)
      return decoded.facts.map(each => {
        const fact: ThreadFacts = {
          ...each,
          thread: ServerThreadIds.of(server.name, each.thread),
          parent: each.parent === null ? null : ServerThreadIds.of(server.name, each.parent),
          host: server.name,
        }
        lastFacts.set(fact.thread, fact)
        return fact
      })
    }).pipe(
      Effect.timeoutOption(budget),
      Effect.map(Option.getOrElse((): ReadonlyArray<ThreadFacts> => [])),
      Effect.orElseSucceed((): ReadonlyArray<ThreadFacts> => []),
      Effect.withSpan('server threads facts', { attributes: { server: server.name, threads: ids.length } }),
    )

  return [
    contribute(threadsList).finalize({
      name: 'server-threads',
      band: 'outermost',
      map: (output, input) =>
        Effect.gen(function* () {
          if (options.servers.length === 0 || input.project !== undefined || input.localOnly === true) return output
          if (!(yield* callerRootedAtOwner)) return output
          const remote = yield* Effect.forEach(options.servers, server => pageOf(server, input), { concurrency: 'unbounded' })
          return ThreadPages.merge({
            local: output,
            remote: remote.flat(),
            limit: input.limit ?? defaultPageSize,
            cursor: input.cursor,
            includeArchived: input.includeArchived === true,
          })
        }),
    }),
    contribute(threadsFacts).finalize({
      name: 'server-threads',
      band: 'outermost',
      map: (output, input) =>
        Effect.gen(function* () {
          const byServer = new Map<string, Array<string>>()
          for (const thread of input.threads) {
            const parsed = ServerThreadIds.parse(thread)
            if (parsed === undefined) continue
            byServer.set(parsed.server, [...(byServer.get(parsed.server) ?? []), parsed.id])
          }
          if (byServer.size === 0 || !(yield* callerRootedAtOwner)) return output
          const asked = options.servers.filter(server => byServer.has(server.name))
          const answered = (yield* Effect.forEach(asked, server => factsOf(server, byServer.get(server.name) ?? []), { concurrency: 'unbounded' })).flat()
          const fresh = new Map(answered.map(fact => [fact.thread, fact]))
          return {
            facts: output.facts.map(fact => {
              const parsed = ServerThreadIds.parse(fact.thread)
              if (parsed === undefined) return fact
              return fresh.get(fact.thread) ?? lastFacts.get(fact.thread) ?? { ...fact, host: parsed.server }
            }),
          }
        }),
    }),
  ]
}
