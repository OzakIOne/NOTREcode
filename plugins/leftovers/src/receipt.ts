import type { Leftover, LeftoverAction, LeftoverPreview, PreviewItem } from './contracts.ts'
import { CleanupPlan } from './plan.ts'
import { Reasons } from './reason.ts'

/**
 * The receipt over rows already at hand, and the judgement behind it. The panel builds one from the rows it shows, so this
 * module loads neither files nor the content hash: every web view would load them with it.
 */

/** The facts a token covers: nothing a scan may change without the receipt changing too. */
const stableFacts = (item: Leftover) =>
  [
    item.id,
    item.path ?? '',
    item.removable ? 'r' : 'k',
    Reasons.of(item).join('+'),
    String(item.commits ?? 0),
    String(item.ignoredFiles ?? 0),
    String(item.sizeBytes ?? -1),
    item.detail ?? '',
    item.blocker ?? '',
  ].join(':')

/** One row's part of the token. */
const segmentOf = (item: Leftover, outcome: PreviewItem['outcome']) => `${item.id}:${stableFacts(item)}:${outcome}`

/** One receipt over a selection, by action, from the list as it is now. Its token is the facts themselves; `Actions.receiptOf` shortens it. */
const receiptOf = (input: {
  readonly action: LeftoverAction
  readonly ids: ReadonlyArray<string>
  readonly items: ReadonlyArray<Leftover>
  /** What each kind reported, so a copy under an owner that is off says which plugin to enable. */
  readonly kinds?: ReadonlyArray<{ readonly kind: string; readonly state: string }> | undefined
  /** The person's home, written `~` in the notes. */
  readonly userHome?: string | undefined
}): LeftoverPreview => {
  const byId = new Map(input.items.map(item => [item.id, item]))
  const planned: Array<{ item: Leftover; outcome: PreviewItem['outcome']; note: string | null }> = []
  for (const id of input.ids) {
    const item = byId.get(id)
    if (item === undefined) {
      planned.push({
        item: gone(id),
        outcome: 'skipped',
        note:
          input.kinds?.find(report => report.kind === id.slice(0, id.indexOf(':')))?.state === 'unavailable'
            ? `Enable the plugin that owns ${id.slice(0, id.indexOf(':'))} leftovers, or drop it from leftovers.kinds.`
            : 'Not a current leftover: run leftovers.list again.',
      })
      continue
    }
    planned.push({ item, ...judgeOf(input.action, item, input.userHome) })
  }
  const will = planned.filter(entry => entry.outcome === 'will')
  const blocked = planned.filter(entry => entry.outcome === 'blocked')
  const skipped = planned.filter(entry => entry.outcome === 'skipped')
  const bytes =
    input.action === 'remove' || input.action === 'rescue'
      ? will.reduce<number | null>(
          (sum, entry) => (entry.item.sizeBytes === null || entry.item.sizeBytes === undefined ? sum : (sum ?? 0) + entry.item.sizeBytes),
          null,
        )
      : null
  return {
    action: input.action,
    steps: [input.action],
    items: planned.map(entry => ({
      id: entry.item.id,
      title: entry.item.title,
      path: entry.item.path ?? null,
      outcome: entry.outcome,
      commits: entry.item.commits ?? 0,
      files: entry.item.ignoredFiles ?? 0,
      bytes: entry.item.sizeBytes ?? null,
      note: entry.note,
    })),
    bytes,
    counts: { will: will.length, blocked: blocked.length, skipped: skipped.length },
    token: planned.map(entry => segmentOf(entry.item, entry.outcome)).join('|'),
    blocked: will.length === 0 ? (blocked[0]?.note ?? null) : null,
  }
}

/** One row's answer to an action: whether it will act, and why not. */
interface Judgement {
  readonly outcome: PreviewItem['outcome']
  readonly note: string | null
}

/** An id the list no longer holds: a row the receipt names and never asks the owner about again. */
const gone = (id: string): Leftover => ({
  id,
  kind: id.slice(0, id.indexOf(':')),
  title: id,
  detail: 'No longer listed.',
  since: null,
  removable: false,
  blocker: null,
  owner: null,
  ownerGone: false,
})

/** Whether one action can act on one leftover now, and why not: the one place every write re-checks it. */
const judgeOf = (action: LeftoverAction, item: Leftover, userHome?: string): Judgement => {
  const reasons = Reasons.of(item)
  const commits = item.commits ?? 0
  const files = item.ignoredFiles ?? 0
  const inUse = item.inUse ?? null
  const held = inUse === null ? null : `a session is using it (${inUse.by}${inUse.pid === null ? '' : ` ${inUse.pid}`})`
  switch (action) {
    case 'land':
      if (reasons.includes('unreadable')) return { outcome: 'blocked', note: item.blocker ?? 'Its owner could not read it: read it again first.' }
      if (commits === 0) return { outcome: 'blocked', note: 'It holds no commit to land.' }
      if (held !== null) return { outcome: 'blocked', note: `${held}: land when the turn stops.` }
      return { outcome: 'will', note: null }
    case 'abandon':
      if (reasons.includes('unreadable')) return { outcome: 'blocked', note: item.blocker ?? 'Its owner could not read it: read it again first.' }
      if (commits === 0) return { outcome: 'blocked', note: 'It holds no commit to abandon.' }
      if (held !== null) return { outcome: 'blocked', note: `${held}: abandon when the turn stops.` }
      return { outcome: 'will', note: null }
    case 'rescue':
      if (files === 0) return { outcome: 'blocked', note: 'It holds no ignored file to save.' }
      if (item.path === null || item.path === undefined) return { outcome: 'blocked', note: 'Its folder is already gone.' }
      return { outcome: 'will', note: item.brief ?? null }
    case 'remove':
      if (held !== null) return { outcome: 'blocked', note: `${held}: remove it when the turn stops.` }
      if (reasons.includes('unlanded')) return { outcome: 'blocked', note: `It holds ${commits} commit(s) nothing durable keeps: land or abandon them first.` }
      if (reasons.includes('ignored-files')) return { outcome: 'blocked', note: `It holds ${files} ignored file(s): save them first.` }
      if (reasons.includes('pictures')) return { outcome: 'blocked', note: item.blocker ?? 'It holds files to look at: look at them, then delete it yourself.' }
      if (reasons.includes('unreadable')) return { outcome: 'blocked', note: item.blocker ?? 'Its owner could not read it: remove it after reading it again.' }
      return { outcome: 'will', note: CleanupPlan.savedOf(item, userHome) }
  }
}

/** What the panel and the server's writes share. */
export class Receipts {
  static readonly of = receiptOf
  static readonly judgeOf = judgeOf
  static readonly segmentOf = segmentOf
}
