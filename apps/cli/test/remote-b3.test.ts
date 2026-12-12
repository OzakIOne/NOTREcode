import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { type CliResult, scratch, type Scratch } from './harness.ts'
import { mao, parityRecorder, remoteParity } from './parity.ts'

/**
 * Batch B3 of the remote-command plan (VISION §10.5): the budgets, review, envelope, skill and trigger commands. Two
 * recordings per case: the transcript the hand-written commands printed before the migration (`remote-b3.test.ts` with
 * `NOTRECODE_RENDER_BASELINE=1`, kept under `artifacts/render-parity/`), and the same command run locally and with
 * `--remote-url` against one `mao serve`, which must print the same thing.
 */

/** A gated turn: write a file and stop, so the review plugin holds it for a decision. */
const gatedTurn = JSON.stringify([
  { toolCalls: [{ name: 'fs_write', params: { path: 'greeting.txt', content: 'hello\nworld\n' } }] },
  { text: ['Added greeting.txt.'] },
])

/** One counted model call: the budgets cases need spend to report. */
const countedTurn = JSON.stringify([{ text: ['Counted.'], usage: { inputTokens: 40, outputTokens: 10 } }])

const skill = `---
name: parity-skill
description: A skill the remote parity test reads.
---

Say hello.
`

interface Seeded {
  readonly dirs: Scratch
  readonly env: Readonly<Record<string, string>>
  readonly thread: string
  readonly reviewThread: string
  readonly trigger: string
}

/**
 * The state every case reads: a project skill, a review waiting for a decision, one budget with spend and one to remove,
 * an approval envelope and a trigger to delete. Each `mao` call is its own process, so the scripted model is passed per
 * call (the gate needs the writing script, the budget spend needs the counted one).
 */
const seed = (dirs: Scratch): Effect.Effect<Seeded, unknown, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const gated = path.join(dirs.root, 'gated.json')
    const counted = path.join(dirs.root, 'counted.json')
    yield* fs.writeFileString(gated, gatedTurn)
    yield* fs.writeFileString(counted, countedTurn)
    yield* fs.makeDirectory(path.join(dirs.project, '.agents', 'skills', 'parity-skill'), { recursive: true })
    yield* fs.writeFileString(path.join(dirs.project, '.agents', 'skills', 'parity-skill', 'SKILL.md'), skill)
    yield* fs.writeFileString(path.join(dirs.project, '.agents', 'skills', 'parity-skill', 'notes.md'), 'Extra notes.\n')
    yield* fs.writeFileString(
      path.join(dirs.home, 'config.json'),
      JSON.stringify({ approvals: { mode: 'auto-edit' }, plugins: { builtin: { reviews: { config: { mode: 'human' } } } } }),
    )

    // The gate first: a budget defined before it would hold the turn instead of the review plugin.
    const parked = yield* mao(dirs, ['-p', 'add a greeting file', '--output-format', 'json'], { NOTRECODE_SCRIPTED_MODEL: gated })
    assert.include(parked.stdout, 'error_waiting_review', parked.output)
    const created = yield* mao(dirs, ['threads', 'new', 'budgets and envelopes'])
    assert.isTrue(created.success, created.output)
    const thread = created.stdout.split('\n')[0] ?? ''

    // Two budgets: one keeps its spend (override grants against it), one is deleted.
    const set = (id: string, limit: string) =>
      mao(dirs, ['budgets', 'set', id, '--scope', 'installation', '--metric', 'calls', '--window', 'total', '--limit', limit])
    assert.isTrue((yield* set('counted', '5')).success)
    assert.isTrue((yield* set('temp', '7')).success)
    const countedRun = yield* mao(dirs, ['chat', 'new', 'count the files'], { NOTRECODE_SCRIPTED_MODEL: counted })
    assert.isTrue(countedRun.success, countedRun.output)

    // `--json` reads the same array the block list renders: the seed takes the last review's thread without parsing an
    // aligned block, whose padding moves with the terminal.
    const pending = yield* mao(dirs, ['review', 'list', '--json'])
    assert.isTrue(pending.success, pending.output)
    // `review list --json` prints `reviews.list`'s own `ReviewSummary[]`: decoded, not asserted into a shape.
    const reviewThread =
      Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Schema.Struct({ threadId: Schema.String }))))(pending.stdout).at(-1)?.threadId ?? ''
    assert.notStrictEqual(reviewThread, '', 'the thread the `--thread` cases read')
    const envelope = yield* mao(dirs, ['envelopes', 'create', '--thread', thread, '--op', 'fs.write', '--path', 'src/**', '--max-calls', '3'])
    assert.isTrue(envelope.success, envelope.output)
    const woken = yield* mao(dirs, ['wake', thread, 'on', 'timer', '30m', '--message', 'Check the deploy.'])
    assert.isTrue(woken.success, woken.output)
    const trigger = /(trg_\w+)/u.exec(woken.stdout)?.[1] ?? ''
    assert.notStrictEqual(trigger, '', 'the trigger the remove cases delete')
    return { dirs, env: {}, thread, reviewThread, trigger }
  })

describe('the budgets, review, envelope, skill and trigger commands print their recorded baseline', () => {
  it.live(
    'every migrated command prints what the hand-written one printed',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const seeded = yield* seed(dirs)
        const parity = yield* parityRecorder(dirs, seeded.env)
        const check = parity.check

        yield* check('budgets-override', ['budgets', 'override', 'counted'])
        yield* check('budgets-list', ['budgets', 'list'])
        yield* check('budgets-show', ['budgets', 'show', 'counted'])
        yield* check('budgets-show-missing', ['budgets', 'show', 'nope'])
        yield* check('budgets-status', ['budgets', 'status'])
        yield* check('budgets-status-id', ['budgets', 'status', '--id', 'counted'])
        yield* check('budgets-status-thread', ['budgets', 'status', '--thread', seeded.thread])
        yield* check('budgets', ['budgets'])
        yield* check('budgets-remove-unconfirmed', ['budgets', 'remove', 'temp'])
        yield* check('budgets-remove', ['budgets', 'remove', 'temp', '--confirm'])

        yield* check('review-list', ['review', 'list'])
        yield* check('review-list-all', ['review', 'list', '--all'])
        yield* check('review-list-thread', ['review', 'list', '--thread', seeded.reviewThread])

        yield* check('envelopes-list', ['envelopes', 'list'])
        yield* check('envelopes-list-all', ['envelopes', 'list', '--all'])
        yield* check('envelopes-create', ['envelopes', 'create', '--thread', seeded.thread, '--op', 'fs.write', '--path', 'src/**', '--max-calls', '3'])

        yield* check('skills-show', ['skills', 'show', 'parity-skill'])
        yield* check('skills-show-files', ['skills', 'show', 'parity-skill', '--files'])

        yield* check('triggers-remove-missing', ['triggers', 'remove', 'trg_missing', '--yes'])
        yield* check('triggers-remove', ['triggers', 'remove', seeded.trigger, '--yes'])
        assert.deepStrictEqual(parity.mismatches, [])
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // About twenty in-process boots of the CLI profile, a gated turn and a counted one: over 2 s at load 30.
    120_000,
  )
})

/** The token `remoteParity` writes into `server.tokens`: its secret variable has to be set for a `--remote-url` call. */
const tokenEnv = { NOTRECODE_SECRET_ME: 'me-token' }

/**
 * `remoteParity.check` runs a command locally and then with `--remote-url`, so a command that consumes the thing it names
 * needs its state rebuilt between the two runs: `localArgs` and `remoteArgs` name what each side deletes, and the id
 * (`trg_…`) is a placeholder in both transcripts.
 */
const consumed = (options: {
  readonly parity: Effect.Success<ReturnType<typeof remoteParity>>
  readonly dirs: Scratch
  readonly name: string
  readonly localArgs: ReadonlyArray<string>
  readonly remoteArgs: ReadonlyArray<string>
  readonly again: Effect.Effect<void, unknown>
}) =>
  Effect.gen(function* () {
    const transcript = (args: ReadonlyArray<string>, result: CliResult) =>
      [`$ mao ${args.join(' ')}`, result.output, result.failure === undefined ? '' : `[exit ${result.exitCode}] ${result.failure.message}\n`]
        .join('\n')
        .replaceAll(options.parity.url, '<url>')
        .replaceAll(options.dirs.root, '<root>')
        .replaceAll(options.dirs.home, '<home>')
        .replaceAll(options.dirs.project, '<project>')
        .replace(/trg_[0-9A-Za-z_-]+/gu, '<trg>')
    const local = yield* mao(options.dirs, options.localArgs, tokenEnv)
    yield* options.again
    const remote = yield* mao(options.dirs, [...options.remoteArgs, '--remote-url', options.parity.url], tokenEnv)
    const [here, there] = [transcript(options.localArgs, local), transcript(options.remoteArgs, remote)]
    if (here !== there) options.parity.mismatches.push(`${options.name}\n--- local\n${here}\n--- remote\n${there}`)
  })

describe('the same commands reach a running `mao serve` and print the same thing', () => {
  it.live(
    'local and --remote-url output match for budgets, reviews, envelopes, skills and triggers',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const seeded = yield* seed(dirs)
        const parity = yield* remoteParity(dirs, { expose: ['@default', '@admin'] })
        const check = parity.check

        yield* check('budgets', ['budgets'])
        yield* check('budgets-status', ['budgets', 'status'])
        yield* check('budgets-status-id', ['budgets', 'status', '--id', 'counted'])
        yield* check('budgets-status-thread', ['budgets', 'status', '--thread', seeded.thread])
        yield* check('budgets-status-both', ['budgets', 'status', '--id', 'counted', '--thread', seeded.thread])
        yield* check('budgets-list', ['budgets', 'list'])
        yield* check('budgets-show', ['budgets', 'show', 'counted'])
        // Not compared here: a wire failure names the operation (`budgets.get failed: BudgetNotFound`), while the
        // in-process one does not. The baseline above pins the local message.
        yield* check('budgets-override', ['budgets', 'override', 'counted'])

        yield* check('review-list', ['review', 'list'])
        yield* check('review-list-all', ['review', 'list', '--all'])
        yield* check('review-list-thread', ['review', 'list', '--thread', seeded.reviewThread])

        // The list before the creates: both sides then see the envelope the seed made, not one extra each.
        yield* check('envelopes-list', ['envelopes', 'list'])
        yield* check('envelopes-list-all', ['envelopes', 'list', '--all'])
        yield* check('envelopes-create', ['envelopes', 'create', '--thread', seeded.thread, '--op', 'fs.write', '--path', 'src/**', '--max-calls', '3'])

        yield* check('skills-show', ['skills', 'show', 'parity-skill'])
        yield* check('skills-show-files', ['skills', 'show', 'parity-skill', '--files'])

        yield* check('triggers-remove-missing', ['triggers', 'remove', 'trg_missing', '--yes'])

        // Destructive: the local run deletes the budget/trigger, so the seed puts one back before the remote run.
        yield* consumed({
          parity,
          dirs,
          name: 'budgets-remove',
          localArgs: ['budgets', 'remove', 'temp', '--confirm'],
          remoteArgs: ['budgets', 'remove', 'temp', '--confirm'],
          again: Effect.asVoid(mao(dirs, ['budgets', 'set', 'temp', '--scope', 'installation', '--metric', 'calls', '--window', 'total', '--limit', '7'])),
        })
        const replacement = yield* Effect.gen(function* () {
          const woken = yield* mao(dirs, ['wake', seeded.thread, 'on', 'timer', '30m', '--message', 'Check the deploy.'])
          return /(trg_\w+)/u.exec(woken.stdout)?.[1] ?? ''
        })
        yield* consumed({
          parity,
          dirs,
          name: 'triggers-remove',
          localArgs: ['triggers', 'remove', seeded.trigger, '--yes'],
          remoteArgs: ['triggers', 'remove', replacement, '--yes'],
          again: Effect.void,
        })
        assert.deepStrictEqual(parity.mismatches, [])
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // `mao serve` boots the whole CLI profile in this process, then about twenty commands run twice: over 2 s at load 30.
    120_000,
  )
})
