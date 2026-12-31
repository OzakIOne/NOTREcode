import { HostCall } from '@notrecode/web-plugin/host-call'
import { Effect, Predicate, Schema } from 'effect'
import type { KernelClient } from '@notrecode/web-plugin/client'

/**
 * A new thread that does not simply run in its folder here (`thread-view-part.ts` `CreateThread`): its own workspace,
 * made on its first send through the workspace plugin (`workspaces.create`), or another machine, through the paired
 * server (`web.serverStart`). Loaded with the first such send, so the page's entry carries none of it.
 */

const decodeElsewhere = Schema.decodeUnknownEffect(Schema.Struct({ thread: Schema.String, link: Schema.String }))

/** `web.serverStart`'s input, as the page sends it. */
type ServerStart = { server: string; title: string; text: string; project?: string; workspace?: { base?: string } }

export type StartedThread = { readonly _tag: 'elsewhere'; readonly threadId: string; readonly link: string }

/** A plain chat's folder, picked once it needs one (`threads.setProject`). */
const setFolder = (client: typeof KernelClient.Service, request: { readonly threadId: string; readonly project: string }) =>
  client.invokeById('threads.setProject', { thread: request.threadId, project: request.project })

/**
 * The thread settings a new thread's composer drafted (its tools), written on it before its first turn, as
 * `notre config set --thread` does. The approval mode is not one of them: its own operation writes it before the text is
 * posted, so a refusal keeps the message in the composer (`thread-view-part.ts`, `CreateThread`).
 */
const settle = (
  client: typeof KernelClient.Service,
  request: { readonly threadId: string; readonly settings: Readonly<Record<string, string>>; readonly correlationId: string },
) =>
  Effect.forEach(
    Object.entries(request.settings).filter(([key]) => key !== 'approvals.mode'),
    ([key, value]) =>
      client.invokeById(
        'config.set',
        { key, value, scope: 'thread', thread: request.threadId },
        request.correlationId === '' ? undefined : { correlationId: request.correlationId },
      ),
    { discard: true },
  )

/**
 * Makes the workspace of a thread created to start in one (`workspaces.create`), before its first turn runs. A
 * `WorkspaceExists` (another send already made it) is success: the workspace is there.
 */
const createWorkspace = (
  client: typeof KernelClient.Service,
  request: { readonly threadId: string; readonly project: string; readonly base: string; readonly correlationId: string },
): Effect.Effect<void, unknown> =>
  client
    .invokeById(
      'workspaces.create',
      { thread: request.threadId, project: request.project, ...(request.base === '' ? {} : { base: request.base }) },
      request.correlationId === '' ? undefined : { correlationId: request.correlationId },
    )
    .pipe(
      Effect.asVoid,
      Effect.catch(error => (Predicate.isTagged(error, 'WorkspaceExists') ? Effect.void : Effect.fail(error))),
    )

const startThread = (
  client: typeof KernelClient.Service,
  request: {
    readonly title: string
    readonly text: string
    readonly project: string
    readonly host: string
    readonly workspace: { readonly base: string } | null
    readonly correlationId: string
  },
): Effect.Effect<StartedThread, unknown> => {
  const options = request.correlationId === '' ? undefined : { correlationId: request.correlationId }
  const base = request.workspace === null || request.workspace.base === '' ? undefined : request.workspace.base
  const elsewhere: ServerStart = { server: request.host, title: request.title, text: request.text }
  if (request.project !== '') elsewhere.project = request.project
  if (request.workspace !== null) elsewhere.workspace = base === undefined ? {} : { base }
  return client.invokeById('web.serverStart', elsewhere, options).pipe(
    Effect.flatMap(decodeElsewhere),
    Effect.map(started => ({ _tag: 'elsewhere' as const, threadId: started.thread, link: started.link })),
  )
}

const decodePairedMachine = Schema.decodeUnknownEffect(Schema.Struct({ name: Schema.String }))
const decodeFolderListing = Schema.decodeUnknownEffect(Schema.Struct({ directory: Schema.String, home: Schema.String }))

const decodeConnectedHost = Schema.decodeUnknownEffect(Schema.Struct({ server: Schema.String }))

const pair = (client: typeof KernelClient.Service, name: string, url: string, code: string, token = '') =>
  client
    .invokeById('servers.add', token !== '' ? { name, url, token } : code === '' ? { name, url } : { name, url, code })
    .pipe(Effect.flatMap(decodePairedMachine))
const connect = (client: typeof KernelClient.Service, host: string) =>
  client.invokeById('fleet.hostConnect', { host }).pipe(Effect.flatMap(decodeConnectedHost))
const check = (client: typeof KernelClient.Service, host: string, project: string) =>
  HostCall.call(client, { host, operation: 'projects.browse', input: { path: `${project.replace(/\/+$/u, '')}/` }, readOnly: true }).pipe(
    Effect.flatMap(decodeFolderListing),
    Effect.map(listed => {
      const wanted = project.replace(/\/+$/u, '')
      return listed.directory === wanted || listed.directory === wanted.replace(/^~(?=\/|$)/u, listed.home)
    }),
  )

/** The start chunk's operations, loaded together on the first send that needs one. */
export class ThreadStart {
  static readonly pair = pair
  static readonly connect = connect
  static readonly check = check
  static readonly setFolder = setFolder
  static readonly settle = settle
  static readonly createWorkspace = createWorkspace
  static readonly startThread = startThread
}
