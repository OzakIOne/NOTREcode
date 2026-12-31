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

type Reader = Pick<Owner, 'person' | 'threadId'>
const scope = ({ person, threadId }: Reader) => JSON.stringify([person, threadId])
const key = (runId: string, correlationId: string) => JSON.stringify([runId, correlationId])

/** Pass the command schema at setup so persistence and dispatch decode the same attachments and draft claims. */
export const makeSteerOutbox = (input: typeof SteerInput) => {
  const body = Schema.Struct({ input, order: Schema.Int, state: Schema.Literals(['sending', 'waiting']) })
  const store = outbox('steer', body)

  /** Persist before dispatch. The caller must use the returned input, including its original or newly assigned key. */
  const keep = (person: string, entry: typeof body.Type, at: number) => {
    const steer = entry.input
    const id = steer.correlationId || Intent.fresh()
    const saved = { ...entry, input: { ...steer, correlationId: id } }
    const kept =
      person !== '' && steer.threadId !== '' && store.put(scope({ ...steer, person }), { id: key(steer.runId, id), person, at, body: saved })
    return { ...saved, kept }
  }

  /** Read-only recovery, including presses waiting for a turn id. Neither state authorizes another send. */
  const recover = (owner: Reader) =>
    store
      .read(scope(owner))
      .filter(
        row =>
          row.person === owner.person &&
          row.body.input.threadId === owner.threadId &&
          row.id === key(row.body.input.runId, row.body.input.correlationId),
      )
      .map(row => ({ ...row.body, at: row.at }))
      .sort((a, b) => a.order - b.order || a.at - b.at)

  const read = (owner: Owner) => recover(owner).filter(entry => entry.input.runId === owner.runId)
  const drop = (owner: Owner, correlationId: string) => store.drop(scope(owner), key(owner.runId, correlationId))

  /** Only positive evidence from messages.list settles a press. Missing pages and lost replies leave it intact. */
  const receipts = (owner: Reader, messages: ReadonlyArray<Receipt>) => {
    const confirmed = new Set(messages.filter(message => message.thread === owner.threadId && message.author.id === owner.person).map(m => m.correlationId))
    return (steer: typeof input.Type) => {
      if (steer.threadId !== owner.threadId || steer.correlationId === '' || !confirmed.delete(steer.correlationId)) return false
      drop({ ...owner, runId: steer.runId }, steer.correlationId)
      return true
    }
  }

  const reconcile = (owner: Owner, messages: ReadonlyArray<Receipt>) => {
    const arrived = receipts(owner, messages)
    return read(owner).filter(entry => entry.state === 'sending' && arrived(entry.input))
  }

  /** A waiting press can predate the run id. Keep its assigned copy before retiring the unassigned one. */
  const started = (owner: Owner, correlationId: string, runId: string) => {
    if (runId === '' || (owner.runId !== '' && owner.runId !== runId)) return undefined
    const waiting = read(owner).find(entry => entry.state === 'waiting' && entry.input.correlationId === correlationId)
    if (waiting === undefined) return undefined
    const saved = keep(owner.person, { input: { ...waiting.input, runId }, order: waiting.order, state: 'sending' }, waiting.at)
    if (saved.kept && owner.runId === '') drop(owner, correlationId)
    return saved
  }

  return { body, keep, read, recover, receipts, reconcile, started, drop }
}
