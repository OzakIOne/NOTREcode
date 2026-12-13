import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel'
import { runsApprove, runsGet } from '@notrecode/runs'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Option, type Scope } from 'effect'
import { agentRun } from '../src/index.ts'
import { scratch, session } from './harness.ts'

/**
 * A daily-driver finding: with the default `ask` approvals, an
 * agent that read a file and then edits it is refused `FileNotRead` (`never-read`) once the edit is approved, because
 * the CLI is one process per command: the turn parks in the first, and `notre runs approve` resumes the run in the second,
 * where the read receipt lived only in the first process's memory. The read then comes back from the run journal, never
 * from a live `fs.read`, so the approved edit saw an empty ledger.
 *
 * What a user expects: read, get asked once, approve, the edit applies.
 */

const model = 'scripted/default'
const file = 'src/math.ts'
const original = 'export const add = (a: number, b: number): number => a - b\nexport const double = (n: number): number => add(n, n)\n'
const fixed = 'export const add = (a: number, b: number): number => a + b\nexport const double = (n: number): number => add(n, n)\n'
const agentLoop = { agents: [{ id: 'default', model, approvalMode: 'ask' as const }] }

const live = <A, E>(name: string, test: () => Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)))

describe('a read receipt across a parked approval', () => {
  live('the edit an approval resumed in a new process applies: read, park, approve, edit', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const fs = yield* FileSystem.FileSystem
      yield* fs.makeDirectory(`${dirs.workspace}/src`, { recursive: true })
      yield* dirs.write(file, original)
      const common = { home: dirs.home, workspace: dirs.workspace, agentLoop }

      // Boot 1: the model reads, then asks to edit, which parks the turn; the process ends with it parked.
      const parked = yield* session(
        {
          ...common,
          turns: [
            { toolCalls: [{ name: 'fs_read', params: { path: file } }] },
            { toolCalls: [{ name: 'fs_edit', params: { path: file, edits: [{ old: 'a - b', new: 'a + b' }] } }] },
          ],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: `fix ${file}` })
          yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: `Read ${file} and fix add.` }] })
          const run = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'default', wait: true })
          assert.strictEqual(run.state, 'waitingApproval', 'the edit waits for the person')
          const approval = (yield* kernel.invoke(runsGet, { runId: run.runId })).pendingApproval

          assert.include(approval?.request?.tool ?? '', 'fs.edit')
          return { runId: run.runId, key: approval?.key ?? '' }
        }),
      )

      // Boot 2: the approval arrives in a new process, exactly as `notre runs approve` does after `notre chat` exited.
      yield* session(
        { ...common, turns: [{ text: ['done'] }] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          yield* kernel.invoke(runsApprove, { runId: parked.runId, approval: parked.key })
          const completed = yield* kernel.invoke(runsGet, { runId: parked.runId }).pipe(
            Effect.map(run => run.state),
            Effect.repeat({ until: state => state === 'completed' || state === 'failed' }),
            Effect.timeoutOption('10 seconds'),
          )
          assert.isTrue(Option.isSome(completed), 'the resumed run finishes')
          assert.strictEqual(Option.getOrThrow(completed), 'completed', 'the resumed run completes after the edit')
        }),
      )
      assert.strictEqual(yield* dirs.read(file), fixed, 'the approved edit applied: the receipt survived the parked approval')
    }),
  )
})
