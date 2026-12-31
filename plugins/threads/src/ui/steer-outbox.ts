import { Intent } from '@notrecode/web-plugin/client'
import { outbox } from '@notrecode/web-plugin/outbox'
import { Schema } from 'effect'
import type { SteerInput } from './thread-view-part.ts'

interface Owner {
  readonly person: string
  readonly threadId: string
  readonly runId: string
}

interface Receipt {
  readonly thread: string
  readonly author: { readonly id: string }
  readonly correlationId: string | null
}

const scope = ({ person, threadId, runId }: Owner) => JSON.stringify([person, threadId, runId])

/** Pass the command schema at setup so persistence and dispatch decode the same attachments and draft claims. */
export const makeSteerOutbox = (input: typeof SteerInput) => {
  const body = Schema.Struct({ input, order: Schema.Int, state: Schema.Literals(['sending', 'waiting']) })
  const store = outbox('steer', body)

  /** Persist before dispatch. The caller must use the returned input, including its original or newly assigned key. */
  const keep = (person: string, entry: typeof body.Type, at: number) => {
    const steer = entry.input
    const id = steer.correlationId || Intent.fresh()
    const saved = { ...entry, input: { ...steer, correlationId: id } }
    const kept = person !== '' && steer.threadId !== '' && store.put(scope({ ...steer, person }), { id, person, at, body: saved })
    return { ...saved, kept }
  }

  /** Read-only recovery, including presses waiting for a turn id. Neither state authorizes another send. */
  const read = (owner: Owner) =>
    store
      .read(scope(owner))
      .filter(
        row =>
          row.person === owner.person &&
          row.body.input.threadId === owner.threadId &&
          row.body.input.runId === owner.runId &&
          row.id === row.body.input.correlationId,
      )
      .map(row => ({ ...row.body, at: row.at }))
      .sort((a, b) => a.order - b.order || a.at - b.at)

  /** Only positive evidence from messages.list settles a press. Missing pages and lost replies leave it intact. */
  const reconcile = (owner: Owner, messages: ReadonlyArray<Receipt>) => {
    const confirmed = new Set(
      messages.filter(message => message.thread === owner.threadId && message.author.id === owner.person).map(message => message.correlationId),
    )
    const resolved = read(owner).filter(entry => entry.state === 'sending' && confirmed.has(entry.input.correlationId))
    for (const entry of resolved) store.drop(scope(owner), entry.input.correlationId)
    return resolved
  }

  /** A waiting press can predate the run id. Keep its assigned copy before retiring the unassigned one. */
  const started = (owner: Owner, correlationId: string, runId: string) => {
    if (runId === '' || (owner.runId !== '' && owner.runId !== runId)) return undefined
    const waiting = read(owner).find(entry => entry.state === 'waiting' && entry.input.correlationId === correlationId)
    if (waiting === undefined) return undefined
    const saved = keep(owner.person, { input: { ...waiting.input, runId }, order: waiting.order, state: 'sending' }, waiting.at)
    if (saved.kept && owner.runId === '') store.drop(scope(owner), correlationId)
    return saved
  }

  return { keep, read, reconcile, started }
}
