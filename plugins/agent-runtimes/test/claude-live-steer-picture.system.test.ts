import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentRun, agentSteer } from '@notrecode/agent-loop'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { runsGet } from '@notrecode/runs'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Path, Schedule, Schema, type Scope } from 'effect'
import { ClaudeSessions } from '../src/claude-session.ts'
import { scratch, session, type Scratch } from './harness.ts'
import { reapedAtEnd } from './warm-sessions.ts'

const timeout = 40_000

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), timeout)

/** A `claude` shim for this scratch home: the recorded session replay, with the images log the fake appends to. */
const shim = (dirs: Scratch, environment: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const script = yield* path.fromFileUrl(new URL('./fixtures/claude-live/fake-claude.mjs', import.meta.url))
    const file = path.join(path.dirname(dirs.home), 'claude')
    const exports = Object.entries(environment)
      .map(([name, value]) => `${name}='${value}' `)
      .join('')
    yield* fs.writeFileString(file, `#!/bin/sh\nexec env ${exports}'${process.execPath}' '${script}' "$@"\n`)
    yield* fs.chmod(file, 0o755)

    return file
  })

const linesOf = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const content = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => ''))

    return content.split('\n').filter(Boolean)
  })

describe('steering a picture into a warm Claude Code turn', () => {
  live('a next-step steer with a picture writes it on its stdin line', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* reapedAtEnd(dirs.home)
      const path = yield* Path.Path
      const images = path.join(path.dirname(dirs.home), 'images.log')
      const capture = yield* path.fromFileUrl(new URL('./fixtures/claude-live/priority-next-during-running-tool.ndjson', import.meta.url))
      const claude = yield* shim(dirs, { FAKE_CLAUDE_CAPTURE: capture, FAKE_CLAUDE_IMAGES: images })
      const outcome = yield* session(
        { ...dirs, mode: 'claude', keepers: true, claudeBinary: claude, runtimeOptions: { claudeSessions: true } },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'priority-next-picture' })
          yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'TOOL-GATED run the gated command' }] })
          const run = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code' })
          // The turn is live on its warm CLI: a steer can be written to it.
          yield* Effect.sync(() => ClaudeSessions.turnOf(run.runId)).pipe(
            Effect.repeat({ schedule: Schedule.spaced('20 millis'), until: turn => turn !== undefined }),
            Effect.timeout('15 seconds'),
          )
          const stored = Schema.decodeUnknownSync(Schema.Struct({ uri: Schema.String, size: Schema.Number }))(
            yield* kernel.invokeEncoded('artifacts.put', { base64: 'AAEC', name: 'shot.png', thread: thread.id }),
          )
          const steer = yield* kernel.invoke(agentSteer, {
            runId: run.runId,
            text: 'STEER-NEXT also mention this',
            mode: 'next-step',
            attachments: [{ _tag: 'AttachmentRef', uri: stored.uri, mediaType: 'image/png', name: 'shot.png', size: stored.size }],
          })
          const settled = yield* kernel
            .invoke(runsGet, { runId: run.runId })
            .pipe(
              Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: detail => detail.state === 'completed' || detail.state === 'failed' }),
              Effect.timeout('20 seconds'),
            )

          return { steer, settled }
        }),
      )
      assert.strictEqual(outcome.steer.delivered, 'next-step')
      assert.strictEqual(outcome.settled.state, 'completed', outcome.settled.reason ?? '')
      assert.include(yield* linesOf(images), `${outcome.steer.messageId ?? ''} AAEC`, 'the steer line carries its picture')
    }),
  )
})
