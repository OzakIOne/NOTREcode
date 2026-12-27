import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Host } from '@notrecode/host'
import { Effect } from 'effect'
import { fsRead, fsWrite, shellRun } from '../src/contracts.ts'
import { agentIn, alice, workspace } from './harness.ts'
import { heldThreads } from './held-threads.ts'

describe('the approval guard in a thread that only reads', () => {
  it.live('denies every guarded change in full access, whoever carries the call, and never asks', () =>
    Effect.gen(function* () {
      const { kernel, fs, path, root } = yield* workspace({ approvals: { defaultMode: 'full-access' }, files: { 'a.txt': 'a\n' }, plugins: [heldThreads] })
      for (const thread of ['held', 'broken']) {
        const agent = agentIn(thread, root)
        const written = yield* Effect.flip(kernel.invoke(fsWrite, { path: 'b.txt', content: 'b' }).pipe(withInvocation(agent)))
        assert.strictEqual(written._tag, 'OperationDenied')
        assert.isFalse(yield* fs.exists(path.join(root, 'b.txt')))
        assert.strictEqual((yield* kernel.invoke(fsRead, { path: 'a.txt' }).pipe(withInvocation(agent))).content, '1: a')
      }
      // Nobody can say whether the damaged thread is held, so not even a sandboxed command starts there.
      const shell = yield* Effect.flip(kernel.invoke(shellRun, { command: 'echo b' }).pipe(withInvocation(agentIn('broken', root))))
      assert.strictEqual(shell._tag, 'OperationDenied')
      // A person at the keyboard writes in the thread as before, and a thread that is not held is untouched.
      assert.isTrue(
        (yield* kernel.invoke(fsWrite, { path: 'c.txt', content: 'c' }).pipe(withInvocation({ ...alice, scope: { thread: 'held', project: root } }))).created,
      )
      assert.isTrue((yield* kernel.invoke(fsWrite, { path: 'd.txt', content: 'd' }).pipe(withInvocation(agentIn('free', root)))).created)
    }).pipe(Effect.scoped),
  )
})

describe('a command in a thread that only reads', () => {
  for (const machine of [
    { platform: 'linux', arch: 'arm64' },
    { platform: 'win32', arch: 'x64' },
  ] as const)
    it.live(`never starts on ${machine.platform} ${machine.arch}, which has no sandbox to hold it, though the sandbox setting is off`, () =>
      Effect.gen(function* () {
        const host = yield* Host
        const { kernel, fs, path, root } = yield* workspace({ approvals: { defaultMode: 'full-access' }, plugins: [heldThreads] }).pipe(
          Effect.provideService(Host, { ...host, ...machine }),
        )
        const error = yield* Effect.flip(kernel.invoke(shellRun, { command: 'printf ran > ran.txt' }).pipe(withInvocation(agentIn('held', root))))
        if (error._tag !== 'ShellFailure') return assert.fail(`expected ShellFailure, got ${error._tag}`)
        assert.include(error.message, 'this thread only reads')
        assert.include(error.hint, 'Read with the file tools')
        const relayed = yield* Effect.flip(
          kernel.invoke(shellRun, { command: 'printf ran > ran.txt' }).pipe(
            withInvocation({
              participant: { id: 'bob', kind: 'human', onBehalfOf: { id: 'alice', kind: 'human' } },
              scope: { thread: 'held', project: root },
              correlationId: 'relayed',
            }),
          ),
        )
        assert.strictEqual(relayed._tag, 'ShellFailure', 'someone acting for a person is held as well')
        assert.isFalse(yield* fs.exists(path.join(root, 'ran.txt')))
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    )
})
