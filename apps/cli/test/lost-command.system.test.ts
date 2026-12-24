import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop/contracts'
import { scratch } from '@notrecode/cli-testing/scratch'
import { Host } from '@notrecode/host'
import { startOwnedServe } from '@notrecode/serve-testing/owned-serve'
import { messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { connect } from '@notrecode/transport/client'
import { Effect, FileSystem, Path } from 'effect'
import { cli, eventually, platform } from './shared-server.ts'

/**
 * A server that dies takes its background commands' records along (`nesm15m2`). The claim is cross-process: a real
 * `notre serve` is SIGKILLed, so none of its finalizers run, and the next one on the same home tells the thread.
 */
describe('a background command and a server that is killed', () => {
  it.live(
    'the next server tells the thread once, names the command and does not start it again',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const host = yield* Host
        const dirs = yield* scratch
        yield* fs.writeFileString(path.join(dirs.home, 'config.json'), JSON.stringify({ approvals: { mode: 'full-access' } }))
        const starts = path.join(dirs.root, 'starts')
        const script = path.join(dirs.root, 'turns.json')
        // The shell leads its own process group, so the pid it writes is the group the test stops at the end.
        const command = `echo $$ >> ${starts}; exec sleep 300`
        yield* fs.writeFileString(
          script,
          JSON.stringify([
            { match: 'watch the build', toolCalls: [{ name: 'shell_run', params: { command, background: true } }] },
            { match: 'watch the build', text: ['The watcher runs.'] },
            { match: 'watch the build', text: ['I heard it was lost.'] },
          ]),
        )
        const pids = fs.readFileString(starts).pipe(
          Effect.map(text => text.trim().split('\n').map(Number)),
          Effect.orElseSucceed((): ReadonlyArray<number> => []),
        )
        yield* Effect.addFinalizer(() =>
          Effect.flatMap(pids, each => Effect.forEach(each, pid => host.signalGroup({ pid, signal: 'SIGKILL' }).pipe(Effect.ignore), { discard: true })),
        )
        const serve = startOwnedServe({
          bundle: cli,
          home: dirs.home,
          cwd: dirs.project,
          env: { NOTRECODE_SCRIPTED_MODEL: script, NOTRECODE_SHARED_SERVER: 'off' },
        })
        const attach = (url: string) =>
          Effect.gen(function* () {
            const token = (yield* fs.readFileString(path.join(dirs.home, 'secrets', 'SERVER_OWNER'))).trim()
            return yield* connect(url.replace(/^http/u, 'ws'), { token, openTimeout: '30 seconds' })
          })

        const first = yield* serve
        const before = yield* attach(first.url)
        const thread = yield* before.invoke(threadsCreate, { title: 'watcher' })
        yield* before.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'watch the build' }] })
        yield* before.invoke(agentRun, { threadId: thread.id, wait: true })
        const [job] = yield* eventually(
          Effect.map(pids, each => (each.length > 0 ? each : undefined)),
          'the background command never started',
        )
        yield* host.signal({ pid: first.pid, signal: 'SIGKILL' })
        yield* eventually(
          Effect.map(host.isAlive(first.pid), alive => (alive ? undefined : true)),
          'the killed server is still there',
        )

        const second = yield* serve
        const after = yield* attach(second.url)
        const texts = Effect.map(after.invoke(messagesList, { thread: thread.id, limit: 50 }), page =>
          page.messages.map(message => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])).join('')),
        )
        // The answer comes after the notice, so a second notice from the same start would be there by then.
        const told = yield* eventually(
          Effect.map(texts, each => (each.some(text => text.includes('I heard it was lost.')) ? each : undefined)),
          'the thread was never told, or its agent did not wake',
          '60 seconds',
        )
        const notices = told.filter(text => text.includes('The server stopped while a background command'))
        assert.strictEqual(notices.length, 1, told.join('\n---\n'))
        assert.include(notices[0], ': echo\n')
        assert.notInclude(notices[0], starts, 'the message holds no argument')
        assert.include(notices[0], `process group ${job}`, 'it names the process that outlived the server')
        assert.include(notices[0], 'was not started again')
        assert.strictEqual((yield* pids).length, 1, 'the command ran once')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // Two servers boot from sources, one after the other, and two scripted turns run.
    180_000,
  )
})
