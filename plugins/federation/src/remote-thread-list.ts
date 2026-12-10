import { ThreadPages, type ThreadRow } from '@maocode/threads/page-merge'

/**
 * What one thread the peer holds through a capability looks like: matching it against a search, merging it into a
 * snapshot, and reading what a re-read changed. Pure, no Effect: `plugin.ts` fetches and caches the rows.
 */
export class SharedThread {
  /**
   * One line around the first match, with ellipses where it was cut: the same shape the local index's snippet has, so a
   * remote hit reads like a local one in a CLI or a palette row.
   */
  static snippet(options: { readonly text: string; readonly needle: string; readonly maxLength?: number }) {
    const maxLength = options.maxLength ?? 160
    const text = options.text.replace(/\s+/g, ' ').trim()
    const index = text.toLowerCase().indexOf(options.needle)
    if (index < 0) return text.length <= maxLength ? text : `${text.slice(0, maxLength)}…`
    const start = index > 60 ? index - 60 : 0
    const window = text.slice(start, start + maxLength)
    return `${start > 0 ? '…' : ''}${window}${start + maxLength < text.length ? '…' : ''}`
  }

  /**
   * A shared thread against a query: the owner's index is its own, so the match runs here over the title and the text of
   * the messages `messages.list` just returned. `undefined` when nothing contains the query; `matches` counts the entries
   * that matched, as the local index does.
   */
  static match(options: { readonly title: string; readonly messages: ReadonlyArray<string>; readonly query: string }) {
    const needle = options.query.toLowerCase()
    const matched = options.messages.filter(message => message.toLowerCase().includes(needle))
    const inTitle = options.title.toLowerCase().includes(needle)
    if (!inTitle && matched.length === 0) return undefined
    return {
      // The message first: a hit is usually about what was said, and the title is already in the row.
      snippet: SharedThread.snippet({ text: matched[0] ?? options.title, needle }),
      matches: matched.length + (inTitle ? 1 : 0),
    }
  }

  /** The snapshot a watch starts on: the local rows plus the held remote ones, newest first, archived hidden unless asked. */
  static snapshot<T extends ThreadRow>(options: {
    readonly local: ReadonlyArray<T>
    readonly remote: ReadonlyArray<T>
    readonly includeArchived: boolean
  }): ReadonlyArray<T> {
    return [...options.local, ...options.remote.filter(row => options.includeArchived || row.archivedAt === null)].sort(ThreadPages.newestFirst)
  }

  /**
   * What one re-read of the shared threads changed for a watcher: the rows whose `updatedAt` is new since the last event
   * it published, and the ids that are gone (the capability was revoked, or the owner archived the thread).
   */
  static diff<T extends ThreadRow>(previous: ReadonlyMap<string, number>, next: ReadonlyArray<T>) {
    return {
      upserted: next.filter(row => previous.get(row.id) !== row.updatedAt),
      removed: [...previous.keys()].filter(id => !next.some(row => row.id === id)),
    }
  }
}
