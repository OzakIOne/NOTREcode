import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runsApprove, runsGet } from '@notrecode/runs'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, type Scope, Schema } from 'effect'
import { agentContext, agentRun } from '../src/index.ts'
import { scratch, session } from './harness.ts'

/**
 * A thread with no folder at all: a server that records no project of its own, so a thread created by a page names
 * none. `workspace.root` cannot name a folder for it and has no error channel for that, so it dies with
 * `WorkspaceRootMissing` — which the approval card's directory is not a reason to fail a whole turn for. The card shows
 * the call with no directory (`ApprovalRequest.cwd` is `null`), a person answers it, and the turn finishes; the tool here
 * needs no folder, as the dev app's approval proof's does.
 */

const model = 'scripted/default'

const fixtureNote = defineOperation({
  id: 'fixture.note',
  kind: 'mutation',
  description: 'Appends a note to the fixture journal. Runs only when the user asked.',
  input: Schema.Struct({ text: Schema.String }),
  output: Schema.Struct({ written: Schema.String }),
})

/** The call parks: its guard asks, as `demo.write`'s does in the dev app. */
const asksPlugin = definePlugin({
  id: 'fixture-asks',
  version: '1.0.0',
  operations: [fixtureNote],
  setup: Effect.succeed([
    exposeTools({ name: 'fixture-asks', entries: [{ _tag: 'Tool', operation: fixtureNote.id, title: 'Write a note' }] }),
    contribute(fixtureNote).admit({
      name: 'ask-before-note',
      guard: () => Effect.succeed(Verdict.ask('fixture.note appends to the fixture journal; approve this call to let the turn continue.')),
    }),
    contribute(fixtureNote).impl({ name: 'journal', run: input => Effect.succeed({ written: input.text }) }),
  ]),
})

const live = <A, E>(name: string, test: () => Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)))

describe('a tool that asks for approval in a thread with no folder', () => {
  live("waits on the card with no directory, and finishes after a person's yes", () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          serverProject: null,
          agentLoop: { agents: [{ id: 'default', model, tools: ['fixture.note'] }] },
          plugins: [asksPlugin],
          turns: [{ toolCalls: [{ name: 'fixture_note', params: { text: 'hello' } }] }, { text: ['Saved.'] }],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'write a note' })
          assert.deepStrictEqual({ project: thread.project, folder: thread.folder }, { project: null, folder: undefined }, 'the thread has no folder')
          yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'write a note' }] })

          const parked = yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })
          assert.strictEqual(parked.state, 'waitingApproval', 'the call parks on its card, so a person can answer it')
          const asked = (yield* kernel.invoke(runsGet, { runId: parked.runId })).pendingApproval
          assert.strictEqual(asked?.request?.cwd, null, 'the card shows no directory, never the server’s own folder')
          assert.include(asked?.reason ?? '', 'wants to write a note')

          const approved = yield* kernel.invoke(runsApprove, { runId: parked.runId, approval: asked?.key ?? '' })
          assert.strictEqual(approved.run.state, 'completed', 'the approved call runs and the turn finishes')
          // The prompt of a thread with no folder names no instruction file, and never the server's own.
          const context = yield* kernel.invoke(agentContext, { threadId: thread.id })
          assert.strictEqual(context.breakdown.find(part => part.section === 'instructions')?.tokens ?? 0, 0)
        }),
      )
    }),
  )
})
