import { assert, it } from '@effect/vitest'
import { scratch, withScript } from '@notrecode/cli-testing/scratch'
import { runsList } from '@notrecode/runs/contracts'
import { threadsList } from '@notrecode/threads/contracts'
import { connect } from '@notrecode/transport/client'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import { spawnPty } from './pty.ts'
import { daemonKnobs, eventually, platform, readServer, spawnDaemon, ws } from './shared-server.ts'

const Goal = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  phase: Schema.String,
  rounds: Schema.Number,
  revision: Schema.Number,
  evidence: Schema.NullOr(Schema.String),
})
const Read = Schema.Struct({ goal: Goal, events: Schema.Array(Schema.Struct({ kind: Schema.String })) })

it.live(
  'goal commands in a PTY follow the open thread and require the person’s completion evidence',
  () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const project = yield* fs.realPath(dirs.project)
      const script = yield* withScript(dirs, [{ text: ['First reply.'] }, { text: ['Second reply.'] }, { text: ['Review passed.'] }])
      const env = { HOME: dirs.home, NOTRECODE_HOME: dirs.home, ...script }
      const daemon = yield* spawnDaemon({ home: dirs.home, env: { ...env, ...daemonKnobs }, stdin: 'ignore' })
      yield* Effect.addFinalizer(() => daemon.kill({ killSignal: 'SIGKILL' }).pipe(Effect.ignore, Effect.timeoutOption('10 seconds')))
      const slot = yield* eventually(readServer(dirs.home), 'the goal test daemon did not start', '60 seconds')
      const token = (yield* fs.readFileString(path.join(slot.directory, 'token'))).trim()
      const client = yield* connect(ws(slot.file, project), { token })
      const terminal = yield* Effect.acquireRelease(
        spawnPty({ args: ['tui', '--color', 'none'], cwd: project, env, pidFile: path.join(dirs.root, 'goals.pid') }),
        session => session.handle.kill({ killSignal: 'SIGKILL' }).pipe(Effect.ignore, Effect.timeoutOption('10 seconds')),
      )
      yield* terminal.waitFor('● idle', 'the scratch composer connected')

      // Only accept output drawn after this key. An earlier operation's footer stays in the PTY transcript.
      const press = (keys: string, marker: string) =>
        Effect.gen(function* () {
          const offset = (yield* terminal.text()).length
          yield* terminal.type(keys)
          yield* eventually(
            terminal.text().pipe(Effect.map(text => (text.slice(offset).includes(marker) ? true : undefined))),
            `the goal composer did not draw ${marker}`,
            '60 seconds',
          )
        })
      const read = (id: string) => client.invokeById('goals.get', { id }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Read)))
      const create = (objective: string, previous?: string) =>
        Effect.gen(function* () {
          yield* terminal.type(objective + '\r')
          const threadId = yield* eventually(
            client.invoke(threadsList, { project }).pipe(Effect.map(page => page.threads.find(thread => thread.id !== previous)?.id)),
            'the composer did not create its own thread',
            '60 seconds',
          )
          yield* eventually(
            client.invoke(runsList, { threadId }).pipe(Effect.map(runs => runs.find(run => run.state === 'completed'))),
            'the scripted opening turn did not finish',
            '60 seconds',
          )
          const goal = yield* Schema.decodeUnknownEffect(Goal)(yield* client.invokeById('goals.create', { threadId, objective, maxRounds: 1, start: false }))
          assert.deepStrictEqual([goal.threadId, goal.phase, goal.rounds], [threadId, 'active', 0])

          return goal
        })

      const first = yield* create('Review the first document.')
      yield* press('/new\r', 'new thread')
      yield* press('/goal-pause\r', 'unknown command /goal-pause')
      assert.deepStrictEqual((yield* read(first.id)).goal, first)
      // Unknown commands stay in the draft. Clear it before starting the second thread.
      yield* terminal.type('\u0015')
      const second = yield* create('Review the second document.', first.threadId)
      assert.notStrictEqual(second.threadId, first.threadId)
      yield* press('/goal-pause\r', '[esc] close')
      const paused = (yield* read(second.id)).goal
      assert.deepStrictEqual([paused.phase, paused.rounds], ['paused', 0])
      // The painter only rewrites changed cells. Escape returns the visible caret to the composer.
      const close = press('\u001b', '\u001b[?25h')
      yield* close
      yield* press('/goal-resume\r', '[esc] close')
      // One allowed round makes the resumed goal settle deterministically, even on a fast server.
      const resumed = yield* eventually(
        read(second.id).pipe(Effect.map(value => (value.goal.phase === 'blocked' && value.goal.rounds === 1 ? value : undefined))),
        'the resumed goal did not run its one scripted round',
        '60 seconds',
      )
      assert.include(
        resumed.events.map(event => event.kind),
        'resumed',
      )
      yield* close
      yield* press('/goal-complete\r', 'enter runs · esc closes')
      assert.deepStrictEqual((yield* read(second.id)).goal, resumed.goal)
      yield* close
      const evidence = 'review-report-verified'
      yield* press(`/goal-complete --evidence ${evidence}\r`, '[esc] close')
      const done = (yield* read(second.id)).goal
      assert.deepStrictEqual([done.threadId, done.phase, done.rounds, done.evidence], [second.threadId, 'complete', 1, evidence])
      assert.deepStrictEqual((yield* read(first.id)).goal, first)
      yield* press('\u0011', '\u001b[?1049l')
      assert.isTrue(Option.isSome(yield* terminal.exitWithin('10 seconds')))
    }).pipe(Effect.scoped, Effect.provide(platform)),
  // One scratch daemon, a terminal, two opening turns and a goal round.
  180_000,
)
