import { type Migration, migrate } from '@notrecode/storage'
import { Array, Effect, Option, PubSub, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { type Mail, MailFailure, MailState, RecipientKind } from './contracts.ts'

const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-agent-mail',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.all(
        [
          sql`CREATE TABLE agent_mail (
            id TEXT PRIMARY KEY,
            from_id TEXT NOT NULL,
            from_kind TEXT NOT NULL,
            from_thread TEXT,
            to_address TEXT NOT NULL,
            to_kind TEXT NOT NULL,
            thread TEXT,
            agent TEXT,
            body TEXT NOT NULL,
            reply_to TEXT,
            depth INTEGER NOT NULL,
            state TEXT NOT NULL,
            reason TEXT,
            message_id TEXT,
            run_id TEXT,
            answer_id TEXT,
            created_at INTEGER NOT NULL,
            delivered_at INTEGER,
            read_at INTEGER,
            answered_at INTEGER
          )`,
          sql`CREATE INDEX agent_mail_pair ON agent_mail (from_id, to_address, created_at)`,
          sql`CREATE INDEX agent_mail_run ON agent_mail (run_id)`,
          sql`CREATE INDEX agent_mail_thread ON agent_mail (thread, created_at)`,
          sql`CREATE TABLE agent_mailboxes (address TEXT PRIMARY KEY, thread TEXT NOT NULL, created_at INTEGER NOT NULL)`,
        ],
        { discard: true },
      ),
    ),
  },
  {
    // The posted message's seq: a step whose prompt reached it (`agent.step.promptThrough`) read the mail.
    id: '002-agent-mail-message-seq',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql => Effect.asVoid(sql`ALTER TABLE agent_mail ADD COLUMN message_seq INTEGER`)),
  },
  {
    // Where the answer to a peer's mail is pushed, and which of the peer's mails it answers (a plain `peers.call agents.send`).
    id: '003-agent-mail-reply-address',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.all([sql`ALTER TABLE agent_mail ADD COLUMN reply_thread TEXT`, sql`ALTER TABLE agent_mail ADD COLUMN reply_mail TEXT`], { discard: true }),
    ),
  },
  {
    // The mail this one follows (the one it answers, or the one that woke the turn that sent it): the loop guard walks it.
    id: '004-agent-mail-parent',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql => Effect.asVoid(sql`ALTER TABLE agent_mail ADD COLUMN parent TEXT`)),
  },
  {
    // The rate limit counts a sending thread's mail: every Claude Code child shares one MCP identity.
    id: '005-agent-mail-thread-pair',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(sql`CREATE INDEX agent_mail_thread_pair ON agent_mail (from_thread, to_address, created_at)`),
    ),
  },
  {
    // Each answer counts the earlier answers to the same mail; without this it read every mail, bodies included.
    // migration-guard-allow: reading the 14,159 mails of a busy installation takes 18 to 25 ms warm and 123 ms from a cold disk (2026-12-24), once
    id: '006-agent-mail-replies',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(sql`CREATE INDEX agent_mail_replies ON agent_mail (reply_to) WHERE reply_to IS NOT NULL`),
    ),
  },
  {
    // A mailbox is read newest first by each address that reaches it (`list`); the thread's own index came with 001.
    // migration-guard-allow: building the three over the 16,397 mails of a busy installation takes 34 ms in memory (2026-12-24), once
    id: '007-agent-mail-newest',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.all(
        [
          sql`CREATE INDEX agent_mail_to_newest ON agent_mail (to_address, created_at)`,
          sql`CREATE INDEX agent_mail_agent_newest ON agent_mail (agent, created_at)`,
          sql`CREATE INDEX agent_mail_from_newest ON agent_mail (from_id, created_at)`,
        ],
        { discard: true },
      ),
    ),
  },
  {
    // Counting what each subagent has not read walked every mail its thread ever got, bodies included. The few mails still
    // under way are kept apart: posted and unread, and not posted yet.
    // migration-guard-allow: the same one read of the table as 006 and 007 above, twice; both indexes hold few rows
    id: '008-agent-mail-under-way',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.all(
        [
          sql`CREATE INDEX agent_mail_unread ON agent_mail (thread, message_seq, id, state, to_kind) WHERE state = 'delivered' AND to_kind != 'human'`,
          sql`CREATE INDEX agent_mail_queued ON agent_mail (to_address, thread) WHERE state = 'queued' AND to_kind != 'human'`,
        ],
        { discard: true },
      ),
    ),
  },
  {
    // How far the turns of each thread have read it, kept as their messages are posted. Until 2026-12-25 it was looked for
    // in the 500 messages after the oldest unread mail at every read: 5 s for one list of subagents, and a mail followed by
    // 500 messages of one turn stayed unread for ever, with every later one. A thread whose mail waited then has no value
    // yet (`through` null): it is looked up once.
    // migration-guard-allow: one thread id for each mail still under way, answered by the two small indexes of 008, never by the table
    id: '009-agent-mail-read-through',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.all(
        [
          sql`CREATE TABLE agent_mail_read_through (thread TEXT PRIMARY KEY, through INTEGER, run_id TEXT, at INTEGER) WITHOUT ROWID`,
          sql`INSERT INTO agent_mail_read_through (thread) SELECT DISTINCT thread FROM agent_mail WHERE state = 'delivered' AND to_kind != 'human' AND thread IS NOT NULL`,
          sql`INSERT OR IGNORE INTO agent_mail_read_through (thread) SELECT DISTINCT thread FROM agent_mail WHERE state = 'queued' AND to_kind != 'human' AND thread IS NOT NULL`,
        ],
        { discard: true },
      ),
    ),
  },
  {
    // What `list` filters by, next to the address and time it reads by. Without them the mails of an address were opened
    // one by one, text included, until enough had the state or thread asked for: 2.8 s live on 2026-12-25 for 10 mails.
    // migration-guard-allow: rebuilding the four over 18,000 made-up mails (43 MB) takes 0.43 to 0.53 s on a slow disk (2026-12-25), once
    id: '010-agent-mail-newest-filtered',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.all(
        [
          sql`DROP INDEX agent_mail_thread`,
          sql`DROP INDEX agent_mail_to_newest`,
          sql`DROP INDEX agent_mail_agent_newest`,
          sql`DROP INDEX agent_mail_from_newest`,
          sql`CREATE INDEX agent_mail_thread ON agent_mail (thread, created_at, state, from_thread)`,
          sql`CREATE INDEX agent_mail_to_newest ON agent_mail (to_address, created_at, state, thread, from_thread)`,
          sql`CREATE INDEX agent_mail_agent_newest ON agent_mail (agent, created_at, state, thread, from_thread)`,
          sql`CREATE INDEX agent_mail_from_newest ON agent_mail (from_id, created_at, state, thread, from_thread)`,
        ],
        { discard: true },
      ),
    ),
  },
  {
    // The newest mails of every address, which a person's `All` lists: with no address to look up, each such read sorted
    // the whole table, texts included (1.85 and 2.33 s live on 2026-12-26 for 50 mails).
    // migration-guard-allow: building it over 20,000 made-up mails (59 MB) takes 0.20 to 0.26 s from the disk (2026-12-26), once
    id: '011-agent-mail-newest-of-all',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(sql`CREATE INDEX agent_mail_newest ON agent_mail (created_at, state, thread, from_thread)`),
    ),
  },
]

const Row = Schema.Struct({
  id: Schema.String,
  from_id: Schema.String,
  from_kind: Schema.String,
  from_thread: Schema.NullOr(Schema.String),
  to_address: Schema.String,
  to_kind: RecipientKind,
  thread: Schema.NullOr(Schema.String),
  agent: Schema.NullOr(Schema.String),
  body: Schema.String,
  reply_to: Schema.NullOr(Schema.String),
  depth: Schema.Number,
  state: MailState,
  reason: Schema.NullOr(Schema.String),
  message_id: Schema.NullOr(Schema.String),
  message_seq: Schema.NullOr(Schema.Number),
  run_id: Schema.NullOr(Schema.String),
  answer_id: Schema.NullOr(Schema.String),
  reply_thread: Schema.NullOr(Schema.String),
  reply_mail: Schema.NullOr(Schema.String),
  created_at: Schema.Number,
  delivered_at: Schema.NullOr(Schema.Number),
  read_at: Schema.NullOr(Schema.Number),
  answered_at: Schema.NullOr(Schema.Number),
})
type Row = typeof Row.Type
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row))
const Counted = Schema.Struct({ count: Schema.Number })
const decodeCount = Schema.decodeUnknownEffect(Schema.Array(Counted))
const decodeIds = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ id: Schema.String })))
/** A posted mail no turn has read. */
const PostedUnread = Schema.Struct({ id: Schema.String, thread: Schema.String })
type PostedUnread = typeof PostedUnread.Type
const decodePosted = Schema.decodeUnknownEffect(Schema.Array(PostedUnread))
const decodeThreads = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ thread: Schema.String })))
const MailboxRow = Schema.Struct({ thread: Schema.String })
const decodeMailbox = Schema.decodeUnknownEffect(Schema.Array(MailboxRow))

/** Who the rate limit counts: the thread a mail was sent from, or the participant when it was sent from none. */
export interface Sender {
  readonly id: string
  readonly thread: string | null
}

/** A mail waiting in its thread's message queue: the queue posts it under `queuedId` as the correlation id. */
export interface Waiting {
  readonly id: string
  readonly thread: string
  readonly queuedId: string
}

const toMail = (row: Row): Mail => ({
  id: row.id,
  from: { id: row.from_id, kind: row.from_kind },
  fromThread: row.from_thread,
  to: row.to_address,
  toKind: row.to_kind,
  thread: row.thread,
  agent: row.agent,
  body: row.body,
  replyTo: row.reply_to,
  depth: row.depth,
  state: row.state,
  reason: row.reason,
  // While a mail waits in its thread's queue the column holds the queue row's id: no message exists yet.
  messageId: row.state === 'queued' ? null : row.message_id,
  runId: row.run_id,
  answerId: row.answer_id,
  reply: row.reply_thread === null ? null : { thread: row.reply_thread, mail: row.reply_mail },
  createdAt: row.created_at,
  deliveredAt: row.delivered_at,
  readAt: row.read_at,
  answeredAt: row.answered_at,
})

const storage = (what: string) => (cause: unknown) =>
  new MailFailure({ message: `${what}: ${String(cause)}`, hint: 'Check the installation database (notre doctor), then retry.' })

export interface NewMail {
  readonly id: string
  readonly from: { readonly id: string; readonly kind: string }
  readonly fromThread: string | null
  readonly to: string
  readonly toKind: Mail['toKind']
  readonly agent: string | null
  readonly body: string
  readonly replyTo: string | null
  /** The mail this one follows: the one it answers, or the one that woke the turn that sent it. */
  readonly parent: string | null
  /** Where a peer's answer goes, when this mail came from a peer that named a reply address. */
  readonly reply?: Mail['reply'] | null
  readonly depth: number
  readonly state: 'queued' | 'refused'
  readonly reason: string | null
  readonly at: number
}

export interface MailFilter {
  /** Rows matching any of these: (column, value) pairs ORed together. */
  readonly any: ReadonlyArray<{ readonly column: 'agent' | 'thread' | 'from_thread' | 'from_id' | 'to_address'; readonly value: string }>
  readonly thread: string | undefined
  readonly state: Mail['state'] | undefined
  readonly limit: number
}

/** The mail rows and per-agent mailbox threads, plus an in-process feed of every change (`agents.mail.watch`-style waits). */
export const makeStore = Effect.gen(function* () {
  yield* migrate({ plugin: 'agent-mail', migrations })
  const sql = yield* SqlClient.SqlClient
  // A watcher more than 1024 changes behind loses the oldest; `agents.mail.watch { id }` starts from the row, and agents.read is the record.
  const changes = yield* PubSub.sliding<Mail>(1_024)

  const get = (id: string) =>
    Effect.flatMap(sql`SELECT * FROM agent_mail WHERE id = ${id}`, decodeRows).pipe(
      Effect.map(rows => Option.map(Option.fromUndefinedOr(rows[0]), toMail)),
      Effect.mapError(storage('read mail')),
    )

  /** Local reply resolution needs only the id index. A peer can see only the candidates it sent or received. */
  const matching = (prefix: string, peer?: string) => {
    const range = sql`WHERE id >= ${prefix} AND id < ${`${prefix}\uffff`} ORDER BY id LIMIT 20`
    const ids =
      peer === undefined
        ? sql`SELECT id FROM agent_mail ${range}`
        : sql`SELECT id FROM (SELECT id, from_id, to_address FROM agent_mail ${range}) WHERE from_id = ${peer} OR to_address = ${`human:${peer}`} ORDER BY id`
    return Effect.flatMap(ids, decodeIds).pipe(
      Effect.map(rows => rows.map(row => row.id)),
      Effect.mapError(storage('read mail')),
    )
  }

  /** Re-reads the row after a write and publishes it, so watchers see the committed state. */
  const publish = (id: string) =>
    Effect.flatMap(get(id), mail =>
      Option.isSome(mail)
        ? Effect.as(PubSub.publish(changes, mail.value), mail.value)
        : Effect.fail(
            new MailFailure({
              message: `mail ${id} vanished between the write and the re-read`,
              hint: 'Another process removed the row: list the mailbox again (`agents.mail`), and retry the send if it is missing.',
            }),
          ),
    )

  const insert = (mail: NewMail) =>
    sql`INSERT INTO agent_mail (id, from_id, from_kind, from_thread, to_address, to_kind, agent, body, reply_to, depth, state, reason, created_at, reply_thread, reply_mail, parent)
      VALUES (${mail.id}, ${mail.from.id}, ${mail.from.kind}, ${mail.fromThread}, ${mail.to}, ${mail.toKind}, ${mail.agent}, ${mail.body},
        ${mail.replyTo}, ${mail.depth}, ${mail.state}, ${mail.reason}, ${mail.at}, ${mail.reply?.thread ?? null}, ${mail.reply?.mail ?? null}, ${mail.parent})`.pipe(
      Effect.mapError(storage('record mail')),
      Effect.andThen(publish(mail.id)),
    )

  const delivered = (input: {
    readonly id: string
    readonly thread: string | null
    readonly agent: string | null
    readonly messageId: string | null
    readonly messageSeq: number | null
    readonly runId: string | null
    readonly at: number
  }) =>
    sql`UPDATE agent_mail SET state = CASE WHEN read_at IS NULL THEN 'delivered' ELSE 'read' END, thread = ${input.thread}, agent = COALESCE(${input.agent}, agent),
        message_id = ${input.messageId}, message_seq = ${input.messageSeq}, run_id = ${input.runId}, delivered_at = ${input.at}
      WHERE id = ${input.id} AND state = 'queued'`.pipe(
      Effect.mapError(storage('record delivery')),
      Effect.andThen(publish(input.id)),
      Effect.tap(() => readAlready(input.id)),
    )

  /** The turn a mail woke may have posted its answer before the delivery was written: the mail is read then too. */
  const readAlready = (id: string) =>
    Effect.flatMap(
      sql`UPDATE agent_mail SET state = 'read', read_at = MAX(delivered_at, turn.at), run_id = COALESCE(turn.run_id, agent_mail.run_id)
        FROM agent_mail_read_through AS turn
        WHERE agent_mail.id = ${id} AND agent_mail.state = 'delivered' AND turn.thread = agent_mail.thread AND turn.through >= agent_mail.message_seq
        RETURNING agent_mail.id AS id`,
      decodeIds,
    ).pipe(
      Effect.mapError(storage('record read')),
      Effect.andThen(rows => Effect.forEach(rows, row => publish(row.id), { discard: true })),
    )

  /** The recipient's running turn could not take the mail: it stays `queued`, naming the queue row that will post it. */
  const waits = (input: { readonly id: string; readonly thread: string; readonly agent: string | null; readonly queuedId: string }) =>
    sql`UPDATE agent_mail SET thread = ${input.thread}, agent = COALESCE(${input.agent}, agent), message_id = ${input.queuedId}
      WHERE id = ${input.id} AND state = 'queued'`.pipe(Effect.mapError(storage('record the queued mail')), Effect.andThen(publish(input.id)))

  /** Only forward: a mail already answered keeps its state (a reply can be recorded before the read event arrives). */
  const read = (input: { readonly id: string; readonly runId: string | null; readonly at: number }) =>
    sql`UPDATE agent_mail SET state = 'read', read_at = ${input.at}, run_id = COALESCE(${input.runId}, run_id)
      WHERE id = ${input.id} AND state = 'delivered'`.pipe(Effect.mapError(storage('record read')), Effect.andThen(publish(input.id)))

  const answered = (input: { readonly id: string; readonly answerId: string; readonly at: number }) =>
    sql`UPDATE agent_mail SET state = 'answered', answered_at = ${input.at}, answer_id = ${input.answerId}, read_at = COALESCE(read_at, ${input.at})
      WHERE id = ${input.id} AND state IN ('queued', 'delivered', 'read')`.pipe(Effect.mapError(storage('record answer')), Effect.andThen(publish(input.id)))

  /** How far this process knows each thread was read: a turn posts many messages with the same prompt, one is written. */
  const known = new Map<string, number>()

  /** A turn's prompt held everything in `thread` up to `through`: the mails posted there up to it are read. */
  const readThrough = (input: { readonly thread: string; readonly through: number; readonly runId: string | null; readonly at: number }) =>
    (known.get(input.thread) ?? -1) >= input.through
      ? Effect.void
      : Effect.gen(function* () {
          yield* sql`INSERT INTO agent_mail_read_through (thread, through, run_id, at) VALUES (${input.thread}, ${input.through}, ${input.runId}, ${input.at})
            ON CONFLICT (thread) DO UPDATE SET through = excluded.through, run_id = excluded.run_id, at = excluded.at
            WHERE through IS NULL OR through < excluded.through`
          const read = yield* Effect.flatMap(
            sql`UPDATE agent_mail SET state = 'read', read_at = MAX(${input.at}, COALESCE(delivered_at, 0)), run_id = COALESCE(${input.runId}, run_id)
              WHERE state = 'delivered' AND to_kind != 'human' AND thread = ${input.thread} AND message_seq <= ${input.through} RETURNING id`,
            decodeIds,
          )
          known.set(input.thread, input.through)
          yield* Effect.forEach(read, row => publish(row.id), { discard: true })
        }).pipe(Effect.mapError(storage('record how far a thread was read')))

  /** Of these threads, the ones with mail from before `agent_mail_read_through` was kept, never looked up since. */
  const notLookedUp = (threads: ReadonlyArray<string>) =>
    threads.length === 0
      ? Effect.succeed<ReadonlyArray<string>>([])
      : Effect.flatMap(sql`SELECT thread FROM agent_mail_read_through WHERE ${sql.in('thread', threads)} AND through IS NULL`, decodeThreads).pipe(
          Effect.map(rows => rows.map(row => row.thread)),
          Effect.mapError(storage('read how far a thread was read')),
        )

  /** The mails sent to these threads that wait to be posted. */
  const queuedFor = (threads: ReadonlyArray<string>) =>
    threads.length === 0
      ? Effect.succeed<ReadonlyArray<Mail>>([])
      : Effect.flatMap(
          // The `+` keeps SQLite off the indexes by thread and by address, which hold every mail ever sent there.
          // whole-table-read: the index it walks holds only the mails that still wait.
          sql`SELECT * FROM agent_mail WHERE state = 'queued' AND to_kind != 'human' AND (+${sql.in('thread', threads)} OR +${sql.in(
            'to_address',
            threads.map(thread => `thread:${thread}`),
          )})`,
          decodeRows,
        ).pipe(
          Effect.map(rows => rows.map(toMail)),
          Effect.mapError(storage('read waiting mail')),
        )

  /** The mails posted to these threads that no turn is known to have read. Answered by `agent_mail_unread` alone. */
  const postedUnread = (threads: ReadonlyArray<string>) =>
    threads.length === 0
      ? Effect.succeed<ReadonlyArray<PostedUnread>>([])
      : Effect.flatMap(
          sql`SELECT id, thread FROM agent_mail WHERE state = 'delivered' AND to_kind != 'human' AND ${sql.in('thread', threads)}`,
          decodePosted,
        ).pipe(Effect.mapError(storage('read unread mail')))

  /** Mails that wait in their thread's message queue, as far as this table knows (`settle` looks for their posts). */
  const waiting = (ids: ReadonlyArray<string>) =>
    ids.length === 0
      ? Effect.succeed<ReadonlyArray<Waiting>>([])
      : Effect.flatMap(
          sql`SELECT * FROM agent_mail WHERE ${sql.in('id', ids)} AND state = 'queued' AND thread IS NOT NULL AND message_id IS NOT NULL`,
          decodeRows,
        ).pipe(
          Effect.map(rows =>
            rows.flatMap(row => (row.thread === null || row.message_id === null ? [] : [{ id: row.id, thread: row.thread, queuedId: row.message_id }])),
          ),
          Effect.mapError(storage('read mail')),
        )

  /** The mail the queue row `queuedId` held, now posted; none when no mail waited in it. */
  const waitingAs = (queuedId: string) =>
    Effect.flatMap(
      // whole-table-read: the index it walks holds only the mails that still wait.
      sql`SELECT * FROM agent_mail WHERE state = 'queued' AND to_kind != 'human' AND message_id = ${queuedId}`,
      decodeRows,
    ).pipe(
      Effect.map(rows => rows.map(toMail)),
      Effect.mapError(storage('read waiting mail')),
    )

  /**
   * A person read the notice for one mail: the mail is read, when it is theirs and still live. A read that lands between
   * the notice's publication and the mail's delivery is kept on the queued row, and `delivered` carries it forward, so
   * the two paths settle once whichever commits first and a repeated receipt changes nothing.
   */
  const receipt = (input: { readonly id: string; readonly recipient: string; readonly at: number }) =>
    Effect.flatMap(
      sql`UPDATE agent_mail SET state = CASE WHEN state = 'delivered' THEN 'read' ELSE state END, read_at = COALESCE(read_at, ${input.at})
        WHERE id = ${input.id} AND to_kind = 'human' AND to_address = ${input.recipient} AND state IN ('queued', 'delivered') RETURNING id`,
      rows => Effect.flatMap(decodeIds(rows), ids => Effect.forEach(ids, row => publish(row.id))),
    ).pipe(Effect.mapError(storage('record read')))

  const failed = (input: { readonly id: string; readonly reason: string }) =>
    sql`UPDATE agent_mail SET state = 'failed', reason = ${input.reason} WHERE id = ${input.id} AND state = 'queued'`.pipe(
      Effect.mapError(storage('record failure')),
      Effect.andThen(publish(input.id)),
    )

  const fromSender = (sender: Sender) => (sender.thread === null ? sql`from_id = ${sender.id} AND from_thread IS NULL` : sql`from_thread = ${sender.thread}`)

  /** Mails one sender sent to one address since `since`, refusals excluded: the rate limit's count. */
  const sentSince = (input: { readonly sender: Sender; readonly to: string; readonly since: number }) =>
    Effect.flatMap(
      sql`SELECT COUNT(*) AS count FROM agent_mail WHERE ${fromSender(input.sender)} AND to_address = ${input.to} AND created_at > ${input.since} AND state != 'refused'`,
      decodeCount,
    ).pipe(
      Effect.map(rows => rows[0]?.count ?? 0),
      Effect.mapError(storage('count mail')),
    )

  /** Mails the rate limit already refused from one sender to one address since `since`: only the first is announced. */
  const rateRefusedSince = (input: { readonly sender: Sender; readonly to: string; readonly since: number }) =>
    Effect.flatMap(
      sql`SELECT COUNT(*) AS count FROM agent_mail WHERE ${fromSender(input.sender)} AND to_address = ${input.to} AND created_at > ${input.since} AND state = 'refused' AND reason LIKE 'rate limit:%'`,
      decodeCount,
    ).pipe(
      Effect.map(rows => rows[0]?.count ?? 0),
      Effect.mapError(storage('count refused mail')),
    )

  /** How many live answers a mail already has (refused ones do not count): a mailbox thread takes a bounded number. */
  const answersTo = (id: string) =>
    sql`SELECT COUNT(*) AS count FROM agent_mail WHERE reply_to = ${id} AND state != 'refused'`.pipe(
      Effect.flatMap(decodeCount),
      Effect.map(rows => rows[0]?.count ?? 0),
      Effect.mapError(storage('count answers')),
    )

  /** The deepest mail a turn read (or is about to read): mail sent from that turn follows it, one hop deeper. */
  const ofRun = (runId: string) =>
    Effect.flatMap(sql`SELECT * FROM agent_mail WHERE run_id = ${runId} AND state != 'refused' ORDER BY depth DESC LIMIT 1`, decodeRows).pipe(
      Effect.map(rows => Option.map(Option.fromUndefinedOr(rows[0]), toMail)),
      Effect.mapError(storage('read mail')),
    )

  /** A mail and the mails it follows, nearest first, at most `limit` of them. */
  const chain = (input: { readonly id: string; readonly limit: number }) =>
    Effect.flatMap(
      sql`WITH RECURSIVE chain(id, parent, step) AS (
          SELECT id, parent, 0 FROM agent_mail WHERE id = ${input.id}
          UNION ALL SELECT agent_mail.id, agent_mail.parent, chain.step + 1 FROM agent_mail JOIN chain ON agent_mail.id = chain.parent WHERE chain.step + 1 < ${input.limit}
        )
        SELECT agent_mail.* FROM chain JOIN agent_mail ON agent_mail.id = chain.id ORDER BY chain.step`,
      decodeRows,
    ).pipe(
      Effect.map(rows => rows.map(toMail)),
      Effect.mapError(storage('read mail chain')),
    )

  const list = (filter: MailFilter) => {
    const thread = filter.thread === undefined ? sql`1 = 1` : sql`(thread = ${filter.thread} OR from_thread = ${filter.thread})`
    const state = filter.state === undefined ? sql`1 = 1` : sql`state = ${filter.state}`
    // Newest first, and `rowid` breaks a same-millisecond tie: ids are random, so ordering by them would list answers
    // that arrived in one millisecond in any order, and a reader would see an older answer above a newer one.
    const newest = sql`ORDER BY created_at DESC, rowid DESC LIMIT ${filter.limit}`
    // The newest of each address come off its index, then the newest of those. One OR over them all read every mail,
    // bodies included, however few the mailbox holds: up to 3.2 s on a busy server (2026-12-24).
    const matching = Array.isReadonlyArrayNonEmpty(filter.any)
      ? sql`rowid IN (${sql.join(
          ' UNION ',
          false,
        )(
          filter.any.map(
            entry => sql`SELECT * FROM (SELECT rowid FROM agent_mail WHERE ${sql(entry.column)} = ${entry.value} AND ${thread} AND ${state} ${newest})`,
          ),
        )})`
      : sql`${thread} AND ${state}`
    return Effect.flatMap(sql`SELECT * FROM agent_mail WHERE ${matching} ${newest}`, decodeRows).pipe(
      Effect.map(rows => rows.map(toMail)),
      Effect.mapError(storage('list mail')),
    )
  }

  const mailbox = (address: string) =>
    Effect.flatMap(sql`SELECT thread FROM agent_mailboxes WHERE address = ${address}`, decodeMailbox).pipe(
      Effect.map(rows => Option.map(Option.fromUndefinedOr(rows[0]), row => row.thread)),
      Effect.mapError(storage('read mailbox')),
    )

  const saveMailbox = (input: { readonly address: string; readonly thread: string; readonly at: number }) =>
    sql`INSERT INTO agent_mailboxes (address, thread, created_at) VALUES (${input.address}, ${input.thread}, ${input.at}) ON CONFLICT (address) DO NOTHING`.pipe(
      Effect.mapError(storage('record mailbox')),
      Effect.andThen(mailbox(input.address)),
      Effect.map(Option.getOrElse(() => input.thread)),
    )

  return {
    get,
    matching,
    insert,
    delivered,
    waits,
    waiting,
    read,
    answered,
    failed,
    readThrough,
    notLookedUp,
    waitingAs,
    queuedFor,
    postedUnread,
    receipt,
    sentSince,
    rateRefusedSince,
    answersTo,
    ofRun,
    chain,
    list,
    mailbox,
    saveMailbox,
    changes,
  }
})

export type Store = Effect.Success<typeof makeStore>
