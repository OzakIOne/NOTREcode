import { assert, describe, it } from '@effect/vitest'
import { defineOperation } from '@notrecode/kernel/operation'
import { Effect, Exit, Schema } from 'effect'
import { ContractFingerprint, contractManifest } from '../src/contracts.ts'
import { supportedProtocol } from '../src/protocol.ts'
import { sha256Hex } from '../src/sha256.ts'

const Example = Schema.Struct({ at: Schema.Date, name: Schema.NonEmptyString }).annotate({ identifier: 'Example' })
const ExampleError = Schema.Struct({ message: Schema.String })
const decodeJsonObject = Schema.decodeUnknownSync(Schema.JsonObject)
const operation = defineOperation({
  id: 'example.get',
  kind: 'query',
  input: Schema.Struct({ filter: Example }),
  output: Schema.Array(Example),
  error: ExampleError,
})

it.effect('keeps the same JSON documents and wire fingerprint as Schema.toJsonSchemaDocument', () =>
  Effect.gen(function* () {
    const original = (schema: Schema.Top) => {
      const document = Schema.toJsonSchemaDocument(schema)
      const root = { $schema: 'https://json-schema.org/draft/2020-12/schema', ...document.schema }
      return decodeJsonObject(Object.keys(document.definitions).length === 0 ? root : { ...root, $defs: document.definitions })
    }
    const expected = {
      id: operation.id,
      kind: operation.kind,
      input: original(operation.input),
      output: original(operation.output),
      error: original(ExampleError),
    }
    const digest = yield* sha256Hex(JSON.stringify(expected), crypto.subtle)
    const fingerprint = digest.slice(0, 16)
    assert.deepStrictEqual((yield* contractManifest([operation])).operations, [{ ...expected, fingerprint }])
    assert.strictEqual(yield* ContractFingerprint.of(operation, supportedProtocol.max), fingerprint)
  }),
)

// A call waits for its operation's fingerprint before it is sent: one that took another task went out behind whatever
// the page had queued.
it.effect("an operation's first fingerprint needs no later task once the compiler is loaded", () =>
  Effect.gen(function* () {
    yield* ContractFingerprint.of(operation, supportedProtocol.max)
    const next = defineOperation({ id: 'example.next', kind: 'query', input: Example, output: Schema.String })
    const answered = Effect.runSyncExit(ContractFingerprint.of(next, supportedProtocol.max))
    assert.isTrue(Exit.isSuccess(answered), 'the fingerprint waited for a later task')
  }),
)

it.effect('a server that meets a page from before protocol 5 and one from after it builds each contract once', () =>
  Effect.gen(function* () {
    const defined = defineOperation({ id: 'example.once', kind: 'query', input: Example, output: Schema.String })
    let builds = 0
    const counted = Object.defineProperty({ ...defined }, 'input', {
      get: () => {
        builds += 1
        return defined.input
      },
    })
    const older = yield* ContractFingerprint.of(counted, supportedProtocol.max - 1)
    const newer = yield* ContractFingerprint.of(counted, supportedProtocol.max)
    assert.strictEqual(builds, 1)
    assert.strictEqual(older, yield* ContractFingerprint.of(defined, supportedProtocol.max - 1))
    assert.strictEqual(newer, yield* ContractFingerprint.of(defined, supportedProtocol.max))
  }),
)

const Tag = Schema.NonEmptyString.annotate({ identifier: 'Tag' })
const Level = Schema.Literals(['low', 'high'])

/** One field of each kind the generator writes in its own way; `texts` gives every one of them help. */
const noted = (texts: boolean) => {
  const help = (description: string) => (texts ? { description, title: `${description}, in short`, examples: [] } : {})
  return defineOperation({
    id: 'notes.save',
    kind: 'mutation',
    ...(texts ? { description: 'Saves a note.' } : {}),
    input: Schema.Struct({
      text: Schema.String.annotate(help('What the note says')),
      size: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 9 }, texts ? { description: 'Between one and nine' } : undefined)),
      tag: Tag.annotateKey(help('The tag it is found by')),
      level: Schema.optionalKey(Level.annotate(help('How much it matters'))),
      nested: Schema.Array(Schema.Struct({ at: Schema.Date.annotateKey(help('When it was')) })).annotateKey(help('What came before')),
      other: Schema.Record(Schema.String, Schema.NullOr(Tag.annotateKey({}))).annotate(help('Anything else')),
    }).annotate(help('A note')),
    output: Schema.Union([Tag, Schema.Struct({ id: Tag })]).annotate(help('What was saved')),
  })
}

describe('the fingerprint and help texts', () => {
  it.effect('a help text that is added, changed or removed leaves the fingerprint as it was, and is still served', () =>
    Effect.gen(function* () {
      const [bare, helped] = (yield* contractManifest([noted(false)])).operations.concat((yield* contractManifest([noted(true)])).operations)
      if (bare === undefined || helped === undefined) return assert.fail('no contract')
      assert.strictEqual(helped.fingerprint, bare.fingerprint)
      for (const text of ['What the note says', 'Between one and nine', 'The tag it is found by', 'When it was', 'What came before', 'What was saved'])
        assert.include(JSON.stringify([helped.input, helped.output]), text, 'whoever reads the contract still gets the text')
    }),
  )

  it.effect('a field that is itself called description, title or examples counts like any other', () =>
    Effect.gen(function* () {
      const print = (input: Schema.Codec<unknown, unknown>) =>
        ContractFingerprint.of(defineOperation({ id: 'x.do', kind: 'query', input, output: Schema.String }), supportedProtocol.max)
      const { String, Number, Struct, optionalKey } = Schema
      const prints = yield* Effect.all([
        print(Struct({ name: String })),
        ...['description', 'title', 'examples'].flatMap(name => [
          print(Struct({ name: String, [name]: String })),
          print(Struct({ name: String, [name]: Number })),
          print(Struct({ name: String, [name]: optionalKey(String) })),
          print(Struct({ name: String, [name]: Struct({ [name]: String }) })),
          print(
            Struct({ name: String, tag: String.annotate({ identifier: name }), again: String.check(Schema.isMaxLength(3)).annotate({ identifier: name }) }),
          ),
        ]),
        print(Struct({ name: Schema.Literals(['description', 'title']) })),
        print(Struct({ name: Schema.Literal('description') })),
        print(Struct({ name: Struct({ description: String }).annotate({ default: { description: 'a' } }) })),
        print(Struct({ name: Struct({ description: String }).annotate({ default: { description: 'b' } }) })),
      ])
      assert.strictEqual(new Set(prints).size, prints.length, 'two different contracts share a fingerprint')
    }),
  )

  it.effect('a changed type, limit, default or enum still changes the fingerprint, with a help text next to it or not', () =>
    Effect.gen(function* () {
      const print = (field: Schema.Codec<unknown, unknown>) =>
        ContractFingerprint.of(defineOperation({ id: 'x.do', kind: 'query', input: Schema.Struct({ field }), output: Schema.String }), supportedProtocol.max)
      for (const annotations of [{}, { description: 'The field' }]) {
        const prints = yield* Effect.all([
          print(Schema.String.annotate(annotations)),
          print(Schema.Number.annotate(annotations)),
          print(Schema.Int.annotate(annotations)),
          print(Schema.String.check(Schema.isMaxLength(5, annotations))),
          print(Schema.String.check(Schema.isMaxLength(6, annotations))),
          print(Schema.String.check(Schema.isMinLength(5, annotations))),
          print(Schema.String.annotate({ ...annotations, default: 'a' })),
          print(Schema.String.annotate({ ...annotations, default: 'b' })),
          print(Schema.Literals(['a', 'b']).annotate(annotations)),
          print(Schema.Literals(['a', 'c']).annotate(annotations)),
          print(Schema.NullOr(Schema.String).annotate(annotations)),
          print(Tag.annotateKey(annotations)),
        ])
        assert.strictEqual(new Set(prints).size, prints.length, 'two different contracts share a fingerprint')
      }
    }),
  )
})
