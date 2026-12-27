import type { SqlStorage } from '@cloudflare/workers-types'
import { type Claim, type ListedItem, type WorkCommand, type WorkResults } from '@notrecode/work-service-contract/contract'
import { Schema } from 'effect'

/**
 * The rules of one workspace over its SQLite tables. Every function is synchronous and runs inside one
 * `transactionSync`, so two people's commands never interleave. Who holds an item is a row of its own, apart from the
 * item: more people on one item, or another holder, is then a change of claims only.
 */

const day = 86_400_000
const takenFor = 7 * day
const handedInFor = 14 * day
const invitationFor = 7 * day

const schema = [
  'CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, position INTEGER NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS done (id TEXT PRIMARY KEY)',
  // `number` grows per item and rows stay: a late write with an old number is always refused.
  'CREATE TABLE IF NOT EXISTS claims (item TEXT NOT NULL, number INTEGER NOT NULL, member TEXT NOT NULL, operation TEXT NOT NULL, state TEXT NOT NULL, ends_at INTEGER NOT NULL, pull_request INTEGER, PRIMARY KEY (item, number))',
  'CREATE TABLE IF NOT EXISTS members (id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, active INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS tokens (hash TEXT PRIMARY KEY, member TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS invitations (hash TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, invited_by TEXT NOT NULL, ends_at INTEGER NOT NULL)',
]

const Role = Schema.Literals(['maintainer', 'contributor'])
const Member = Schema.Struct({ id: Schema.String, name: Schema.String, role: Role })
export type Member = typeof Member.Type
const ClaimRow = Schema.Struct({
  number: Schema.Int,
  member: Schema.String,
  holder: Schema.String,
  operation: Schema.String,
  state: Schema.Literals(['taken', 'handed-in', 'ended']),
  ends_at: Schema.Int,
  pull_request: Schema.NullOr(Schema.Int),
})
const ItemRow = Schema.Struct({ id: Schema.String, position: Schema.Int, title: Schema.String, text: Schema.String })
const ListRow = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  text: Schema.String,
  done: Schema.Int,
  number: Schema.NullOr(Schema.Int),
  holder: Schema.NullOr(Schema.String),
  state: Schema.NullOr(Schema.String),
  ends_at: Schema.NullOr(Schema.Int),
  pull_request: Schema.NullOr(Schema.Int),
})
const InvitationRow = Schema.Struct({ name: Schema.String, role: Role, ends_at: Schema.Int })
const IdRow = Schema.Struct({ id: Schema.String })
const ValueRow = Schema.Struct({ value: Schema.String })
const CountRow = Schema.Struct({ count: Schema.Int })

type Command<K extends WorkCommand['_tag']> = Extract<WorkCommand, { readonly _tag: K }>
type ClaimKey = Pick<Command<'Extend'>, 'item' | 'epoch' | 'number'>

const refused = <R extends string>(reason: R) => ({ _tag: 'Refused' as const, reason })

export const makeStore = (sql: SqlStorage, freshEpoch: () => string) => {
  for (const statement of schema) sql.exec(statement)
  const rows = <A, I>(row: Schema.Codec<A, I>) => {
    const decode = Schema.decodeUnknownSync(Schema.Array(row))
    return (query: string, ...values: ReadonlyArray<string | number>) => decode(sql.exec(query, ...values).toArray())
  }
  const values = rows(ValueRow)
  const ids = rows(IdRow)
  const items = rows(ItemRow)
  const members = rows(Member)
  const claims = rows(ClaimRow)
  const listed = rows(ListRow)
  const invitations = rows(InvitationRow)
  const counts = rows(CountRow)

  const setMeta = (key: string, value: string) =>
    sql.exec('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, value)
  const meta = (key: string) => values('SELECT value FROM meta WHERE key = ?', key)[0]?.value
  if (meta('epoch') === undefined) setMeta('epoch', freshEpoch())
  const epoch = () => meta('epoch') ?? ''
  const version = () => Number(meta('version') ?? '0')
  const tag = () => `${epoch()}.${meta('change') ?? '0'}`
  const changed = () => setMeta('change', String(Number(meta('change') ?? '0') + 1))

  const currentClaim = (item: string) =>
    claims(
      'SELECT c.number, c.member, m.name AS holder, c.operation, c.state, c.ends_at, c.pull_request FROM claims c JOIN members m ON m.id = c.member WHERE c.item = ? ORDER BY c.number DESC LIMIT 1',
      item,
    )[0]
  const asClaim = (row: typeof ClaimRow.Type): Claim => ({
    number: row.number,
    holder: row.holder,
    state: row.state === 'handed-in' ? 'handed-in' : 'taken',
    endsAt: row.ends_at,
  })
  const isLive = (row: typeof ClaimRow.Type, now: number) => row.state !== 'ended' && row.ends_at > now

  /** Why nobody can work on it now, if so. */
  const closed = (item: string) => {
    if (ids('SELECT id FROM items WHERE id = ?', item).length === 0) return refused('not-listed')
    return ids('SELECT id FROM done WHERE id = ?', item).length > 0 ? refused('done') : undefined
  }
  /** The live claim a write names: same epoch, same number, not run out. Who may write is the caller's question. */
  const namedClaim = (key: ClaimKey, now: number) => {
    const row = currentClaim(key.item)
    return row !== undefined && key.epoch === epoch() && key.number === row.number && isLive(row, now) ? row : undefined
  }
  const update = (key: ClaimKey, row: typeof ClaimRow.Type, next: Pick<typeof ClaimRow.Type, 'state' | 'ends_at' | 'pull_request'>) => {
    sql.exec(
      'UPDATE claims SET state = ?, ends_at = ?, pull_request = ? WHERE item = ? AND number = ?',
      next.state,
      next.ends_at,
      next.pull_request,
      key.item,
      key.number,
    )
    changed()
    return { _tag: 'Granted' as const, epoch: epoch(), claim: asClaim({ ...row, ...next }) }
  }

  const replaceList = (replaces: number, apply: () => boolean): WorkResults['Publish'] => {
    const current = version()
    if (replaces !== current) return { _tag: 'Moved', version: current }
    if (!apply()) return { _tag: 'Published', version: current }
    setMeta('version', String(current + 1))
    changed()
    return { _tag: 'Published', version: current + 1 }
  }

  return {
    tag,

    /** The active member a token hash belongs to. */
    memberOf: (hash: string) =>
      members('SELECT m.id, m.name, m.role FROM tokens t JOIN members m ON m.id = t.member WHERE t.hash = ? AND m.active = 1', hash)[0],

    list: (now: number) => ({
      _tag: 'List' as const,
      tag: tag(),
      version: version(),
      epoch: epoch(),
      now,
      items: listed(
        `SELECT i.id, i.title, i.text, EXISTS (SELECT 1 FROM done d WHERE d.id = i.id) AS done, c.number, m.name AS holder, c.state, c.ends_at,
           (SELECT p.pull_request FROM claims p WHERE p.item = i.id AND p.pull_request IS NOT NULL ORDER BY p.number DESC LIMIT 1) AS pull_request
         FROM items i
         LEFT JOIN claims c ON c.item = i.id AND c.number = (SELECT MAX(number) FROM claims WHERE item = i.id)
         LEFT JOIN members m ON m.id = c.member
         ORDER BY i.position`,
      ).map((row): ListedItem => ({
        id: row.id,
        title: row.title,
        text: row.text,
        done: row.done === 1,
        claim:
          row.number !== null && row.holder !== null && row.ends_at !== null && row.ends_at > now && (row.state === 'taken' || row.state === 'handed-in')
            ? { number: row.number, holder: row.holder, state: row.state, endsAt: row.ends_at }
            : null,
        pullRequest: row.pull_request,
      })),
    }),

    /** Writes only the rows that differ: the free plan counts written rows, and most publishes change a few items. */
    publish: (command: Command<'Publish'>) =>
      replaceList(command.replaces, () => {
        const old = new Map(items('SELECT id, position, title, text FROM items').map(row => [row.id, row]))
        // An id that comes twice keeps its last line: written twice, it would look changed in every publish.
        const next = [...new Map(command.items.map(item => [item.id, item])).values()]
        let written = 0
        for (const [position, item] of next.entries()) {
          const before = old.get(item.id)
          old.delete(item.id)
          if (before?.position === position && before.title === item.title && before.text === item.text) continue
          written += 1
          sql.exec(
            'INSERT INTO items (id, position, title, text) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET position = excluded.position, title = excluded.title, text = excluded.text',
            item.id,
            position,
            item.title,
            item.text,
          )
        }
        for (const id of old.keys()) sql.exec('DELETE FROM items WHERE id = ?', id)
        return written + old.size > 0
      }),

    publishDone: (command: Command<'PublishDone'>) =>
      replaceList(command.replaces, () => {
        const old = new Set(ids('SELECT id FROM done').map(row => row.id))
        const next = new Set(command.ids)
        const added = [...next].filter(id => !old.has(id))
        const reopened = [...old].filter(id => !next.has(id))
        for (const id of added) sql.exec('INSERT INTO done (id) VALUES (?)', id)
        for (const id of reopened) sql.exec('DELETE FROM done WHERE id = ?', id)
        return added.length + reopened.length > 0
      }),

    take: (member: Member, command: Command<'Take'>, now: number): WorkResults['Take'] => {
      const current = currentClaim(command.item)
      if (current !== undefined && isLive(current, now))
        return current.member === member.id && current.operation === command.operation
          ? { _tag: 'Granted', epoch: epoch(), claim: asClaim(current) }
          : { _tag: 'Held', claim: asClaim(current) }
      // A retry that arrives after its claim ended must not take the item again.
      const spent = counts(
        'SELECT COUNT(*) AS count FROM claims WHERE item = ? AND member = ? AND operation = ?',
        command.item,
        member.id,
        command.operation,
      )[0]
      if (spent !== undefined && spent.count > 0) return refused('claim-ended')
      const no = closed(command.item)
      if (no !== undefined) return no
      const claim = { number: (current?.number ?? 0) + 1, holder: member.name, state: 'taken' as const, endsAt: now + takenFor }
      sql.exec(
        "INSERT INTO claims (item, number, member, operation, state, ends_at) VALUES (?, ?, ?, ?, 'taken', ?)",
        command.item,
        claim.number,
        member.id,
        command.operation,
        claim.endsAt,
      )
      changed()
      return { _tag: 'Granted', epoch: epoch(), claim }
    },

    /** The holder extends the work; once it is handed in only a maintainer does, whose answer it waits for. */
    extend: (member: Member, command: Command<'Extend'>, now: number): WorkResults['Extend'] => {
      const row = namedClaim(command, now)
      const allowed = row !== undefined && (row.state === 'handed-in' ? member.role === 'maintainer' : row.member === member.id)
      if (!allowed) return refused('claim-ended')
      return (
        closed(command.item) ??
        update(command, row, { state: row.state, ends_at: now + (row.state === 'handed-in' ? handedInFor : takenFor), pull_request: row.pull_request })
      )
    },

    handIn: (member: Member, command: Command<'HandIn'>, now: number): WorkResults['HandIn'] => {
      const row = namedClaim(command, now)
      if (row === undefined || row.member !== member.id) return refused('claim-ended')
      const no = closed(command.item)
      if (no !== undefined) return no
      // The same link again is a retry: it must not move the deadline.
      if (row.state === 'handed-in' && row.pull_request === command.pullRequest) return { _tag: 'Granted', epoch: epoch(), claim: asClaim(row) }
      const deadline = row.state === 'handed-in' ? row.ends_at : now + handedInFor
      return update(command, row, { state: 'handed-in', ends_at: deadline, pull_request: command.pullRequest })
    },

    giveBack: (member: Member, command: Command<'GiveBack'>, now: number): WorkResults['GiveBack'] => {
      const row = namedClaim(command, now)
      if (row === undefined || row.member !== member.id) return refused('claim-ended')
      update(command, row, { state: 'ended', ends_at: now, pull_request: row.pull_request })
      return { _tag: 'GivenBack' }
    },

    /** An active person's name gives one more token, for another computer. */
    invite: (member: Member, command: Command<'Invite'>, fresh: { readonly secret: string; readonly hash: string }, now: number): WorkResults['Invite'] => {
      const known = members('SELECT id, name, role FROM members WHERE name = ? AND active = 1', command.name)[0]
      if (known !== undefined && known.role !== command.role) return refused('other-role')
      const endsAt = now + invitationFor
      sql.exec('DELETE FROM invitations WHERE ends_at <= ?', now)
      sql.exec(
        'INSERT INTO invitations (hash, name, role, invited_by, ends_at) VALUES (?, ?, ?, ?, ?)',
        fresh.hash,
        command.name,
        command.role,
        member.id,
        endsAt,
      )
      return { _tag: 'Invited', invitation: fresh.secret, endsAt }
    },

    /** Swaps an invitation for a token, once. The host's setup code works only while nobody has joined. */
    join: (
      invitation: { readonly hash: string; readonly setup: string | undefined },
      fresh: { readonly secret: string; readonly hash: string; readonly member: string },
      now: number,
    ): WorkResults['Join'] | undefined => {
      const nobody = members('SELECT id, name, role FROM members LIMIT 1').length === 0
      const found =
        nobody && invitation.hash === invitation.setup
          ? { name: 'maintainer', role: 'maintainer' as const, ends_at: now + 1 }
          : invitations('SELECT name, role, ends_at FROM invitations WHERE hash = ?', invitation.hash)[0]
      if (found === undefined || found.ends_at <= now) return undefined
      sql.exec('DELETE FROM invitations WHERE hash = ?', invitation.hash)
      const known = members('SELECT id, name, role FROM members WHERE name = ? AND active = 1', found.name)[0]
      // Two open invitations of one name may differ in role: the first one used decides.
      if (known !== undefined && known.role !== found.role) return undefined
      if (known === undefined) sql.exec('INSERT INTO members (id, name, role, active) VALUES (?, ?, ?, 1)', fresh.member, found.name, found.role)
      sql.exec('INSERT INTO tokens (hash, member) VALUES (?, ?)', fresh.hash, known?.id ?? fresh.member)
      return { _tag: 'Joined', token: fresh.secret, name: found.name, role: found.role }
    },

    /** Ends everything the person has at once: tokens, claims, and the open invitations for them or by them. */
    remove: (command: Command<'Remove'>, now: number): WorkResults['Remove'] => {
      const gone = members('SELECT id, name, role FROM members WHERE name = ? AND active = 1', command.name)[0]
      sql.exec('DELETE FROM invitations WHERE name = ?', command.name)
      if (gone === undefined) return refused('not-a-member')
      const others = members("SELECT id, name, role FROM members WHERE role = 'maintainer' AND active = 1 AND id <> ?", gone.id)
      if (others.length === 0) return refused('last-maintainer')
      sql.exec('UPDATE members SET active = 0 WHERE id = ?', gone.id)
      sql.exec('DELETE FROM tokens WHERE member = ?', gone.id)
      sql.exec('DELETE FROM invitations WHERE invited_by = ?', gone.id)
      const live = counts("SELECT COUNT(*) AS count FROM claims WHERE member = ? AND state <> 'ended' AND ends_at > ?", gone.id, now)[0]?.count ?? 0
      sql.exec("UPDATE claims SET state = 'ended', ends_at = ? WHERE member = ? AND state <> 'ended' AND ends_at > ?", now, gone.id, now)
      changed()
      return { _tag: 'Removed', claimsEnded: live }
    },
  }
}
