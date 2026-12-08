import { assert, describe, it } from '@effect/vitest'
import { makeKernel, type Participant } from '@maocode/kernel'
import { Effect, Option, Schema } from 'effect'
import { ensureExposed } from '../src/exposure.ts'
import {
  Cursor,
  ClientInfo,
  decodeClientFrame,
  decodeServerFrame,
  encodeClientFrame,
  encodeServerFrame,
  Frames,
  Participant as ParticipantSchema,
  ProtocolRange,
  supportedProtocol,
} from '../src/protocol.ts'
import { makeFixtures } from './fixtures.ts'

const alice: Participant = { id: 'alice', kind: 'human' }

describe('protocol', () => {
  it.effect('frames round-trip as JSON; a delegated participant keeps its whole chain', () =>
    Effect.gen(function* () {
      const participant: Participant = { id: 'bot:ci', kind: 'bot', installation: 'home', onBehalfOf: alice }
      const generation = { id: 1, identity: 'abc', plugins: [{ id: 'p', version: '1' }], changes: { added: ['p'], removed: [], changed: [] }, diagnostics: [] }
      assert.deepStrictEqual(yield* decodeServerFrame(encodeServerFrame({ _tag: 'Welcome', participant, generation })), {
        _tag: 'Welcome',
        participant,
        generation,
      })
      assert.isTrue(Schema.is(ParticipantSchema)(participant))
      assert.isFalse(Schema.is(ParticipantSchema)({ id: 'x', kind: 'ghost' }))
    }),
  )

  it.effect('an Element frame built from its own payload bytes decodes as the frame the schema would have encoded', () =>
    Effect.gen(function* () {
      const outputs: ReadonlyArray<unknown> = [
        { seq: 1, text: 'plain' },
        { seq: 2, text: 'quote " and backslash \\ and newline \n and unicode \u00e9 \u{1f600}' },
        [1, 'two', null],
        'just a string',
        42,
        null,
      ]
      for (const output of outputs) {
        const frame = { _tag: 'Element' as const, id: 'stream-1', output }
        assert.deepStrictEqual(yield* decodeServerFrame(Frames.encodeElement({ id: frame.id, output: JSON.stringify(output), cursor: undefined })), frame)
        assert.strictEqual(Frames.encodeElement({ id: frame.id, output: JSON.stringify(output), cursor: undefined }), encodeServerFrame(frame))
      }
      const withCursor = { _tag: 'Element' as const, id: 'stream-1', output: { seq: 7 }, cursor: '7' }
      assert.deepStrictEqual(
        yield* decodeServerFrame(Frames.encodeElement({ id: withCursor.id, output: JSON.stringify(withCursor.output), cursor: '7' })),
        withCursor,
      )
      assert.strictEqual(Frames.encodeElement({ id: withCursor.id, output: JSON.stringify(withCursor.output), cursor: '7' }), encodeServerFrame(withCursor))
    }),
  )

  it.effect('an undecodable frame is a SchemaError, not a defect', () =>
    Effect.gen(function* () {
      assert.strictEqual((yield* Effect.flip(decodeClientFrame('{"_tag":"Invoke"}')))._tag, 'SchemaError')
      assert.strictEqual((yield* Effect.flip(decodeClientFrame('not json')))._tag, 'SchemaError')
    }),
  )

  it.effect('Hello client info is optional both ways: an old server ignores it, an old client omits it', () =>
    Effect.gen(function* () {
      const client = { kind: 'cli', name: 'mao', version: '1.2.3', host: 'mac-studio', user: 'ada', platform: 'darwin' } as const
      const wire = encodeClientFrame({ _tag: 'Hello', token: 'token', protocol: supportedProtocol, client })

      assert.deepStrictEqual(yield* decodeClientFrame(wire), { _tag: 'Hello', token: 'token', protocol: supportedProtocol, client })

      // An old server decodes the same frame with the shape it shipped: Struct ignores the extra key instead of failing.
      const oldServerFrame = Schema.Struct({
        _tag: Schema.Literal('Hello'),
        token: Schema.String,
        protocol: Schema.optional(ProtocolRange),
      })
      assert.deepStrictEqual(yield* Schema.decodeUnknownEffect(Schema.fromJsonString(oldServerFrame))(wire), {
        _tag: 'Hello',
        token: 'token',
        protocol: supportedProtocol,
      })

      // An old client sends no `client` key at all; the new server reads it as absent.
      const fromOldClient = yield* decodeClientFrame(encodeClientFrame({ _tag: 'Hello', token: 'token', protocol: supportedProtocol }))
      assert.isTrue(fromOldClient._tag === 'Hello')
      assert.isUndefined(fromOldClient._tag === 'Hello' ? fromOldClient.client : 'not a Hello')

      assert.isFalse(Schema.is(ClientInfo)({ kind: 'ghost' }), 'a client kind is one of the known ones')
      assert.isFalse(Schema.is(ClientInfo)({ kind: 'cli', name: 'x'.repeat(81) }), 'a client name is bounded')
    }),
  )

  it('cursors: read from an element that has one, written into an object input only', () => {
    assert.strictEqual(Cursor.ofField({ cursor: '7', text: 'x' }), '7')
    assert.isUndefined(Cursor.ofField({ text: 'x' }))
    assert.isUndefined(Cursor.ofField([1, 2]))
    assert.deepStrictEqual(Cursor.withInput({ project: 'p1', cursor: 'old' }, '9'), Option.some({ project: 'p1', cursor: '9' }))
    assert.isTrue(Option.isNone(Cursor.withInput('scalar', '9')))
  })
})

describe('exposure', () => {
  it.effect('a list allows exactly its ids; a predicate sees the operation and participant; unknown ids are denied alike', () =>
    Effect.gen(function* () {
      const fixtures = yield* makeFixtures
      const kernel = yield* makeKernel([fixtures.plugin])
      const check = (exposure: Parameters<typeof ensureExposed>[0]['exposure'], operationId: string) =>
        ensureExposed({ kernel, exposure, operationId, participant: alice }).pipe(Effect.match({ onSuccess: () => 'allowed', onFailure: error => error._tag }))
      assert.strictEqual(yield* check(['test.whoami'], 'test.whoami'), 'allowed')
      assert.strictEqual(yield* check(['test.whoami'], 'secret.read'), 'OperationDenied')
      assert.strictEqual(yield* check([], 'test.whoami'), 'OperationDenied', 'an empty list denies everything')
      const humansQuery = (operation: { readonly kind: string }, participant: Participant) => operation.kind === 'query' && participant.kind === 'human'
      assert.strictEqual(yield* check(humansQuery, 'test.whoami'), 'allowed')
      assert.strictEqual(yield* check(humansQuery, 'log.append'), 'OperationDenied')
      assert.strictEqual(yield* check(humansQuery, 'nope.nope'), 'OperationDenied')
    }),
  )

  // Breaker finding B3 (plans/work/true-hmr.md): an operation a hot reload removed answered the owner with "not exposed
  // by this server … add it to server.expose", which sends them to the wrong fix.
  it.effect('the owner hears an unknown operation as unknown; anyone else still hears it as not exposed', () =>
    Effect.gen(function* () {
      const fixtures = yield* makeFixtures
      const kernel = yield* makeKernel([fixtures.plugin])
      const check = (owner: boolean, operationId: string) =>
        ensureExposed({ kernel, exposure: () => true, operationId, participant: alice, owner }).pipe(
          Effect.match({ onSuccess: () => 'allowed', onFailure: error => error._tag }),
        )
      assert.strictEqual(yield* check(true, 'nope.nope'), 'ResolutionError')
      assert.strictEqual(yield* check(false, 'nope.nope'), 'OperationDenied')
      assert.strictEqual(yield* check(true, 'test.whoami'), 'allowed')
      const listed = ensureExposed({ kernel, exposure: ['test.whoami'], operationId: 'log.append', participant: alice, owner: true })
      assert.strictEqual(
        yield* Effect.match(listed, { onSuccess: () => 'allowed', onFailure: error => error._tag }),
        'OperationDenied',
        'an existing operation off the list is still not exposed',
      )
    }),
  )

  // Breaker finding B3 (plans/work/true-hmr.md): an operation a hot reload removed answered the owner with "not exposed
  // by this server … add it to server.expose", which sends them to the wrong fix.
  it.effect('the owner hears an unknown operation as unknown; anyone else still hears it as not exposed', () =>
    Effect.gen(function* () {
      const fixtures = yield* makeFixtures
      const kernel = yield* makeKernel([fixtures.plugin])
      const check = (owner: boolean, operationId: string) =>
        ensureExposed({ kernel, exposure: () => true, operationId, participant: alice, owner }).pipe(
          Effect.match({ onSuccess: () => 'allowed', onFailure: error => error._tag }),
        )
      assert.strictEqual(yield* check(true, 'nope.nope'), 'ResolutionError')
      assert.strictEqual(yield* check(false, 'nope.nope'), 'OperationDenied')
      assert.strictEqual(yield* check(true, 'test.whoami'), 'allowed')
      const listed = ensureExposed({ kernel, exposure: ['test.whoami'], operationId: 'log.append', participant: alice, owner: true })
      assert.strictEqual(
        yield* Effect.match(listed, { onSuccess: () => 'allowed', onFailure: error => error._tag }),
        'OperationDenied',
        'an existing operation off the list is still not exposed',
      )
    }),
  )
})
