import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { recoverArchive, replayLimits, startCapture } from '../src/archive.ts'
import { Codec } from '../src/codec.ts'
import { type ReplayManifest, type ReplayRecord } from '../src/records.ts'
import { redactedMarker, Scrub } from '../src/scrub.ts'

/**
 * The privacy and bound half of the contract: a recorded byte never holds a value its projector did not allow, a loss
 * is visible as an incomplete footer instead of a silent success, and a runaway session stops at a deterministic
 * ceiling. Secrets below are synthetic markers, checked against the written bytes, not against a log line.
 */

const manifest = (overrides: Partial<ReplayManifest> = {}): ReplayManifest => ({
  kind: 'manifest',
  formatVersion: 1,
  recordVersion: 1,
  producer: { name: 'test' },
  surface: 'generic',
  idScheme: 'seeded',
  seed: 1,
  wallOriginMillis: 0,
  monotonicOriginNanos: 0,
  capturePolicy: { version: 1, projectors: [] },
  ...overrides,
})

const registry = () => Scrub.projectors([{ operations: ['threads.list'], fields: ['limit', 'cursor'] }])

describe('the projector registry keeps only allowlisted fields', () => {
  it('drops every field the projector does not name, leaving a marker where a value was', () => {
    const projected = registry().projectInput({ operation: 'threads.list', input: { limit: 10, apiKey: 'sk-live-MARKER', nested: { token: 'ghp_MARKER' } } })
    assert.strictEqual(projected.kind, 'projected')
    if (projected.kind !== 'projected') return
    assert.deepStrictEqual(projected.value, { limit: 10, apiKey: redactedMarker, nested: redactedMarker })
    assert.deepStrictEqual(projected.dropped, ['apiKey', 'nested'])
  })

  it.effect('never writes a synthetic secret into an archive, in any of the nested shapes an adversary tries', () =>
    Effect.gen(function* () {
      const secrets = ['Bearer sk-live-MARKER', 'ghp_MARKER', 'cookie=session-MARKER', 'password-MARKER']
      const inputs = [
        { limit: 10, headers: { authorization: secrets[0] } },
        { limit: 10, paste: secrets[1], error: { message: secrets[2] } },
        { limit: 10, plugin: { payload: [secrets[3]] } },
      ]
      const capture = yield* startCapture({ manifest: manifest(), projectors: registry() })
      for (const [seq, input] of inputs.entries()) {
        const outcome = registry().projectInput({ operation: 'threads.list', input })
        assert.strictEqual(outcome.kind, 'projected')
        if (outcome.kind !== 'projected') return
        yield* capture.write({ kind: 'call', seq, offsetNanos: seq, source: 'ui', call: `call:${seq}`, operation: 'threads.list', input: outcome.value })
      }
      const finished = yield* capture.finish()
      assert.strictEqual(finished.kind, 'written')
      if (finished.kind !== 'written') return
      for (const secret of secrets) assert.notInclude(finished.bytes, secret)
    }),
  )

  it('reports a gap for an operation no projector covers, instead of recording it unprojected', () => {
    const outcome = Scrub.projectors([]).projectInput({ operation: 'secrets.read', input: { alias: 'OPENAI_KEY' } })
    assert.strictEqual(outcome.kind, 'gap')
    if (outcome.kind !== 'gap') return
    assert.strictEqual(outcome.gap.reason, 'no-projector')
  })

  it('reports a gap for a value that is not plain JSON, which a naive JSON.stringify would have recorded', () => {
    const outcome = registry().projectInput({ operation: 'threads.list', input: { limit: new Date(0) } })
    assert.strictEqual(outcome.kind, 'gap')
    if (outcome.kind !== 'gap') return
    assert.strictEqual(outcome.gap.reason, 'not-recordable')
  })

  it('refuses two projectors for one operation, because one payload records one way', () => {
    assert.throws(() =>
      Scrub.projectors([
        { operations: ['threads.list'], fields: ['limit'] },
        { operations: ['threads.list'], fields: ['cursor'] },
      ]),
    )
  })
})

describe('a bounded capture', () => {
  it.effect('writes a complete footer when nothing was lost, with a digest over the lines before it', () =>
    Effect.gen(function* () {
      const capture = yield* startCapture({ manifest: manifest(), projectors: registry() })
      yield* capture.write({ kind: 'call', seq: 0, offsetNanos: 0, source: 'ui', call: 'call:0', operation: 'threads.list', input: { limit: 10 } })
      yield* capture.write({ kind: 'result', seq: 1, offsetNanos: 1, source: 'operation', call: 'call:0', output: { threads: [] } })
      const finished = yield* capture.finish()
      assert.strictEqual(finished.kind, 'written')
      if (finished.kind !== 'written') return
      assert.strictEqual(finished.stream.footer.status, 'complete')
      assert.match(finished.stream.footer.digest, /^[0-9a-f]{64}$/u)
      const reread = yield* Codec.decodeArchive(finished.bytes)
      assert.strictEqual(reread.length, 4)
    }),
  )

  it.effect('marks the capture incomplete, naming the lost field, when a call had no projector', () =>
    Effect.gen(function* () {
      const capture = yield* startCapture({ manifest: manifest(), projectors: Scrub.projectors([]) })
      yield* capture.gap({ operation: 'secrets.read', field: 'alias', reason: 'no-projector' })
      const finished = yield* capture.finish()
      assert.strictEqual(finished.kind, 'written')
      if (finished.kind !== 'written') return
      assert.strictEqual(finished.stream.footer.status, 'incomplete')
      assert.include(finished.stream.footer.reason, 'secrets.read.alias')
    }),
  )

  it.effect('declares its projector coverage in the manifest, so a reader can tell what was recordable', () =>
    Effect.gen(function* () {
      const capture = yield* startCapture({ manifest: manifest(), projectors: registry() })
      const finished = yield* capture.finish()
      assert.strictEqual(finished.kind, 'written')
      if (finished.kind !== 'written') return
      assert.deepStrictEqual(finished.stream.manifest.capturePolicy.projectors, [{ operation: 'threads.list', fields: ['limit', 'cursor'] }])
    }),
  )

  it.effect('refuses the record that crosses the byte ceiling instead of writing a partial archive', () =>
    Effect.gen(function* () {
      const capture = yield* startCapture({ manifest: manifest(), projectors: registry() }, { ...replayLimits, maxBytes: 400 })
      const error = yield* Effect.flip(
        capture.write({ kind: 'call', seq: 0, offsetNanos: 0, source: 'ui', call: 'call:0', operation: 'threads.list', input: { limit: 'x'.repeat(500) } }),
      )
      assert.strictEqual(error._tag, 'ReplayLimitExceeded')
      assert.strictEqual(error.limit, 'bytes')
    }),
  )

  it.effect('refuses a record over the per-record ceiling', () =>
    Effect.gen(function* () {
      const capture = yield* startCapture({ manifest: manifest(), projectors: registry() }, { ...replayLimits, maxRecordBytes: 120 })
      const error = yield* Effect.flip(
        capture.write({ kind: 'call', seq: 0, offsetNanos: 0, source: 'ui', call: 'call:0', operation: 'threads.list', input: { limit: 'y'.repeat(200) } }),
      )
      assert.strictEqual(error.limit, 'recordBytes')
    }),
  )

  it.effect('refuses the record over the count ceiling', () =>
    Effect.gen(function* () {
      const capture = yield* startCapture({ manifest: manifest(), projectors: registry() }, { ...replayLimits, maxRecords: 1 })
      const record: ReplayRecord = { kind: 'tick', seq: 0, offsetNanos: 0, source: 'scheduler', delayMillis: 1 }
      yield* capture.write(record)
      const error = yield* Effect.flip(capture.write({ ...record, seq: 1 }))
      assert.strictEqual(error.limit, 'records')
    }),
  )

  it.effect('refuses a session that ran past the duration ceiling', () =>
    Effect.gen(function* () {
      const capture = yield* startCapture({ manifest: manifest(), projectors: registry() }, { ...replayLimits, maxSessionMillis: 1_000 })
      const finished = yield* capture.finish({ durationMillis: 1_001 })
      assert.strictEqual(finished.kind, 'refused')
      if (finished.kind !== 'refused') return
      assert.strictEqual(finished.error._tag === 'ReplayLimitExceeded' ? finished.error.limit : 'other', 'duration')
    }),
  )

  it.effect('recovers the whole records of a write a crash cut mid-line, and never the partial one', () =>
    Effect.gen(function* () {
      const capture = yield* startCapture({ manifest: manifest(), projectors: registry() })
      yield* capture.write({ kind: 'call', seq: 0, offsetNanos: 0, source: 'ui', call: 'call:0', operation: 'threads.list', input: { limit: 10 } })
      const finished = yield* capture.finish()
      assert.strictEqual(finished.kind, 'written')
      if (finished.kind !== 'written') return
      const crashed = `${finished.bytes.split('\n').slice(0, -1).join('\n')}\n{"kind":"result","seq":1,"offse`
      const recovered = yield* recoverArchive(crashed)
      assert.strictEqual(recovered.kind, 'recovered', JSON.stringify(recovered).slice(0, 300))
      if (recovered.kind !== 'recovered') return
      assert.strictEqual(recovered.capture.records.length, 1)
      assert.strictEqual(recovered.capture.records[0]?.seq, 0)
    }),
  )

  it.effect('calls a file with no complete line unrecoverable rather than empty', () =>
    Effect.gen(function* () {
      const recovered = yield* recoverArchive('{"kind":"manif')
      assert.strictEqual(recovered.kind, 'unrecoverable')
    }),
  )
})
