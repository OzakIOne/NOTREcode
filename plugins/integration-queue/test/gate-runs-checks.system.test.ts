import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { projectChecksPlugin } from '@notrecode/project-checks'
import { type CheckDefinition, checksGet } from '@notrecode/project-checks/contracts'
import { runsPlugin } from '@notrecode/runs'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { toolsCorePlugin } from '@notrecode/tools-core'
import { workspacePlugin } from '@notrecode/workspace'
import { workspacesRevision } from '@notrecode/workspace/contracts'
import { Effect, Fiber, Layer } from 'effect'
import { integrationsEnqueue } from '../src/contracts.ts'
import { integrationQueuePlugin } from '../src/index.ts'
import { asThread, collect, database, initRepo, jj, platform, preparedThread } from './harness.ts'

/**
 * A landing gate runs the project's checks on the candidate tree in a real child and records the receipt, then lands.
 * Every gate does this: nothing is loaded or consulted first, so a batch depends only on the repository and the child.
 */

/** The identity every scratch repository gets: a fresh temporary home has no global jj config. */
const environment = {
  JJ_USER: 'Notrecode Test',
  JJ_EMAIL: 'test@notrecode.local',
  GIT_AUTHOR_NAME: 'Notrecode Test',
  GIT_AUTHOR_EMAIL: 'test@notrecode.local',
  GIT_COMMITTER_NAME: 'Notrecode Test',
  GIT_COMMITTER_EMAIL: 'test@notrecode.local',
  GIT_ALLOW_PROTOCOL: 'file',
}

/**
 * The project's one check: it runs in the candidate tree and prints the marker the receipt carries, so the receipt is
 * evidence that a real child started on the tree the batch gate was gating. `test -f gate-marker.txt` is the tree's own
 * change: a child that ran anywhere else prints nothing.
 */
const declaredChecks: ReadonlyArray<CheckDefinition> = [{ id: 'mark', command: '/bin/sh', args: ['-c', 'test -f gate-marker.txt && printf "child-ran\\n"'] }]

/** One queue kernel for one trial: runs, threads, jj workspaces, the file and shell tools, project checks and the queue. */
const boot = (input: { readonly filename: string; readonly jj: string }) =>
  Effect.gen(function* () {
    // Built for the whole trial, not around this effect: a layer provided here closes its connection when boot returns.
    const services = yield* Layer.build(SqlitePlatform.node({ filename: input.filename }))
    return yield* makeKernelWithBus([
      runsPlugin(),
      threadsPlugin,
      workspacePlugin({ command: input.jj, git: { command: 'git', environment }, environment }),
      toolsCorePlugin(),
      projectChecksPlugin({ checks: [...declaredChecks] }),
      integrationQueuePlugin({ batchSize: 1 }),
    ]).pipe(Effect.provideContext(services))
  })

/**
 * Queues one thread through a real scratch repository, waits for its entry to settle and returns the row, the receipt
 * the gate left, the candidate revision the private workspace held before the gate (what the receipt must name) and the
 * commit `main` names afterwards.
 */
const land = Effect.gen(function* () {
  const { root, command } = yield* initRepo
  const kernel = yield* boot({ filename: yield* database, jj: command })
  const thread = yield* preparedThread(kernel, {
    root,
    title: 'gate runs the checks',
    file: 'gate-marker.txt',
    content: 'gate\n',
    message: 'adds gate-marker.txt',
  })

  const candidate = (yield* kernel.invoke(workspacesRevision, { thread: thread.id })).commitId
  const baseBefore = yield* jj(command, ['log', '--no-graph', '-r', 'main', '-T', 'commit_id'], root)

  const watched = yield* collect(kernel, 1)
  yield* kernel.invoke(integrationsEnqueue, { thread: thread.id }).pipe(withInvocation(asThread(thread.id)))
  const outcome = yield* Fiber.join(watched)
  const entry = [...outcome.latest.values()][0]
  const receipt = entry?.checkRunId === null || entry?.checkRunId === undefined ? null : yield* kernel.invoke(checksGet, { runId: entry.checkRunId })
  const main = yield* jj(command, ['log', '--no-graph', '-r', 'main', '-T', 'commit_id'], root)

  return { entry, receipt, main, candidate, baseBefore }
})

describe('the integration queue gate runs the checks on the candidate', () => {
  it.live(
    'the gate runs a real child on the candidate tree, records its receipt and lands',
    () =>
      Effect.gen(function* () {
        const { entry, receipt, main, candidate, baseBefore } = yield* land

        assert.strictEqual(entry?.status, 'landed', entry?.note ?? 'the batch landed')
        assert.isNotNull(entry?.settledAt ?? null, 'the row is terminal, not parked mid-flight')
        assert.strictEqual(receipt?.status, 'passed')
        assert.deepStrictEqual(
          receipt?.results.map(result => result.checkId),
          ['mark'],
          'the declared check ran',
        )
        assert.match(receipt?.results[0]?.output ?? '', /child-ran/u, 'a real child started and printed its marker')
        assert.strictEqual(receipt?.revision ?? null, candidate, 'the receipt names the exact candidate revision the gate gated')
        assert.notStrictEqual(main, baseBefore, 'the base advanced: the batch landed')
        assert.isNull(entry?.note ?? null, 'a fresh run is not something the landing has to explain')
      }).pipe(Effect.provide(platform)),
    60_000,
  )
})
