import type { AnyOperation } from '@notrecode/kernel/operation'
import { Effect, Schema } from 'effect'
import { plainFingerprintVersion } from './protocol.ts'

/**
 * Operation contracts as JSON Schema with a fingerprint (ported from `poc/interop`, moved here from
 * `@notrecode/language-host/manifest`, which re-exports it): the compatibility key `operations.contracts` serves and the
 * transport handshake compares. Browser-safe: Effect Schema and SHA-256 only.
 */
export const OperationContract = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(['query', 'mutation', 'stream', 'subscription']),
  description: Schema.optionalKey(Schema.String),
  /** Hash of the wire contract without its help texts: changes iff a peer or a plugin in another language must re-check compatibility. */
  fingerprint: Schema.String,
  /** Self-contained JSON Schema (draft 2020-12) resources: `$defs` resolve against each document's root. */
  input: Schema.JsonObject,
  output: Schema.JsonObject,
  error: Schema.optionalKey(Schema.JsonObject),
  /** What makes a write safe to send again after a lost connection: doing it twice is doing it once, or it carries a key. */
  repeats: Schema.optionalKey(Schema.Literals(['idempotent', 'keyed'])),
})
export type OperationContract = typeof OperationContract.Type

/** The manifest as a Schema, so it crosses every channel as the output of `operations.contracts`. */
export const ContractManifestSchema = Schema.Struct({
  manifestVersion: Schema.Literal(1),
  /** Payloads are the canonical JSON form of each Effect Schema (`Schema.toCodecJson`), which these JSON Schemas describe. */
  encoding: Schema.Literal('effect-canonical-json'),
  operations: Schema.Array(OperationContract),
})
export type ContractManifest = typeof ContractManifestSchema.Type

const jsonObject = Schema.decodeUnknownSync(Schema.JsonObject)

/**
 * The compiler and the hash, a chunk of their own so a browser boot does not carry them, held once loaded: from then on a
 * fingerprint finishes in the caller's own task. WebCrypto answers in a later one, and an operation's first call waits
 * for its fingerprint, so a busy page sent `agent.run` half a second late. The hash is pure for that reason, which also
 * serves a page over plain HTTP, where the browser has no `crypto.subtle`.
 */
type Compiler = typeof import('./contract-documents.ts')
let loadedCompiler: Compiler | undefined

/** How code imported on first use is loaded. A page passes `chunkTries`: its server may be away at that moment. */
export type LoadCode = <A>(load: () => Promise<A>) => Effect.Effect<A, unknown>

/** The code that reads a contract, imported on first use. */
export class ContractCompiler {
  /**
   * A page whose server went away cannot fetch it: its client asks here first, so the call fails and the page lives. One
   * try by default: the code of a server or a command is on its own disk.
   */
  static readonly load = (loadCode: LoadCode = Effect.tryPromise): Effect.Effect<Compiler, unknown> =>
    Effect.suspend(() =>
      loadedCompiler === undefined
        ? Effect.map(
            loadCode(() => import('./contract-documents.ts')),
            loaded => (loadedCompiler = loaded),
          )
        : Effect.succeed(loadedCompiler),
    )
}

const compiler = Effect.orDie(ContractCompiler.load())

/** A client sends such a write again on its own (`client.ts`), so the server's promise is part of the contract. */
const repeatsOf = (operation: AnyOperation): OperationContract['repeats'] => {
  if (operation.kind !== 'mutation') return undefined
  if (operation.idempotent === true) return 'idempotent'
  return operation.idempotencyKey === undefined ? undefined : 'keyed'
}

/** The generator emits keys deterministically, so plain JSON.stringify is a stable hash input. */
const hashOf = (documents: Compiler, parts: typeof Schema.JsonObject.Type) => documents.ContractDocument.textHash(JSON.stringify(parts)).slice(0, 16)

/** One operation's contract: its JSON Schemas and their fingerprint. */
export const contractOf = Effect.fn('contract export')(function* (operation: AnyOperation) {
  // Compile the same canonical JSON AST as Schema.toJsonSchemaDocument without pulling the compiler into browser boot.
  const documents = yield* compiler
  const { ContractDocument } = documents

  const standalone = (schema: Schema.Top) => jsonObject(ContractDocument.standalone(Schema.toCodecJson(schema).ast))
  const input = standalone(operation.input)
  const output = standalone(operation.output)
  const error = operation.error === undefined ? undefined : standalone(operation.error)
  const repeats = repeatsOf(operation)
  const rest = { input, output, ...(error === undefined ? {} : { error }), ...(repeats === undefined ? {} : { repeats }) }
  return {
    id: operation.id,
    kind: operation.kind,
    ...(operation.description === undefined ? {} : { description: operation.description }),
    fingerprint: hashOf(documents, {
      id: operation.id,
      kind: operation.kind,
      input: ContractDocument.withoutHelp(input),
      output: ContractDocument.withoutHelp(output),
      ...(error === undefined ? {} : { error: ContractDocument.withoutHelp(error) }),
      ...(repeats === undefined ? {} : { repeats }),
    }),
    ...rest,
  } satisfies OperationContract
})

/**
 * The language-neutral description of operations: JSON Schema draft 2020-12 per input, output and error, with a
 * fingerprint as the compatibility key. What a plugin in another language reads to call or implement an operation,
 * and the same documents its hello sends back.
 */
export const contractManifest = (operations: ReadonlyArray<AnyOperation>) =>
  Effect.map(
    Effect.forEach(
      [...operations].sort((left, right) => left.id.localeCompare(right.id)),
      contractOf,
    ),
    (contracts): ContractManifest => ({ manifestVersion: 1, encoding: 'effect-canonical-json', operations: contracts }),
  )

/** The fingerprint of `contract` on a connection of protocol `version`: before 5 its help texts counted. */
const fingerprintAt = (contract: OperationContract, version: number): Effect.Effect<string> => {
  if (version >= plainFingerprintVersion) return Effect.succeed(contract.fingerprint)
  const { id, kind, input, output, error, repeats } = contract
  const parts = { id, kind, input, output, ...(error === undefined ? {} : { error }), ...(repeats === undefined ? {} : { repeats }) }
  return Effect.map(compiler, documents => hashOf(documents, parts))
}

/**
 * Fingerprints are pure in the definition object, so each one is computed once per process. Both come from one build of
 * the contract, the slow part: after an upgrade a server meets open pages of both kinds, and each would wait for its own.
 */
const fingerprints = new WeakMap<AnyOperation, { readonly plain: string; readonly withHelp: string }>()

/** What a connection of protocol `version` calls the fingerprint of a contract. */
export class ContractFingerprint {
  /** One operation's; cached per definition. */
  static readonly of = (operation: AnyOperation, version: number): Effect.Effect<string> => {
    const spoken = version >= plainFingerprintVersion ? 'plain' : 'withHelp'
    const cached = fingerprints.get(operation)
    if (cached !== undefined) return Effect.succeed(cached[spoken])
    return contractOf(operation).pipe(
      Effect.flatMap(contract => Effect.map(fingerprintAt(contract, plainFingerprintVersion - 1), withHelp => ({ plain: contract.fingerprint, withHelp }))),
      Effect.tap(both => Effect.sync(() => fingerprints.set(operation, both))),
      Effect.map(both => both[spoken]),
    )
  }

  /** The manifest as a peer of `version` reads it: it looks a contract up by the fingerprint the server announced to it. */
  static readonly inManifest = (manifest: ContractManifest, version: number): Effect.Effect<ContractManifest> =>
    Effect.map(
      Effect.forEach(manifest.operations, contract => Effect.map(fingerprintAt(contract, version), fingerprint => ({ ...contract, fingerprint }))),
      operations => ({ ...manifest, operations }),
    )
}
