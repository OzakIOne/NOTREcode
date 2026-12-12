import { assert, describe, it } from '@effect/vitest'
import { Effect, Path, Schema } from 'effect'
import { buildCli, type Installation, installation, maoOk, platform } from './support/installation.ts'

/**
 * What each model call actually read, recorded by a plugin in the installation's own plugin directory: `models.invoke`
 * is a stream operation, so its `Started` observer receives the request the provider gets.
 */
const recorderPlugin = (file: string) => `import { contribute, definePlugin } from '@maocode/kernel'
import { modelsInvoke } from '@maocode/models/contracts'
import { Effect, FileSystem } from 'effect'

/** One line per model request, in the order the provider receives them. */
const record = request =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const existing = yield* fs.readFileString('${file}').pipe(Effect.orElseSucceed(() => ''))
    yield* fs.writeFileString('${file}', existing + JSON.stringify(request) + '\\n')
  })

export default definePlugin({
  id: 'model-request-recorder',
  version: '1.0.0',
  setup: Effect.succeed([
    contribute(modelsInvoke).observe({ name: 'record', tap: event => (event._tag === 'Started' ? record(event.input) : Effect.void) }),
  ]),
})
`

/** A recorded request, as far as these proofs read it: the messages the provider was handed. */
const RecordedRequest = Schema.Struct({ messages: Schema.Array(Schema.Unknown) })
const decodeRecorded = Schema.decodeUnknownEffect(Schema.fromJsonString(RecordedRequest))

/** An installation with the `mao` bundle it runs and the file its recorder writes. */
interface Scratch extends Installation {
  readonly cli: string
  readonly requests: string
}

/** The requests the recorder wrote, oldest first, each as the text of the messages the model was handed. */
const requestsOf = (where: Scratch) =>
  Effect.gen(function* () {
    const text = yield* where.readText(where.requests).pipe(Effect.orElseSucceed(() => ''))
    const lines = text.split('\n').filter(line => line.trim().length > 0)
    const decoded = yield* Effect.forEach(lines, line => decodeRecorded(line))
    return decoded.map(request => JSON.stringify(request.messages))
  })

const occurrences = (text: string, needle: string) => text.split(needle).length - 1

/** One scripted turn on `where`: the script is written, then `mao chat new` plays it. */
const scriptedTurn = (where: Scratch, script: string, message: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const file = path.join(where.root, 'turns.json')
    yield* where.writeText(file, script)
    return yield* maoOk(where.cli, where, ['chat', 'new', message, '--yes'], { NOTRECODE_SCRIPTED_MODEL: file })
  })

/** A fresh installation whose `mao` bundle and recorder plugin are ready. */
const scratch = Effect.gen(function* () {
  const path = yield* Path.Path
  const cli = yield* buildCli
  const base = yield* installation()
  const where: Scratch = { ...base, cli, requests: path.join(base.root, 'model-requests.jsonl') }
  yield* where.writePlugin('model-request-recorder.plugin.ts', recorderPlugin(where.requests))
  return where
})

describe('project checks and hooks inside a real scripted turn', () => {
  it.live(
    'afterTurn: verify sends a finished turn back once, and the second model call reads the failing checks',
    () =>
      Effect.gen(function* () {
        const where = yield* scratch
        yield* where.writeConfig({
          approvals: { mode: 'full-access' },
          plugins: {
            builtin: {
              'project-checks': {
                enabled: true,
                config: {
                  afterTurn: 'verify',
                  checks: [
                    {
                      id: 'typecheck',
                      label: 'typecheck',
                      command: '/bin/sh',
                      args: ['-c', 'echo "src/site.ts(4,7): error: not assignable" >&2; exit 2'],
                    },
                  ],
                },
              },
            },
          },
        })
        // Step 1 answers and stops, which runs the checks and keeps the turn going; step 2 answers what the check
        // feedback said. A third call would find no scripted turn left and print that instead, so two is the whole turn.
        const turned = yield* scriptedTurn(
          where,
          JSON.stringify([{ text: ['Done: the landing page greets the visitor.'] }, { text: ['The typecheck still fails; leaving it to you.'] }]),
          'Add a greeting to the landing page',
        )
        assert.include(turned.stdout, 'Done: the landing page greets the visitor.', turned.stderr)
        assert.include(turned.stdout, 'The typecheck still fails; leaving it to you.', 'the turn went on after the checks failed')
        assert.notInclude(turned.stderr, '[tool ', 'no tool ran: only the failing checks kept the turn going')

        const seen = yield* requestsOf(where)
        assert.strictEqual(seen.length, 2, `two model calls, one before and one after the checks: ${seen.length}`)
        assert.strictEqual(occurrences(seen[0] ?? '', 'Project checks failed'), 0, 'the first call knew nothing of the checks')
        assert.strictEqual(occurrences(seen[1] ?? '', 'Project checks failed'), 1, 'the second call reads the failure exactly once')
        assert.include(seen[1] ?? '', 'typecheck (failed, exit 2)', 'the failing check is named with its exit code')

        // The receipts are real and bound the loop: the first stop ran the checks and continued, the second one let it stop.
        const thread = (yield* maoOk(where.cli, where, ['threads', 'list'])).stdout.split('\t')[0] ?? ''
        const receipts = yield* maoOk(where.cli, where, ['checks', 'runs', '--thread', thread])
        assert.strictEqual(occurrences(receipts.stdout, 'after-turn'), 2, `one send-back, so two after-turn receipts:\n${receipts.stdout}`)
        assert.include(receipts.stdout, 'typecheck failed (exit 2)')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // The bundle plus five CLI processes, one of them running a real check through /bin/sh.
    60_000,
  )

  it.live(
    'an approved PreToolUse hook refuses a scripted shell.run, and the next model call reads the reason',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const where = yield* scratch
        const guard = path.join(where.project, 'guard.sh')
        yield* where.writeText(guard, ['echo "shell commands need the team sign-off" >&2', 'exit 2', ''].join('\n'))
        yield* where.writeConfig({
          approvals: { mode: 'full-access' },
          plugins: {
            builtin: {
              // Claude Code's shape, kept in the configuration: a handler runs once a person approves it.
              'external-hooks': {
                enabled: true,
                config: { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: `/bin/sh ${guard}` }] }] } },
              },
            },
          },
        })
        const pending = yield* maoOk(where.cli, where, ['hooks', 'list'])
        const hook = /^(h-[0-9a-f]+)\s+pending/m.exec(pending.stdout)?.[1] ?? ''
        assert.notStrictEqual(hook, '', `no pending hook in:\n${pending.stdout}`)
        yield* maoOk(where.cli, where, ['hooks', 'approve', hook, '--yes'])
        const approved = yield* maoOk(where.cli, where, ['hooks', 'list'])
        assert.match(approved.stdout, new RegExp(`^${hook}\\s+active`, 'm'), `the approved hook runs:\n${approved.stdout}`)

        const turned = yield* scriptedTurn(
          where,
          JSON.stringify([{ toolCalls: [{ name: 'shell_run', params: { command: 'echo hi' } }] }, { text: ['The hook refused it, so I did not run it.'] }]),
          'Print hi with the shell',
        )
        assert.include(turned.stdout, 'The hook refused it, so I did not run it.', 'the turn went on after the refusal')
        assert.include(turned.stderr, '[tool shell.run]', 'the model called the shell')

        const seen = yield* requestsOf(where)
        assert.strictEqual(seen.length, 2, `two model calls, one before and one after the refused tool: ${seen.length}`)
        assert.strictEqual(occurrences(seen[0] ?? '', 'shell commands need the team sign-off'), 0, 'the first call had no refusal yet')
        assert.strictEqual(occurrences(seen[1] ?? '', 'shell commands need the team sign-off'), 1, 'the second call reads the reason')
        assert.include(seen[1] ?? '', 'shell.run', 'the refused operation is named to the model')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // The bundle plus four CLI processes, three of them spawning a real /bin/sh hook.
    60_000,
  )
})
