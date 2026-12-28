import { Effect } from 'effect'

/** A resumed step needs only its prompt and result boundaries. A gap may return the next message instead. */
export const missingJournalMessages = <E, R>(
  seqs: ReadonlyArray<number | null | undefined>,
  read: (query: { cursor: number; order: 'asc'; limit: 1 }) => Effect.Effect<{ readonly messages: ReadonlyArray<{ readonly seq: number }> }, E, R>,
) =>
  Effect.forEach(
    seqs.filter((seq): seq is number => seq !== null && seq !== undefined && seq > 0),
    seq => Effect.map(read({ cursor: seq - 1, order: 'asc', limit: 1 }), page => (page.messages[0]?.seq === seq ? [] : [seq])),
    { concurrency: 2 },
  ).pipe(Effect.map(results => results.flat()))
