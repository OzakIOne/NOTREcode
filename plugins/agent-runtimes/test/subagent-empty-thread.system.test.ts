import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { runsGet } from '@notrecode/runs'
import { messagesSend, threadsCreate, threadsList } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Path, type Scope } from 'effect'
import { messagesOf, scratch, session, type Scratch } from './harness.ts'
import { reapedAtEnd } from './warm-sessions.ts'

const timeout = 40_000

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), timeout)

const shim = (dirs: Scratch, capture: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const script = yield* path.fromFileUrl(new URL('./fixtures/claude-live/fake-claude.mjs', import.meta.url))
    const file = path.join(path.dirname(dirs.home), 'claude')
    yield* fs.writeFileString(file, `#!/bin/sh\nexec env FAKE_CLAUDE_CAPTURE='${capture}' '${process.execPath}' '${script}' "$@"\n`)
    yield* fs.chmod(file, 0o755)

    return file
  })

describe("a CLI's background command", () => {
  live("runs on the thread's own subagent row without opening an empty subagent thread", () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* reapedAtEnd(dirs.home)
      const path = yield* Path.Path
      const capture = yield* path.fromFileUrl(new URL('./fixtures/claude-live/subagent-own-command-late.ndjson', import.meta.url))
      const claude = yield* shim(dirs, capture)
      yield* session(
        { ...dirs, mode: 'claude', keepers: true, claudeBinary: claude, runtimeOptions: { claudeSessions: true } },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'background command' })
          yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'BG-AGENT start the background task' }] })
          const run = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true })
          const done = yield* kernel.invoke(runsGet, { runId: run.runId })
          assert.strictEqual(done.state, 'completed', done.reason ?? '')
          const page = yield* kernel.invoke(threadsList, { localOnly: true })
          assert.deepStrictEqual(page.empty, [], 'no thread opened without a message')
          assert.lengthOf(
            page.threads.filter(each => each.title === 'jj workspace add --name legacy-config'),
            0,
            "the subagent's own background command is not a thread",
          )
          const links = (yield* messagesOf(thread.id))
            .flatMap(message => message.parts)
            .flatMap(part => (part._tag === 'Extension' && part.kind === 'agent.subagent-thread' ? [part.data] : []))
          assert.lengthOf(links, 1, 'only the Agent call got a subagent thread')
        }),
      )
    }),
  )
})
