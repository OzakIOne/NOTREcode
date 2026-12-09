import * as NodeServices from '@effect/platform-node/NodeServices'
import { presentation } from '@maocode/cli-plugin/presentation'
import { renderOutput, RenderSpec } from '@maocode/runtime-contracts/render'
import { harnessExposures } from '../../../plugins/mcp/src/harness-exposures.ts'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { runCliIn, scratch } from './harness.ts'

/** The `--json` page: the operation's own contract, which is what a script reads instead of the drawn rows. */
const InboxPage = Schema.fromJsonString(
  Schema.Struct({
    items: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        kind: Schema.String,
        needsYou: Schema.Boolean,
        status: Schema.String,
        title: Schema.String,
        updatedAt: Schema.Number,
      }),
    ),
  }),
)

/** One row in the caller's inbox: a notification it published through the operation, never a live inbox. */
const notify = (title: string) => [
  'ops',
  'run',
  'notifications.send',
  JSON.stringify({ participant: { id: 'local', kind: 'human', installation: null }, title, body: 'All green' }),
]

/**
 * `mao inbox` is one command, generated from `inbox.list`: the bare word runs that read with its own flags (`default: true`
 * on the exposure), `--help` still lists the verbs below it, and `inbox read` / `inbox read-all` are generated from the two
 * mark operations. The notification center's `mao notifications list` is the same read under its own name.
 */
describe('mao inbox is one generated command for the list and its verbs', () => {
  it.live(
    'a bare mao inbox runs the list: the generated table, --json and --status all',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const mao = (...args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })

        // Nothing unread: the exposure's own empty state names the one command that widens the listing.
        const empty = yield* mao('inbox')
        assert.isTrue(empty.success, empty.output)
        assert.match(empty.stdout, /^nothing unread; `mao inbox --status all` shows the items already read\.$/mu)
        assert.deepStrictEqual(JSON.parse((yield* mao('inbox', '--json')).stdout), { items: [] }, 'an empty inbox is an empty page')

        const sent = yield* mao(...notify('Build done'))
        assert.isTrue(sent.success, sent.output)
        const table = yield* mao('inbox')
        assert.isTrue(table.success, table.output)
        // The generated table: the columns of the exposure's render, then the row's own cells.
        assert.match(table.stdout, /^ID\s+KIND\s+TITLE$/mu)
        assert.match(table.stdout, /^[0-9a-f-]{36}\s+notification\s+Build done$/mu)
        for (const line of table.stdout.split('\n')) assert.isAtMost(presentation.cellWidth(line), 80, line)

        // The same read with its own name, and the bare word's flags: one command, two spellings.
        const listed = yield* mao('inbox', 'list', '--json')
        assert.isTrue(listed.success, listed.output)
        const page = Schema.decodeUnknownSync(InboxPage)(listed.stdout)
        assert.deepStrictEqual(
          page.items.map(item => [item.title, item.status]),
          [['Build done', 'unread']],
        )
        const all = yield* mao('inbox', '--status', 'all', '--json')
        assert.isTrue(all.success, all.output)
        assert.deepStrictEqual(Schema.decodeUnknownSync(InboxPage)(all.stdout).items.length, 1)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Four in-process commands, each booting the core profile.
    30_000,
  )

  it.live(
    'the help lists the verbs below the word, and the notification center keeps its own spelling',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const mao = (...args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })

        const help = yield* mao('inbox', '--help')
        assert.isTrue(help.success, help.output)
        // The bare word is the list, and its help is that command's own page: its flags, then the verbs under it.
        assert.match(help.stdout, /^SUBCOMMANDS$/mu)
        assert.match(help.stdout, /^ {2}list\b/mu)
        assert.match(help.stdout, /^ {2}read\b/mu)
        assert.match(help.stdout, /^ {2}read-all\b/mu)

        // `notifications list` is the same read under the notification center's group (an exposure alias).
        const notifications = yield* mao('notifications', 'list', '--json')
        assert.isTrue(notifications.success, notifications.output)
        assert.deepStrictEqual(JSON.parse(notifications.stdout), { items: [] })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Two in-process commands, each booting the core profile.
    30_000,
  )

  it.live(
    'reads rows by id or all at once, and refuses an unnamed or unknown id with the command to run',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const mao = (...args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })
        for (const title of ['Build done', 'Review waiting']) assert.isTrue((yield* mao(...notify(title))).success)

        const ids = Schema.decodeUnknownSync(InboxPage)((yield* mao('inbox', '--json')).stdout).items.map(item => item.id)
        const first = ids[0] ?? ''
        const marked = yield* mao('inbox', 'read', first, '--json')
        assert.isTrue(marked.success, marked.output)
        assert.deepStrictEqual(JSON.parse(marked.stdout), { marked: 1 })
        assert.deepStrictEqual(
          Schema.decodeUnknownSync(InboxPage)((yield* mao('inbox', '--json')).stdout).items.map(item => item.id),
          ids.slice(1),
          'the read row leaves the unread page',
        )

        // Naming nothing to mark read is a usage failure that says what to pass.
        const unnamed = yield* mao('inbox', 'read')
        assert.isFalse(unnamed.success)
        assert.strictEqual(unnamed.exitCode, 2)
        assert.match(unnamed.failure?.message ?? '', /^mao inbox read needs <ids…>$/u)
        assert.notInclude(unnamed.failure?.message ?? '', 'InboxItemNotFound')

        // An id of no row fails with a not-found code and names the id, not the error's own tag.
        const unknown = yield* mao('inbox', 'read', 'no-such-item')
        assert.isFalse(unknown.success)
        assert.strictEqual(unknown.exitCode, 4, 'a missing target exits 4')
        // The one renderer names the subject: the ids the operation was given, and the command that lists the caller's.
        assert.include(unknown.failure?.message ?? '', 'no-such-item')
        assert.include(unknown.failure?.hint ?? '', '`mao inbox --status all`')

        // The rest of the unread page goes read in one call.
        const everything = yield* mao('inbox', 'read-all', '--json')
        assert.isTrue(everything.success, everything.output)
        assert.deepStrictEqual(JSON.parse(everything.stdout), { marked: 1 })
        assert.deepStrictEqual(JSON.parse((yield* mao('inbox', '--json')).stdout), { items: [] })
        // The rows are still there, read: only the unread page is empty.
        const read = Schema.decodeUnknownSync(InboxPage)((yield* mao('inbox', '--status', 'all', '--json')).stdout)
        assert.deepStrictEqual(
          read.items.map(item => item.status),
          ['read', 'read'],
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Two notifications and nine in-process commands on one home.
    40_000,
  )
})

describe('mao inbox prints a row’s declared answers as commands to copy', () => {
  const spec = Schema.decodeUnknownSync(RenderSpec)(
    harnessExposures.flatMap(entry => (entry._tag === 'Tool' && entry.operation === 'inbox.list' ? [entry.render] : []))[0],
  )
  const row = (id: string, answers: ReadonlyArray<{ readonly label: string; readonly cli: string }>) => ({
    id,
    kind: 'needsApproval',
    title: 'Approval needed: codex',
    answers,
  })

  it('one line per answer under the table, keyed by the row; a row without answers adds none', () => {
    const rendered = renderOutput({
      spec,
      output: {
        items: [
          row('0f5c2a9e-row-one', [
            { label: 'Answer', cli: 'mao questions list --thread t-1' },
            { label: 'Skip', cli: 'mao runs approve r-1' },
          ]),
          row('7d1e33b0-row-two', []),
        ],
      },
    })
    assert.deepStrictEqual(
      rendered?.after.map(line => line.text),
      [
        '0f5c2a9e  Answer: mao questions list --thread t-1',
        '0f5c2a9e  Skip: mao runs approve r-1',
        '2 item(s) · `mao inbox read <id>` marks one read, `mao inbox read-all` every one',
      ],
    )
  })

  it('a row that says who asks leads its title with that reason, as the web row does', () => {
    const rendered = renderOutput({
      spec,
      output: {
        items: [{ ...row('0f5c2a9e-row-one', []), title: 'Which style?', reason: 'codex asked you' }, row('7d1e33b0-row-two', [])],
      },
    })
    assert.deepStrictEqual(
      rendered?.table?.rows.map(cells => cells[2]),
      ['codex asked you: Which style?', 'Approval needed: codex'],
    )
  })
})
