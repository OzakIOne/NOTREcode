import { assert, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { makeThreadsPlugin } from '@notrecode/threads'
import { threadsArchive, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Path, Queue } from 'effect'
import { TestClock } from 'effect/testing'
import { workspacesCreate } from '../src/contracts.ts'
import { asThread, executable, initRepo, services, workspaceKernel } from './harness.ts'

it.effect('counts jj launches in one auto-archive sweep of two clean workspaces', () =>
  Effect.gen(function* () {
    const { root } = yield* initRepo
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const dir = yield* fs.makeTempDirectoryScoped()
    const command = path.join(dir, 'jj')
    const log = path.join(dir, 'calls')
    const jj = yield* executable('jj')
    yield* fs.writeFileString(
      command,
      `#!/bin/sh
case " $* " in
  *" log "*) verb=log ;;
  *" bookmark "*) verb=bookmark ;;
  *" workspace "*) verb=workspace ;;
  *) verb=other ;;
esac
echo "$verb" >> "${log}"
exec "${jj}" "$@"
`,
    )
    yield* fs.chmod(command, 0o755)
    const archived = yield* Queue.unbounded<string>()
    const kernel = yield* workspaceKernel({
      command,
      plugins: [
        makeThreadsPlugin({ housekeeping: { settleAfter: '1 second', archiveAfter: '2 seconds', sweepEvery: '1 hour', keep: () => Effect.succeed(false) } }),
        definePlugin({
          id: 'fixture-archive-count',
          version: '1.0.0',
          setup: Effect.succeed([
            contribute(threadsArchive).observe({
              name: 'record',
              tap: event => (event._tag === 'Succeeded' ? Effect.asVoid(Queue.offer(archived, event.output.id)) : Effect.void),
            }),
          ]),
        }),
      ],
    })
    const ids = yield* Effect.forEach(['one', 'two'], title =>
      Effect.gen(function* () {
        const thread = yield* kernel.invoke(threadsCreate, { title }).pipe(withInvocation(asThread(title)))
        yield* kernel.invoke(workspacesCreate, { thread: thread.id, project: root })

        return thread.id
      }),
    )
    yield* fs.writeFileString(log, '')
    yield* TestClock.adjust('1 minute')
    const done = [yield* Queue.take(archived), yield* Queue.take(archived)]
    assert.sameMembers(done, ids)
    const calls = (yield* fs.readFileString(log)).split('\n').filter(Boolean)
    assert.deepStrictEqual(calls, ['log', 'log'])
  }).pipe(Effect.provide(services)),
)
