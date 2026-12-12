import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { type CliResult, scratch, type Scratch } from './harness.ts'
import { mao, parityRecorder, remoteParity } from './parity.ts'

/**
 * Batch B8a of the remote-command plan (VISION §10.5): the trust, review comment, inbox, mcp add, memory note, sessions
 * enable and wake commands. Each one keeps its hand-written rendering (a terminal prompt, a `file:line` positional, a
 * `-- <argv…>` grammar, a default scope) and gains `--remote` / `--remote-url` through `withCaller`. Two recordings: the
 * transcript the commands printed before the migration (`NOTRECODE_RENDER_BASELINE=1`, under `artifacts/render-parity/`),
 * and the same command run locally and with `--remote-url` against one `mao serve`.
 */

/** A gated turn: write a file and stop, so the review plugin holds it for a decision (`review comment` needs one). */
const gatedTurn = JSON.stringify([
  { toolCalls: [{ name: 'fs_write', params: { path: 'greeting.txt', content: 'hello\nworld\n' } }] },
  { text: ['Added greeting.txt.'] },
])

const InboxItems = Schema.fromJsonString(
  Schema.Struct({ items: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String, status: Schema.String })) }),
)

/** One deterministic unread inbox row for the calling participant (`me`: the home's and the server token's). */
const notify = (dirs: Scratch) =>
  mao(dirs, [
    'ops',
    'run',
    'notifications.send',
    JSON.stringify({ participant: { id: 'me', kind: 'human', installation: null }, title: 'Build done', body: 'All green' }),
  ])

const PendingReviews = Schema.fromJsonString(Schema.Array(Schema.Struct({ id: Schema.String, status: Schema.String })))

interface Seeded {
  readonly dirs: Scratch
  readonly thread: string
  readonly review: string
  /** The one unread inbox row `notifications.send` recorded in the seeding. */
  readonly inboxId: string
}

/**
 * The state every case reads: an untrusted project with its own `.maocode/` config, one review waiting for a decision,
 * a thread to wake, and one unread inbox row. Every `mao` call is its own process, so the scripted model is passed per call.
 */
const seed = (dirs: Scratch): Effect.Effect<Seeded, unknown, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(path.join(dirs.project, '.maocode'), { recursive: true })
    yield* fs.writeFileString(path.join(dirs.project, '.maocode', 'config.json'), '{}')
    // The inbox is per participant, and a `--remote-url` call runs as the server token's participant (`me`, see
    // `parity.ts`): this home is the same person, so both sides read the same rows.
    yield* fs.writeFileString(
      path.join(dirs.home, 'config.json'),
      JSON.stringify({
        participant: { id: 'me', kind: 'human' },
        federation: { enabled: true, publicUrl: 'http://127.0.0.1:7340' },
        approvals: { mode: 'auto-edit' },
        plugins: { builtin: { reviews: { config: { mode: 'human' } } } },
      }),
    )
    const gated = path.join(dirs.root, 'gated.json')
    yield* fs.writeFileString(gated, gatedTurn)
    const parked = yield* mao(dirs, ['-p', 'add a greeting file', '--output-format', 'json'], { NOTRECODE_SCRIPTED_MODEL: gated })
    assert.include(parked.stdout, 'error_waiting_review', parked.output)
    // `--json` reads the same array the block list renders, without parsing an aligned block whose padding moves.
    const reviews = Schema.decodeUnknownSync(PendingReviews)((yield* mao(dirs, ['review', 'list', '--json'])).stdout)
    const review = reviews.find(each => each.status === 'pending')?.id ?? '<none>'
    const created = yield* mao(dirs, ['threads', 'new', 'wake the deploy'])
    assert.isTrue(created.success, created.output)
    const thread = created.stdout.split('\n')[0] ?? ''
    const notified = yield* notify(dirs)
    assert.isTrue(notified.success, notified.output)
    const listed = Schema.decodeUnknownSync(InboxItems)((yield* mao(dirs, ['inbox', '--json'])).stdout)
    const inboxId = listed.items[0]?.id ?? '<none>'
    return { dirs, thread, review, inboxId }
  })

/**
 * The cases whose baseline was recorded from the hand-written commands before they learned `--remote`, in the order that
 * leaves each one the state it expects (`inbox read` consumes the seeded row, `trust` grants once, `mcp add` stores one).
 */
const cases = (seeded: Seeded): ReadonlyArray<{ readonly name: string; readonly args: ReadonlyArray<string> }> => [
  { name: 'b8a-trust', args: ['trust', '--yes'] },
  { name: 'b8a-review-comment', args: ['review', 'comment', seeded.review, 'greeting.txt:1', 'Capitalize it'] },
  // The `file:line` positional is parsed here, so a missing review reaches the operation and fails the same way.
  { name: 'b8a-review-comment-missing', args: ['review', 'comment', 'no-such-review', 'greeting.txt:1', 'Parity'] },
  { name: 'b8a-inbox', args: ['inbox'] },
  { name: 'b8a-inbox-all', args: ['inbox', '--status', 'all'] },
  { name: 'b8a-inbox-read', args: ['inbox', 'read', seeded.inboxId] },
  { name: 'b8a-inbox-read-all', args: ['inbox', 'read-all'] },
  { name: 'b8a-mcp-add', args: ['mcp', 'add', 'offline', '--url', 'http://127.0.0.1:9/mcp'] },
  { name: 'b8a-mcp-add-missing', args: ['mcp', 'add', 'nothing'] },
  { name: 'b8a-memory-note', args: ['memory', 'note', 'parity note for the remote batch', '--tags', 'render,parity'] },
  { name: 'b8a-sessions-enable', args: ['sessions', 'enable', 'claude'] },
  { name: 'b8a-sessions-off', args: ['sessions', 'enable', 'claude', '--off'] },
  { name: 'b8a-wake', args: ['wake', seeded.thread, 'on', 'timer', '30m', '--message', 'Check the deploy.'] },
]

describe('B8a keeps its hand-written output', () => {
  it.live(
    'every recorded baseline still prints',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const seeded = yield* seed(dirs)
        const parity = yield* parityRecorder(dirs)
        for (const each of cases(seeded)) yield* parity.check(each.name, each.args)
        assert.deepStrictEqual(parity.mismatches, [])
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // About fourteen in-process boots of the full CLI profile and a scripted gated turn: over 2 s at load 30.
    120_000,
  )
})

const tokenEnv = { NOTRECODE_SECRET_ME: 'me-token' }

/** The placeholders `parity.ts` substitutes, plus a trigger id, so a second run of the same command compares. */
const recorded = (text: string, dirs: Scratch) =>
  text
    .replaceAll(dirs.root, '<root>')
    .replaceAll(dirs.home, '<home>')
    .replaceAll(dirs.project, '<project>')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu, '<id>')
    .replace(/\b(?:trg|fire|env|cp|ckp|scan|rpt|report)_[0-9A-Za-z_-]+/gu, '<ref>')
    .replace(/n:[0-9a-z-]{6,}/gu, 'n:<note>')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/gu, '<time>')
    .replace(/\b1\d{12}\b/gu, '<ms>')

const transcript = (args: ReadonlyArray<string>, result: CliResult, dirs: Scratch) =>
  recorded(
    [`$ mao ${args.join(' ')}`, result.output, result.failure === undefined ? '' : `[exit ${result.exitCode}] ${result.failure.message}\n`].join('\n'),
    dirs,
  )

interface RemoteParity {
  readonly url: string
  readonly mismatches: Array<string>
  readonly check: (name: string, args: ReadonlyArray<string>, env?: Readonly<Record<string, string>>) => Effect.Effect<{ local: CliResult; remote: CliResult }>
}

/**
 * A case whose local run changes what the remote run would see (a grant, a stored server, a consumed row): run it here,
 * reset it, run it there, and compare the two transcripts. `again` restores what the case expects to find.
 */
const consumed = (options: {
  readonly parity: RemoteParity
  readonly dirs: Scratch
  readonly name: string
  readonly localArgs: ReadonlyArray<string>
  readonly remoteArgs: ReadonlyArray<string>
  readonly again: Effect.Effect<void>
}) =>
  Effect.gen(function* () {
    const local = yield* mao(options.dirs, options.localArgs, tokenEnv)
    yield* options.again
    const remote = yield* mao(options.dirs, [...options.remoteArgs, '--remote-url', options.parity.url], tokenEnv)
    const [here, there] = [transcript(options.localArgs, local, options.dirs), transcript(options.remoteArgs, remote, options.dirs)]
    if (here !== there) options.parity.mismatches.push(`${options.name}\n--- local\n${here}\n--- remote\n${there}`)
  })

describe('B8a prints the same text locally and over --remote-url', () => {
  it.live(
    'local and --remote-url output match for trust, review comment, inbox, mcp, memory, sessions and wake',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const seeded = yield* seed(dirs)
        const parity = yield* remoteParity(dirs, {
          expose: ['@default', '@admin', 'capabilities.list', 'capabilities.accept', 'workspaces.recipe'],
          env: tokenEnv,
        })
        const check = parity.check

        yield* check('b8a-review-comment', ['review', 'comment', seeded.review, 'greeting.txt:1', 'Capitalize it'])
        yield* check('b8a-inbox', ['inbox'])
        yield* check('b8a-inbox-all', ['inbox', '--status', 'all'])
        yield* check('b8a-memory-note', ['memory', 'note', 'parity note for the remote batch', '--tags', 'render,parity'])
        yield* check('b8a-sessions-enable', ['sessions', 'enable', 'claude'])
        yield* check('b8a-sessions-off', ['sessions', 'enable', 'claude', '--off'])
        yield* check('b8a-wake', ['wake', seeded.thread, 'on', 'timer', '30m', '--message', 'Check the deploy.'])

        // Destructive or consuming: the local run grants/consumes, so a reset puts the state back for the remote one.
        yield* consumed({
          parity,
          dirs,
          name: 'b8a-trust',
          localArgs: ['trust', '--yes'],
          remoteArgs: ['trust', '--yes'],
          again: Effect.asVoid(mao(dirs, ['trust', 'revoke', '--yes'])),
        })
        yield* consumed({
          parity,
          dirs,
          name: 'b8a-mcp-add',
          localArgs: ['mcp', 'add', 'offline', '--url', 'http://127.0.0.1:9/mcp'],
          remoteArgs: ['mcp', 'add', 'offline', '--url', 'http://127.0.0.1:9/mcp'],
          again: Effect.asVoid(mao(dirs, ['mcp', 'remove', 'offline', '--yes'])),
        })
        // A second unread row for the remote read: the seeded one is read locally, and the ids are the same placeholder.
        const unreadId = () =>
          Effect.gen(function* () {
            const listed = Schema.decodeUnknownSync(InboxItems)((yield* mao(dirs, ['inbox', '--json'], tokenEnv)).stdout)
            const unread = listed.items.find(item => item.status === 'unread')
            assert.isDefined(unread, 'a row to mark read')
            return unread?.id ?? '<none>'
          })
        const localRead = yield* mao(dirs, ['inbox', 'read', seeded.inboxId], tokenEnv)
        assert.isTrue((yield* notify(dirs)).success)
        const remoteRead = yield* mao(dirs, ['inbox', 'read', yield* unreadId(), '--remote-url', parity.url], tokenEnv)
        const [readHere, readThere] = [transcript(['inbox', 'read', '<id>'], localRead, dirs), transcript(['inbox', 'read', '<id>'], remoteRead, dirs)]
        if (readHere !== readThere) parity.mismatches.push(`b8a-inbox-read\n--- local\n${readHere}\n--- remote\n${readThere}`)

        // The local failure and the wire failure render the same typed error (`ReviewNotFound`), so both name the review.
        const missing = yield* mao(dirs, ['review', 'comment', 'no-such-review', 'greeting.txt:1', 'Parity'])
        const missingRemote = yield* mao(dirs, ['review', 'comment', 'no-such-review', 'greeting.txt:1', 'Parity', '--remote-url', parity.url], tokenEnv)
        assert.isFalse(missing.success, missing.output)
        assert.isFalse(missingRemote.success, missingRemote.output)
        assert.strictEqual(missingRemote.failure?.message, missing.failure?.message)
        assert.deepStrictEqual(parity.mismatches, [])
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // One `mao serve`, a scripted gated turn, two boots per case and the repository-free commands: over 2 s at load 30.
    120_000,
  )
})
