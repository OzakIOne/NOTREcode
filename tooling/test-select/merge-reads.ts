import { Schema } from 'effect'

const TraceFields = {
  read: Schema.Array(Schema.String),
  listed: Schema.Array(Schema.String),
  walked: Schema.optionalKey(Schema.Array(Schema.String)),
  probed: Schema.Array(Schema.String),
}
const ReadsFile = Schema.Struct({
  version: Schema.Literal(1),
  files: Schema.Record(Schema.String, Schema.Struct({ ...TraceFields, complete: Schema.optionalKey(Schema.Boolean) })),
})
type ReadsFile = typeof ReadsFile.Type
/** One file's trace as its run wrote it (`tooling/vitest/trace-reads.ts`). */
const OwnTrace = Schema.Struct({
  file: Schema.String,
  ...TraceFields,
  spawned: Schema.optionalKey(Schema.Boolean),
  addons: Schema.optionalKey(Schema.Boolean),
})

/** What the unit files of a run read, folded into the map beside their rows (`merge-record.ts`). */
export class MergeReads {
  static readonly decode = Schema.decodeUnknownOption(Schema.fromJsonString(ReadsFile))
  static readonly decodeOwn = Schema.decodeUnknownOption(Schema.fromJsonString(OwnTrace))

  /**
   * The unit rows whose traces the map wants from a run: the taken ones, and each known row the map has no trace for. The
   * selector runs such a file on every gate, and nothing but a later run can say what it reads (2026-12-24: 32 files whose
   * rows were folded before their reads were).
   */
  static readonly wanted = (input: {
    readonly into: ReadsFile
    readonly ran: ReadonlyArray<string>
    readonly rows: ReadonlySet<string>
    readonly taken: ReadonlyArray<string>
  }): ReadonlyArray<string> => [
    ...input.taken,
    ...input.ran.flatMap(file =>
      input.rows.has(file) && input.into.files[file] === undefined && !input.taken.includes(`unit:${file}`) ? [`unit:${file}`] : [],
    ),
  ]

  /**
   * `into` with the traces of the taken unit rows. A file both know keeps what either saw, as its row keeps the modules of
   * both. It is complete only when both are: the selection trusts a complete trace over the modules, and a line that is
   * refused may have dropped the child process main's version still starts.
   */
  static readonly merge = (input: { readonly into: ReadsFile; readonly from: ReadsFile['files']; readonly taken: ReadonlyArray<string> }): ReadsFile => {
    const files = { ...input.into.files }
    for (const id of input.taken) {
      if (!id.startsWith('unit:')) continue
      const file = id.slice('unit:'.length)
      const trace = input.from[file]
      // An older trace cannot cover new dependencies. Leave the row untraced until a run supplies its reads.
      if (trace === undefined) delete files[file]
      else files[file] = MergeReads.united(input.into.files[file], trace)
    }

    return { ...input.into, files }
  }

  static readonly united = (known: ReadsFile['files'][string] | undefined, trace: ReadsFile['files'][string]): ReadsFile['files'][string] => {
    if (known === undefined) return trace
    const both = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) => [...new Set([...left, ...right])]

    return {
      ...trace,
      read: both(known.read, trace.read),
      listed: both(known.listed, trace.listed),
      // A trace without `walked` walked every folder it listed.
      walked: both(known.walked ?? known.listed, trace.walked ?? trace.listed),
      probed: both(known.probed, trace.probed),
      complete: known.complete === true && trace.complete === true,
    }
  }

  /** The per-file traces of a run, in `reads.json`'s form; a failed file may have stopped before a read it would have made. */
  static readonly own = (input: { readonly traces: ReadonlyArray<typeof OwnTrace.Type>; readonly failed: ReadonlySet<string> }): ReadsFile['files'] =>
    Object.fromEntries(
      input.traces.map(({ file, spawned, addons, ...trace }) => [
        file,
        { ...trace, complete: spawned === false && addons === false && !input.failed.has(file) },
      ]),
    )
}
