import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { runsGet } from '@notrecode/runs'
import { messagesSend, threadsCreate, threadsList } from '@notrecode/threads/contracts'
import { Effect, type Scope } from 'effect'
import { agentCompactAndContinue, agentStartNewThread } from '../src/contracts.ts'
import { agentRun } from '../src/index.ts'
import { scratch, session } from './harness.ts'

/**
 * Who may press the two next steps of a failed run. The whole runtime is booted, so the members plugin decides:
 * `bob` may only read the thread, `carol` may steer it but has only the viewer role in project `web`, `dina` may steer it
 * and is a member of `web`, and `local` owns the installation.
 */
const model = 'scripted/default'

const as = (id: string) => withInvocation({ participant: { id, kind: 'human' }, scope: {}, correlationId: `rights-${id}` })
const owner = as('local')
const bob = as('bob')
const carol = as('carol')
const dina = as('dina')

const live = <A, E>(name: string, test: () => Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), 30_000)

const say = (thread: string, text: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text }] }).pipe(owner))

/**
 * An organization with a thread in project `web` and a run that failed twice: one refusal, a compaction, a second refusal.
 * Sharing gives each person exactly the rights the case needs.
 */
const failedRunInOrg = Effect.gen(function* () {
  const kernel = yield* Kernel
  yield* kernel.invokeEncoded('orgs.create', { id: 'acme', name: 'Acme' }).pipe(owner)
  yield* kernel.invokeEncoded('members.add', { org: 'acme', participant: 'bob', role: 'viewer' }).pipe(owner)
  yield* kernel.invokeEncoded('members.add', { org: 'acme', participant: 'carol', role: 'member' }).pipe(owner)
  yield* kernel.invokeEncoded('members.add', { org: 'acme', participant: 'carol', role: 'viewer', project: 'web' }).pipe(owner)
  yield* kernel.invokeEncoded('members.add', { org: 'acme', participant: 'dina', role: 'member', project: 'web' }).pipe(owner)
  yield* kernel.invokeEncoded('members.add', { org: 'acme', participant: 'agent:default', role: 'member' }).pipe(owner)
  const thread = yield* kernel.invoke(threadsCreate, { title: 'still too long', project: 'web' }).pipe(owner)
  yield* kernel.invokeEncoded('threads.share', { thread: thread.id, with: 'bob', rights: ['read'] }).pipe(owner)
  yield* kernel.invokeEncoded('threads.share', { thread: thread.id, with: 'carol', rights: ['read', 'steer'] }).pipe(owner)
  yield* kernel.invokeEncoded('threads.share', { thread: thread.id, with: 'dina', rights: ['read', 'steer'] }).pipe(owner)
  yield* say(thread.id, 'first question')
  yield* kernel
    .invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'old answer' }] })
    .pipe(withInvocation({ participant: { id: 'agent:default', kind: 'agent' }, scope: { thread: thread.id }, correlationId: 'seed-answer-1' }))
  yield* say(thread.id, 'second question')
  const run = yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true }).pipe(owner)
  assert.strictEqual(run.state, 'failed')

  return { thread: thread.id, run: run.runId }
})

/** Threads the installation holds, counted as the owner reads them. */
const threadCount = Effect.flatMap(Effect.service(Kernel), kernel =>
  kernel.invoke(threadsList, { includeArchived: true, localOnly: true, limit: 200 }).pipe(
    owner,
    Effect.map(page => page.threads.length),
  ),
)

const sessionOptions = (dirs: { readonly home: string; readonly workspace: string }) => ({
  home: dirs.home,
  workspace: dirs.workspace,
  config: true,
  agentLoop: {
    agents: [{ id: 'default', model, tools: [] }],
    compaction: { contextWindow: 1_000_000, threshold: 0.9, keepRecentTurns: 1, pruneMinChars: 100_000 },
  },
  turns: [{ fail: 'context-length' }, { text: ['SUMMARY'] }, { fail: 'context-length' }] as const,
})

describe('the next steps of a failed run follow the rights on its thread', () => {
  live('a reader of the thread is refused Compact and continue, and the failed run stays failed', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        sessionOptions(dirs),
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const failed = yield* failedRunInOrg
          const refused = yield* kernel.invoke(agentCompactAndContinue, { runId: failed.run }).pipe(bob, Effect.flip)
          assert.strictEqual(refused._tag, 'OperationDenied', `a reader may not compact the thread and run it again: ${JSON.stringify(refused)}`)
          assert.strictEqual((yield* kernel.invoke(runsGet, { runId: failed.run }).pipe(owner)).state, 'failed')
        }),
      )
    }),
  )

  live('a reader of the thread is refused Start a new thread, and no thread is made', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        sessionOptions(dirs),
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const failed = yield* failedRunInOrg
          const before = yield* threadCount
          const refused = yield* kernel.invoke(agentStartNewThread, { runId: failed.run }).pipe(bob, Effect.flip)
          assert.strictEqual(refused._tag, 'OperationDenied', `a reader may not start a thread from the failed run: ${JSON.stringify(refused)}`)
          assert.strictEqual(yield* threadCount, before, 'no thread was made')
        }),
      )
    }),
  )

  live('Start a new thread is judged as the person who pressed: steer on the thread without queue in its project is refused', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        sessionOptions(dirs),
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const failed = yield* failedRunInOrg
          const before = yield* threadCount
          const refused = yield* kernel.invoke(agentStartNewThread, { runId: failed.run }).pipe(carol, Effect.flip)
          // threads.create runs as carol and is refused there; the agent loop reports that refusal as its own failure.
          assert.strictEqual(refused._tag, 'AgentLoopFailure', `carol has steer here but may not start threads in project web: ${JSON.stringify(refused)}`)
          assert.include(JSON.stringify(refused), 'the new thread failed: OperationDenied', 'the refusal is threads.create judging carol')
          assert.strictEqual(yield* threadCount, before, 'no thread was made for carol')
        }),
      )
    }),
  )

  live('two people pressing Start a new thread on one failed run each get their own thread, and one person gets the same one back', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        sessionOptions(dirs),
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const failed = yield* failedRunInOrg
          const ownerThread = yield* kernel.invoke(agentStartNewThread, { runId: failed.run }).pipe(owner)
          const dinaThread = yield* kernel.invoke(agentStartNewThread, { runId: failed.run }).pipe(dina)
          const dinaAgain = yield* kernel.invoke(agentStartNewThread, { runId: failed.run }).pipe(dina)
          assert.notStrictEqual(dinaThread.threadId, ownerThread.threadId, 'the idempotency key is kept apart per person')
          assert.strictEqual(dinaAgain.threadId, dinaThread.threadId, 'the same person pressing again gets the thread made')
        }),
      )
    }),
  )
})
