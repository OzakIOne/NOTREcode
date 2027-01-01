import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { runsGet, runsRetry } from '@notrecode/runs/contracts'
import { threadsCreate, threadsGet } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import { AgentLoopFailure, agentCompactAndContinue, agentStartNewThread, contextCompact } from '../contracts.ts'
import { dependencyFailure } from './run-common.ts'
import type { ContributionDomain } from './sources.ts'

/** The failed run: its thread is what the actions work on; a run with none cannot be continued here. */
const failedRun = Effect.fn('failure action run')(function* (runId: string) {
  const kernel = yield* Kernel
  return yield* kernel.invoke(runsGet, { runId }).pipe(Effect.mapError(dependencyFailure('the run')))
})

const threadOf = Effect.fn('failure action thread')(function* (runId: string, threadId: string | null) {
  if (threadId !== null) return threadId
  return yield* new AgentLoopFailure({ message: `run ${runId} has no thread to continue.`, hint: 'Start a new turn on a thread instead.' })
})

/** The two "next step" operations a failed run offers beside Retry (`AgentLoopFailure.action`). */
export const failureActionDomain: ContributionDomain = {
  file: 'failure-actions.ts',
  order: 16,
  build: () =>
    Effect.succeed([
      contribute(agentCompactAndContinue).impl({
        name: 'compact-and-retry',
        strength: 'default',
        run: input =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const run = yield* failedRun(input.runId)
            // A press on an attempt that already went on (its first press's retry wrote the run) counts once: nothing to do.
            if (run.state !== 'failed') return { runId: input.runId, compacted: true }
            const threadId = yield* threadOf(input.runId, run.threadId)
            // One key per failed attempt: a double press on the same attempt counts once, a later refusal compacts again.
            const result = yield* kernel
              .invoke(contextCompact, { threadId, force: true, idempotencyKey: `${input.runId}/compact-and-continue/${run.updatedAt}` })
              .pipe(Effect.mapError(dependencyFailure('the thread compaction')))
            // Nothing before the recent turns is left to summarize, so a run again would meet the same refusal.
            if (!result.compacted)
              return yield* new AgentLoopFailure({
                message: `Nothing earlier in the thread is left to summarize, so run ${input.runId} would fail the same way.`,
                hint: 'Start a new thread: the next message goes there.',
              })

            yield* kernel.invoke(runsRetry, { runId: input.runId }).pipe(Effect.mapError(dependencyFailure('runs.retry')))

            return { runId: input.runId, compacted: true }
          }),
      }),
      contribute(agentStartNewThread).impl({
        name: 'new-thread',
        strength: 'default',
        run: input =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const run = yield* failedRun(input.runId)
            const threadId = yield* threadOf(input.runId, run.threadId)
            const source = yield* kernel.invoke(threadsGet, { thread: threadId }).pipe(Effect.mapError(dependencyFailure('the thread')))
            // One key per failed run: a second press returns the thread the first one made.
            const created = yield* kernel
              .invoke(threadsCreate, {
                title: source.title,
                ...(source.project === null ? {} : { project: source.project }),
                idempotencyKey: `${input.runId}/new-thread`,
              })
              .pipe(Effect.mapError(dependencyFailure('the new thread')))

            return { threadId: created.id }
          }),
      }),
    ]),
}
