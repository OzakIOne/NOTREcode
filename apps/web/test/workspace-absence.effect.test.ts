// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { BrowserHost } from '@effect/ui/html'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { jj } from '@notrecode/kernel-test/child'
import { temporaryDatabase } from '@notrecode/web-testing/database'
import { ShellJobs, toolsCorePlugin, Workspace } from '@notrecode/tools-core'
import { layerStaticTokens, serve } from '@notrecode/transport'
import { connect, type TransportClient } from '@notrecode/transport/client'
import { IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { workspacePlugin } from '@notrecode/workspace'
import { workspacesBase, workspacesChanges, workspacesCreate, workspacesStatus } from '@notrecode/workspace/contracts'
import { MissingWorkspace } from '@notrecode/workspace/ui/missing-workspace'
import { ThreadPrChip } from '@notrecode/workspace/ui/thread-pr-chip'
import { WorkspaceChip } from '@notrecode/workspace/ui/workspace-chip'
import { Effect, FileSystem, Layer, Path, Queue, Ref, Schedule, Schema, Stream, type Scope } from 'effect'

/**
 * A thread without a workspace: the header chip and the missing-workspace notice share one `workspaces.status` read,
 * and a `WorkspaceNotFound` answer is “none”, so neither asks `.base`. The pull-request chip asks `workspaces.changes`
 * at once, without waiting for that status answer, and is refused once. A workspace created while the thread is open
 * shows at the next agent message. A thread with a workspace or a missing folder behaves as before.
 */

const owner = { participant: { id: 'owner', kind: 'human' as const }, scope: {}, owner: true }
const database = temporaryDatabase('workspace-absence.db')
const services = Layer.mergeAll(NodeServices.layer, database, Workspace.layer('/notrecode-installation'), ShellJobs.layer)
const jjEnvironment = {
  JJ_USER: 'Notrecode Test',
  JJ_EMAIL: 'test@notrecode.local',
  JJ_CONFIG: '/dev/null',
  GIT_AUTHOR_NAME: 'Notrecode Test',
  GIT_AUTHOR_EMAIL: 'test@notrecode.local',
  GIT_COMMITTER_NAME: 'Notrecode Test',
  GIT_COMMITTER_EMAIL: 'test@notrecode.local',
  GIT_ALLOW_PROTOCOL: 'file',
}

const waitFor = (element: HTMLElement, selector: string) =>
  Effect.suspend(() => (element.querySelector(selector) === null ? Effect.fail('not yet' as const) : Effect.void)).pipe(
    Effect.retry(Schedule.spaced('10 millis')),
    Effect.timeout('10 seconds'),
  )

const releaseElement = (created: HTMLElement) => Effect.sync(() => created.remove())

const newElement = () =>
  Effect.acquireRelease(
    Effect.sync(() => document.body.appendChild(document.createElement('div'))),
    releaseElement,
  )

const initProject = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-workspace-absence-' })
  yield* Effect.addFinalizer(() => fs.remove(`${root}-threads`, { recursive: true, force: true }).pipe(Effect.ignore))
  yield* jj({ args: ['git', 'init'], cwd: root })
  yield* fs.writeFileString(path.join(root, 'README.md'), 'base\n')
  yield* jj({ args: ['describe', '-m', 'base'], cwd: root })
  yield* jj({ args: ['bookmark', 'create', 'main', '-r', '@'], cwd: root })
  yield* jj({ args: ['new'], cwd: root })

  return root
})

const start = Effect.gen(function* () {
  const counts = yield* Ref.make<Record<string, number>>({})
  const countStarted = (id: string) => (event: { readonly _tag: string }) =>
    event._tag === 'Started' ? Ref.update(counts, map => ({ ...map, [id]: (map[id] ?? 0) + 1 })) : Effect.void
  const counter = definePlugin({
    id: 'workspace-absence-counts',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(workspacesStatus).observe({ name: 'count-status', tap: countStarted(workspacesStatus.id) }),
      contribute(workspacesBase).observe({ name: 'count-base', tap: countStarted(workspacesBase.id) }),
      contribute(workspacesChanges).observe({ name: 'count-changes', tap: countStarted(workspacesChanges.id) }),
    ]),
  })
  const kernel = yield* makeKernel([
    workspacePlugin({ command: 'jj', git: { command: 'git' }, environment: jjEnvironment, minFreeGb: 0 }),
    toolsCorePlugin(),
    counter,
  ])
  const server = yield* serve({
    expose: [workspacesStatus.id, workspacesBase.id, workspacesChanges.id, workspacesCreate.id],
    port: 0,
  }).pipe(Effect.provideService(Kernel, kernel), Effect.provide(layerStaticTokens(new Map([['page-token', owner]]))))
  const client = yield* connect(server.wsUrl, { token: 'page-token' })

  return { kernel, client, counts }
})

const provideClient =
  (client: TransportClient) =>
  <A, E>(effect: Effect.Effect<A, E, KernelClient | IslandParams | Scope.Scope>): Effect.Effect<A, E, Scope.Scope> =>
    effect.pipe(Effect.provideService(KernelClient, KernelClient.of(client)), Effect.provideService(IslandParams, IslandParams.of({ threadId: 't1' })))

/** The page's connection, with a test-controlled `messages.watch` stream so an agent message can arrive on demand. */
const withMessageWatch = (client: TransportClient, events: Queue.Queue<unknown>): TransportClient => ({
  ...client,
  stream: (operation, input, options) =>
    operation.id === 'messages.watch'
      ? Stream.fromQueue(events).pipe(Stream.mapEffect(event => Schema.decodeUnknownEffect(operation.output)(event).pipe(Effect.orDie)))
      : client.stream(operation, input, options),
})

const agentMessage = (thread: string) => ({
  _tag: 'Delta',
  cursor: 1,
  message: {
    id: 'm1',
    thread,
    seq: 1,
    parts: [{ _tag: 'Text', text: 'Working on it.' }],
    author: { id: 'agent-1', kind: 'agent', installation: null },
    onBehalfOf: null,
    correlationId: 'c1',
    at: 1,
  },
})

describe('a thread without a workspace', () => {
  it.layer(NodeSocket.layerWebSocketConstructor, { excludeTestServices: true })(it => {
    it.effect(
      'asks one shared status read, shows a workspace at the next agent message, and keeps the missing folder notice',
      () =>
        Effect.gen(function* () {
          const root = yield* initProject
          const t = yield* start

          const client = provideClient(t.client)
          /** The server has answered each of these calls at least once: every view of the page has drawn. */
          const answered = (id: string) =>
            Ref.get(t.counts).pipe(Effect.repeat({ schedule: Schedule.spaced('10 millis'), until: seen => (seen[id] ?? 0) > 0 }), Effect.timeout('10 seconds'))
          yield* Effect.scoped(
            Effect.gen(function* () {
              const missingElement = yield* newElement()
              const chipElement = yield* newElement()
              const prElement = yield* newElement()
              // The page draws the three at once: the notice and the header chip share one status read in flight; the pull-request chip asks its changes at once.
              yield* Effect.all(
                [
                  client(BrowserHost.mountEffect(MissingWorkspace, {}, missingElement, { head: false })),
                  client(BrowserHost.mountEffect(WorkspaceChip, {}, chipElement, { head: false })),
                  client(BrowserHost.mountEffect(ThreadPrChip, {}, prElement, { head: false })),
                ],
                { concurrency: 'unbounded' },
              )
              yield* waitFor(chipElement, '[data-workspace-chip="none"]')
              yield* waitFor(prElement, '[data-thread-pr="none"]')
              yield* answered(workspacesStatus.id)
              const absent = yield* Ref.get(t.counts)
              assert.strictEqual(absent['workspaces.status'], 1, `one shared status call: ${JSON.stringify(absent)}`)
              assert.isUndefined(absent['workspaces.base'], `no base read without a workspace: ${JSON.stringify(absent)}`)
              assert.strictEqual(absent['workspaces.changes'], 1, `the pull-request chip asks its changes once, at once: ${JSON.stringify(absent)}`)
            }),
          )

          // A workspace created while the thread is open shows at the next agent message, with no cache in between.
          let createdPath = ''
          const events = yield* Queue.unbounded<unknown>()
          const live = provideClient(withMessageWatch(t.client, events))
          yield* Effect.scoped(
            Effect.gen(function* () {
              const element = yield* Effect.acquireRelease(
                Effect.sync(() => document.body.appendChild(document.createElement('div'))),
                releaseElement,
              )
              yield* live(BrowserHost.mountEffect(WorkspaceChip, {}, element, { head: false }))
              yield* waitFor(element, '[data-workspace-chip="none"]')
              createdPath = (yield* t.kernel.invoke(workspacesCreate, { thread: 't1', project: root })).path
              yield* Queue.offer(events, agentMessage('t1'))
              yield* waitFor(element, '[data-workspace-chip="landed"]')
            }),
          )

          // With a workspace, the notice and the pull-request chip still read what they always did.
          yield* Effect.scoped(
            Effect.gen(function* () {
              const missingElement = yield* newElement()
              yield* client(BrowserHost.mountEffect(MissingWorkspace, {}, missingElement, { head: false }))
              const prElement = yield* newElement()
              yield* client(BrowserHost.mountEffect(ThreadPrChip, {}, prElement, { head: false }))
              yield* waitFor(prElement, '[data-thread-pr="none"]')
              yield* answered(workspacesBase.id)
              yield* answered(workspacesChanges.id)
              const present = yield* Ref.get(t.counts)
              assert.isAbove(present['workspaces.status'] ?? 0, 1, `the workspace read its status again: ${JSON.stringify(present)}`)
              assert.isAbove(present['workspaces.base'] ?? 0, 0, `a workspace reads its base as before: ${JSON.stringify(present)}`)
              assert.isAbove(present['workspaces.changes'] ?? 0, 0, `a workspace reads its changes as before: ${JSON.stringify(present)}`)
            }),
          )

          // The folder gone: the same notice as before, naming the folder.
          const fs = yield* FileSystem.FileSystem
          yield* fs.remove(createdPath, { recursive: true, force: true })
          const notice = yield* Effect.scoped(
            Effect.gen(function* () {
              const element = yield* newElement()
              yield* client(BrowserHost.mountEffect(MissingWorkspace, {}, element, { head: false }))
              yield* waitFor(element, '[data-missing-workspace="shown"]')

              return element.textContent ?? ''
            }),
          )
          assert.include(notice, createdPath, 'the notice names the gone folder, as before')
        }).pipe(Effect.scoped, Effect.provide(services)),
      90_000,
    )

    it.effect(
      'the pull-request chip asks its changes without waiting for a status answer',
      () =>
        Effect.gen(function* () {
          const t = yield* start
          // `workspaces.status` is held: its answer never comes, so only a chip that does not wait for it can ask its changes.
          const held: TransportClient = {
            ...t.client,
            invoke: (operation, input, options) => (operation.id === workspacesStatus.id ? Effect.never : t.client.invoke(operation, input, options)),
          }
          const client = provideClient(held)
          yield* Effect.scoped(
            Effect.gen(function* () {
              const element = yield* newElement()
              yield* client(BrowserHost.mountEffect(ThreadPrChip, {}, element, { head: false }))
              const seen = yield* Ref.get(t.counts).pipe(
                Effect.repeat({ schedule: Schedule.spaced('10 millis'), until: counted => (counted['workspaces.changes'] ?? 0) > 0 }),
                Effect.timeout('10 seconds'),
              )
              assert.isAbove(seen['workspaces.changes'] ?? 0, 0, `the chip asked its changes: ${JSON.stringify(seen)}`)
              yield* waitFor(element, '[data-thread-pr="none"]')
            }),
          )
        }).pipe(Effect.scoped, Effect.provide(services)),
      90_000,
    )
  })
})
