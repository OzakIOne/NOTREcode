import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { run, spawnLongRunning, succeeded } from './support/processes.ts'
import { buildCli, installation, maoOk, platform } from './support/installation.ts'

const RunDetail = Schema.Struct({
  runId: Schema.String,
  state: Schema.String,
  activities: Schema.Array(Schema.Struct({ name: Schema.String })),
})

describe('criterion 5: kill and restart the harness without losing committed progress', () => {
  it.live(
    'SIGKILL `mao chat` mid-turn; the next `mao` on the same home resumes the turn: committed steps are not re-run, the side effect happens once',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const cli = yield* buildCli
        const where = yield* installation()
        // full-auto: the shell runs without parking, so the kill lands inside the tool activity itself. A 100 ms run
        // lease: the killed process's lease lapses while `runs list` boots, so the next boot's recovery may take the run.
        yield* where.writeConfig({
          approvals: { mode: 'full-auto' },
          plugins: { builtin: { runs: { config: { leaseMillis: 100, heartbeatMillis: 20 } } } },
        })
        const script = path.join(where.root, 'turns.json')
        const sideLog = path.join(where.project, 'side.log')
        const release = path.join(where.project, 'release')
        // The step-2 shell writes a line here after its side effect; reading it blocks until then (a signal, not a poll).
        const ready = path.join(where.project, 'ready.fifo')
        yield* succeeded(yield* run('mkfifo', [ready], { cwd: where.project }), 'mkfifo')

        // Step 1 commits a side effect. Step 2 appends idempotently (it reconciles on its own key, as the runs contract
        // asks of side effects), signals the test through the FIFO (first execution only), then blocks until `release`
        // exists: the process dies there, inside the tool activity, after the step's model call committed.
        yield* where.writeText(
          script,
          JSON.stringify([
            { toolCalls: [{ name: 'shell_run', params: { command: 'echo one >> side.log' } }] },
            {
              toolCalls: [
                {
                  name: 'shell_run',
                  params: {
                    command:
                      'grep -qx two side.log 2>/dev/null || echo two >> side.log; [ -p ready.fifo ] && echo ready > ready.fifo; until [ -f release ]; do sleep 0.05; done',
                  },
                },
              ],
            },
            { text: ['finished after the crash'] },
          ]),
        )
        const first = yield* spawnLongRunning('node', [cli, 'chat', 'new', 'append one and two to side.log'], {
          cwd: where.project,
          env: { ...where.env, NOTRECODE_SCRIPTED_MODEL: script },
        })
        assert.strictEqual((yield* fs.readFileString(ready)).trim(), 'ready')
        yield* fs.remove(ready)
        yield* first.kill('SIGKILL')
        // Ends the orphaned shell of the killed process (it holds the dead process's pipes open), and lets a re-executed
        // step 2 finish instead of blocking.
        yield* fs.writeFileString(release, '')
        assert.strictEqual(yield* first.exitCode, -1, 'killed by a signal, no clean shutdown')

        const stranded = (yield* maoOk(cli, where, ['runs', 'list'])).stdout
        // The table's row: run, state, kind, thread, updated.
        const row = /^(\S+) +running +agent\.turn +(\S+) /mu.exec(stranded)
        assert.isNotNull(row, `the killed turn was left running:\n${stranded}`)
        const runId = row?.[1] ?? ''
        const threadId = row?.[2] ?? ''

        // A fresh process on the same home: boot recovery resumes the stranded turn before this command's own turn.
        yield* where.writeText(script, JSON.stringify([{ text: ['finished after the crash'] }, { text: ['and the next turn'] }]))
        const second = yield* maoOk(cli, where, ['chat', threadId, 'anything left?'], { NOTRECODE_SCRIPTED_MODEL: script })
        assert.include(second.stdout, 'and the next turn')

        const detail = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(RunDetail))(
          (yield* maoOk(cli, where, ['runs', 'show', runId, '--json'])).stdout.trim(),
        )
        assert.strictEqual(detail.state, 'completed')
        const names = detail.activities.map(activity => activity.name)
        assert.strictEqual(names.filter(name => name === 'step:1:tool:0:shell.run').length, 1, 'the committed step was journaled once')
        assert.include(names, 'step:3:model')
        assert.deepStrictEqual(
          (yield* fs.readFileString(sideLog)).trim().split('\n'),
          ['one', 'two'],
          'the committed step 1 did not run again; the interrupted step 2 reconciled instead of duplicating',
        )
        const shown = (yield* maoOk(cli, where, ['threads', 'show', threadId])).stdout
        assert.include(shown, 'finished after the crash')
        assert.strictEqual(shown.split('finished after the crash').length - 1, 1, 'the resumed step posted its message once')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // Bundling plus five CLI processes, one of them killed mid-turn.
    60_000,
  )
})
