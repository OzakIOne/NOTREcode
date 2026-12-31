import { Option, Queue, Schema, Stream } from 'effect'

/**
 * What this browser has not seen the server hold yet: a message pressed into the queue, an annotation being saved. An
 * entry is written in the same update as the press and stays until its owner drops it, so a slow server, a lost answer
 * or a reload in between leaves it on screen (owner 2026-12-24: queued messages "dont appear anywhere").
 *
 * One storage item per entry: two tabs that write at once never lose each other's. The id is made in the page and goes
 * with the call, so whoever sends an entry again (this page after a reload, another tab) is answered the first one. When
 * to drop, and whether an edited entry may be sent twice, is the owner's rule, not the store's.
 */
export interface OutboxEntry<Body> {
  readonly id: string
  /** Who wrote it, `''` while the page does not know yet: only that person's page sends it. */
  readonly person: string
  /** When it was written (ms since the epoch). */
  readonly at: number
  readonly body: Body
}

export interface Outbox<Body> {
  /** A scope's entries, oldest first; one that no longer decodes is left out. */
  readonly read: (scope: string) => ReadonlyArray<OutboxEntry<Body>>
  /** Writes an entry, in place of the one with its id. False when this browser did not keep it (storage refused or full). */
  readonly put: (scope: string, entry: OutboxEntry<Body>) => boolean
  readonly drop: (scope: string, id: string) => void
  /** Every entry of every scope this browser (or with `keep: 'tab'`, this tab) holds; for a count before a sign-out. */
  readonly readAll: () => ReadonlyArray<OutboxEntry<Body>>
  /** Drops every entry of every scope: the person signed out. */
  readonly dropAll: () => void
  /** One element each time another tab wrote or dropped an entry of the scope; never with `keep: 'tab'`. */
  readonly changes: (scope: string) => Stream.Stream<void>
}

const prefix = 'notrecode.outbox.'

/**
 * The entries of one `kind` (`queue`, `annotations`), each body as `schema` says. `keep: 'browser'` (the default) outlives
 * the tab and every tab reads it; `'tab'` survives a reload only, for an entry that can change after its press: no other
 * open tab can then send an older version of it over a newer one.
 */
export const outbox = <S extends Schema.Codec<unknown, unknown>>(
  kind: string,
  schema: S,
  options?: { readonly keep?: 'browser' | 'tab' },
): Outbox<S['Type']> => {
  // Read inside each call's `try`: a browser that refuses storage throws on the property itself.
  const store = () => (options?.keep === 'tab' ? globalThis.sessionStorage : globalThis.localStorage)
  // The body has its own codec: inside the struct, a generic body leaves the entry's other fields without a type.
  const Entry = Schema.fromJsonString(Schema.Struct({ id: Schema.String, person: Schema.String, at: Schema.Number, body: Schema.Unknown }))
  const decodeEntry = Schema.decodeUnknownOption(Entry)
  const decodeBody = Schema.decodeUnknownOption(schema)
  const decode = (stored: string | null): Option.Option<OutboxEntry<S['Type']>> =>
    Option.flatMap(decodeEntry(stored), entry => Option.map(decodeBody(entry.body), body => ({ ...entry, body })))
  const encodeEntry = Schema.encodeSync(Entry)
  const encodeBody = Schema.encodeSync(schema)
  const encode = (entry: OutboxEntry<S['Type']>) => encodeEntry({ ...entry, body: encodeBody(entry.body) })
  const ofKind = `${prefix}${kind}/`
  const keysOfKind = (storage: Storage) =>
    Array.from({ length: storage.length }, (_, index) => storage.key(index)).filter((key): key is string => key?.startsWith(ofKind) === true)
  const under = (scope: string) => `${prefix}${kind}/${encodeURIComponent(scope)}/`
  const keyOf = (scope: string, id: string) => `${under(scope)}${encodeURIComponent(id)}`

  return {
    read: scope => {
      try {
        const storage = store()
        return Array.from({ length: storage.length }, (_, index) => storage.key(index))
          .flatMap(key => (key?.startsWith(under(scope)) === true ? Option.toArray(decode(storage.getItem(key))) : []))
          .sort((left, right) => left.at - right.at)
      } catch {
        return []
      }
    },
    put: (scope, entry) => {
      try {
        store().setItem(keyOf(scope, entry.id), encode(entry))
        return true
      } catch {
        return false
      }
    },
    drop: (scope, id) => {
      try {
        store().removeItem(keyOf(scope, id))
      } catch {
        // A browser that refuses storage kept nothing to drop.
      }
    },
    readAll: () => {
      try {
        const storage = store()
        return keysOfKind(storage)
          .flatMap(key => Option.toArray(decode(storage.getItem(key))))
          .sort((left, right) => left.at - right.at)
      } catch {
        return []
      }
    },
    dropAll: () => {
      try {
        const storage = store()
        for (const key of keysOfKind(storage)) storage.removeItem(key)
      } catch {
        // A browser that refuses storage kept nothing to drop.
      }
    },
    changes: scope =>
      Stream.callback<void>(queue =>
        Stream.fromEventListener<StorageEvent>(globalThis.window, 'storage').pipe(
          Stream.filter(event => event.key === null || event.key.startsWith(under(scope))),
          Stream.runForEach(() => Queue.offer(queue, undefined)),
        ),
      ),
  }
}
