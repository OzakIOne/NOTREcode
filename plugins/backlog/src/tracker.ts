/**
 * What an item mirrored from a tracker really sends back (`plugins/backlog/src/tracker-import.ts`, `plans/work/backlog-versions.md`):
 * a restore keeps our text, but a column that crosses the tracker's own state is pushed at the next sync. One place names
 * the tracker and says what that push will be, so the words beside Restore and `backlog.restore`'s own preview
 * cannot come to different words. Pure: the island reads it as well as the service.
 */

/** The tracker an item is mirrored from, as its page holds it (`backlog.get`'s `tracker`, and the item's `external`). */
interface Mirror {
  readonly tracker: { readonly name: string; readonly push: boolean }
  readonly external: { readonly key: string; readonly state: 'open' | 'closed' | 'missing' } | null
}

/** The word a person knows a tracker by: its configured kind, spelled as the screens spell it. */
const kindName = (kind: string) => (kind === 'github' ? 'GitHub' : kind === 'linear' ? 'Linear' : kind)

/**
 * What the next sync sends because the item would read `status`, in one sentence, or `null` when it sends nothing: only a
 * column that crosses the tracker's own state, and only where the source pushes (`tracker-import.ts`, `disagreedState`). A flagged
 * disagreement does not hold it back — a restore moves the item through `moveNow`, which clears the flag, so the sync
 * sends the column the person put back.
 */
const pushSentence = (options: Mirror & { readonly status: string; readonly closed: boolean }): string | null => {
  const external = options.external
  if (external === null || external.state === 'missing') return null
  if (!options.tracker.push) return null
  if (options.closed === (external.state === 'closed')) return null

  return `${options.closed ? 'closes' : 'reopens'} ${external.key} on ${options.tracker.name} at the next sync`
}

/**
 * The tracker words, grouped in one class (the repository's `no-export-bag` rule): the service that answers a restore's
 * preview and the island that says it beside the button import one thing.
 */
export class TrackerWords {
  /** The word a person knows a tracker by: its configured kind, spelled as the screens spell it. */
  static readonly of = kindName
  static readonly pushSentence = pushSentence
}
