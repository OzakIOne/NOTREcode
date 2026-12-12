import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Digest, SecureRandom } from 'effect/crypto'
import { Effect, FileSystem, Layer, Path, Schema } from 'effect'
import { Base64 } from 'effect/encoding'
import { unstable_startWorker } from 'wrangler'
import { bundleWorker } from '../src/build-worker.ts'

/**
 * A completed Worker upload, in the catalog it claims to have landed in. The presigned stores prove the bytes reach R2
 * and that the completion reads them back; they record a synthetic `record` callback, so `artifact:sha256:…` was a
 * digest somebody computed and no catalog entry existed behind it. This composes the real thing: the production
 * `makeWorkerApp` upload routes on a workerd `R2Bucket`, the artifacts plugin over the Durable Object's own SQLite, and a
 * recorder that reads the object back (bounded) and stores those exact bytes through the `artifacts.put` operation.
 *
 * What is asserted is therefore the catalog's own answer, not the route's echo: `artifacts.get` returns the uploaded
 * bytes and the metadata the entry keeps, `artifacts.list` counts one entry, an upload that was never PUT and one the
 * recorder refused leave none, and a restart of the isolated instance opens the same entry from its database.
 *
 * Not proved here: HTTP multipart on live Cloudflare, and any live R2. The signed PUT is served by the Worker itself
 * (`endpoint` unset), the credentials are look-alikes, and the kernel, the bucket and the database are all local workerd.
 */

/** The token `wrangler.json` binds, so the local run authenticates the upload routes and the catalog read alike. */
const token = 'local-test-token'

/** The one participant these upload routes sign and complete for. */
const participant = 'local-test'

/** What a two-times-cap body has to exceed, small enough that refusing it allocates little. */
const uploadMaxBytes = 8192

/** The recorder's own bound: an object bigger than this is refused instead of read into the catalog. */
const recordMaxBytes = 4096

const note = 'a note uploaded through a presigned PUT'
const bytes = new TextEncoder().encode(note)

const crypto = Layer.mergeAll(Digest.layerWebCrypto).pipe(Layer.provideMerge(SecureRandom.layerWebCrypto))

type DevWorker = Awaited<ReturnType<typeof unstable_startWorker>>

const withWorkerd = <A, E, R>(options: { readonly config: string; readonly persist: string }, use: (worker: DevWorker) => Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.promise(async () => {
      const worker = await unstable_startWorker({
        config: options.config,
        dev: { server: { port: 0 }, inspector: false, persist: options.persist, logLevel: 'warn', watch: false, enableContainers: false, generateTypes: false },
      })
      await worker.ready
      return worker
    }),
    use,
    worker => Effect.promise(() => worker.dispose()),
  )

interface CallOptions {
  readonly method: string
  readonly token?: string | undefined
  readonly body?: string | Uint8Array | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
}

const call = (worker: DevWorker, target: string, options: CallOptions) =>
  Effect.promise(async () => {
    const headers = new Headers(options.headers ?? {})
    if (options.token !== undefined) headers.set('authorization', `Bearer ${options.token}`)
    const response = await worker.fetch(target.startsWith('http') ? target : `http://maocode.local${target}`, {
      method: options.method,
      headers,
      body: options.body ?? null,
    })
    return { status: response.status, body: await response.text() }
  })

/** A transport call: the catalog is reached as the fixture's own scoped service caller, exactly as a tool would. */
const invoke = (worker: DevWorker, id: string, input: Schema.Json, auth: string | undefined) =>
  call(worker, `/invoke/${id}`, {
    method: 'POST',
    token: auth,
    body: JSON.stringify(input),
    headers: { 'content-type': 'application/json' },
  })

const Begin = Schema.Struct({
  key: Schema.String,
  url: Schema.String,
  method: Schema.String,
  headers: Schema.Record(Schema.String, Schema.String),
  expiresAt: Schema.Number,
})
const Refusal = Schema.Struct({ error: Schema.String, hint: Schema.String })
const Completed = Schema.Struct({
  upload: Schema.Struct({ key: Schema.String, size: Schema.Number, mediaType: Schema.String, name: Schema.NullOr(Schema.String) }),
  artifact: Schema.NullOr(
    Schema.Struct({ id: Schema.String, uri: Schema.String, size: Schema.Number, mediaType: Schema.String, name: Schema.NullOr(Schema.String) }),
  ),
  read: Schema.Struct({ url: Schema.String, expiresAt: Schema.Number }),
})

/** The fields of the catalog entry this proof reads, from the operation's own answer. */
const Facts = Schema.Struct({
  id: Schema.String,
  uri: Schema.String,
  size: Schema.Number,
  mediaType: Schema.String,
  name: Schema.NullOr(Schema.String),
  createdBy: Schema.Struct({ id: Schema.String, kind: Schema.String }),
  thread: Schema.NullOr(Schema.String),
  pinned: Schema.Boolean,
  expiresAt: Schema.NullOr(Schema.Number),
})
const Got = Schema.Struct({
  artifact: Facts,
  handle: Schema.Struct({ path: Schema.String, expiresAt: Schema.Number }),
  text: Schema.NullOr(Schema.String),
  truncated: Schema.Boolean,
  base64: Schema.NullOr(Schema.String),
})
const Listed = Schema.Struct({ artifacts: Schema.Array(Facts), next: Schema.NullOr(Schema.String), totalBytes: Schema.Number })

const decodeBegin = Schema.decodeUnknownEffect(Schema.fromJsonString(Begin))
const decodeRefusal = Schema.decodeUnknownEffect(Schema.fromJsonString(Refusal))
const decodeCompleted = Schema.decodeUnknownEffect(Schema.fromJsonString(Completed))
const decodeGot = Schema.decodeUnknownEffect(Schema.fromJsonString(Got))
const decodeListed = Schema.decodeUnknownEffect(Schema.fromJsonString(Listed))

/** The id at the end of an upload key: the segment the object and completion routes take. */
const idOf = (upload: typeof Begin.Type) => upload.key.slice(upload.key.lastIndexOf('/') + 1)

describe('upload catalog: a completed Upload resolves in the real artifact catalog', () => {
  it.layer(Layer.mergeAll(NodeServices.layer, crypto), { excludeTestServices: true })(it => {
    it.effect(
      'records the bytes through artifacts.put, reads them back from the catalog, and keeps the entry across a restart',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-upload-catalog-' })
          const entry = yield* path.fromFileUrl(new URL('./fixtures/upload-catalog/worker.ts', import.meta.url))
          const file = path.join(directory, 'worker.js')
          const bundle = yield* bundleWorker({ entry, file, minify: true })
          assert.deepStrictEqual(bundle.imports, [], 'the upload-catalog fixture imports nothing external, node: included')
          assert.notMatch(yield* fs.readFileString(file), /["'](?:node|cloudflare):/, 'the bundle reads no node: or cloudflare: module')
          assert.isTrue(
            bundle.moduleIds.some(id => /[/\\]artifacts[/\\]src[/\\]plugin\.ts$/.test(id)),
            'the bundle carries the artifacts plugin, so the catalog is the real one',
          )

          const config = path.join(directory, 'wrangler.json')
          yield* fs.writeFileString(
            config,
            JSON.stringify({
              name: 'maocode-upload-catalog-test',
              main: 'worker.js',
              compatibility_date: '2026-11-01',
              no_bundle: true,
              durable_objects: { bindings: [{ name: 'CATALOG', class_name: 'UploadCatalogObject' }] },
              migrations: [{ tag: 'v1', new_sqlite_classes: ['UploadCatalogObject'] }],
              r2_buckets: [{ binding: 'UPLOADS', bucket_name: 'maocode-upload-catalog-local' }],
              vars: {
                NOTRECODE_TOKEN: token,
                NOTRECODE_PARTICIPANT: participant,
                NOTRECODE_UPLOAD_MAX_BYTES: String(uploadMaxBytes),
                NOTRECODE_RECORD_MAX_BYTES: String(recordMaxBytes),
              },
            }),
          )
          const persist = path.join(directory, 'state')
          const digest = yield* Effect.flatMap(Digest.Digest, digest => digest.digestHex(Digest.sha256, bytes))
          const id = `sha256:${digest}`

          /** Every catalog entry, as the transport answers `artifacts.list` to this fixture's caller. */
          const catalog = (worker: DevWorker) =>
            Effect.gen(function* () {
              const listed = yield* invoke(worker, 'artifacts.list', {}, token)
              assert.strictEqual(listed.status, 200)
              return yield* decodeListed(listed.body)
            })

          const stored = yield* withWorkerd({ config, persist }, worker =>
            Effect.gen(function* () {
              const begun = yield* call(worker, '/uploads', {
                method: 'POST',
                token,
                body: JSON.stringify({ size: bytes.byteLength, mediaType: 'text/plain', name: 'note.txt' }),
                headers: { 'content-type': 'application/json' },
              })
              assert.strictEqual(begun.status, 200)
              const upload = yield* decodeBegin(begun.body)
              assert.strictEqual(upload.key, `uploads/${participant}/${idOf(upload)}`)

              const put = yield* call(worker, upload.url, { method: 'PUT', body: bytes, headers: { 'content-type': 'text/plain' } })
              assert.strictEqual(put.status, 200)

              const refused = yield* invoke(worker, 'artifacts.get', { id, include: 'text' }, undefined)
              assert.strictEqual(refused.status, 401, 'the catalog routes are the caller’s, not the public upload routes’')

              const completed = yield* call(worker, `/uploads/${participant}/${idOf(upload)}/complete`, {
                method: 'POST',
                token,
                body: JSON.stringify({ name: 'note.txt' }),
                headers: { 'content-type': 'application/json' },
              })
              assert.strictEqual(completed.status, 200)
              const completion = yield* decodeCompleted(completed.body)
              assert.deepInclude(completion.artifact, { id, uri: `artifact:${id}` }, 'the completion names the catalog entry for these bytes')

              // The proof the synthetic callback cannot answer: the id the completion named is an entry the catalog holds.
              const got = yield* invoke(worker, 'artifacts.get', { id, include: 'text' }, token)
              assert.strictEqual(got.status, 200, `artifacts.get found the completed upload: ${got.body}`)
              const read = yield* decodeGot(got.body)
              assert.deepStrictEqual(
                { id: read.artifact.id, uri: read.artifact.uri, size: read.artifact.size, mediaType: read.artifact.mediaType, name: read.artifact.name },
                { id, uri: `artifact:${id}`, size: bytes.byteLength, mediaType: 'text/plain', name: 'note.txt' },
                'the entry keeps the bytes’ own size and type and the name the completion was given',
              )
              assert.deepInclude(read.artifact.createdBy, { id: participant, kind: 'service' }, 'the entry records the caller that stored it')
              assert.isTrue(read.artifact.pinned, 'an uploaded file is an attachment: it does not expire on its own')
              assert.isNull(read.artifact.expiresAt)
              assert.isNull(read.artifact.thread)
              assert.strictEqual(read.text, note, 'the catalog hands the uploaded bytes back')
              assert.isFalse(read.truncated)

              const listed = yield* catalog(worker)
              assert.lengthOf(listed.artifacts, 1, 'the catalog holds exactly the completed upload')
              assert.strictEqual(listed.totalBytes, bytes.byteLength)
              assert.deepStrictEqual(listed.artifacts[0], read.artifact)

              // An upload that was never PUT records nothing: no entry appears for a completion that found no bytes.
              const unfinished = yield* call(worker, '/uploads', {
                method: 'POST',
                token,
                body: JSON.stringify({ size: bytes.byteLength, mediaType: 'text/plain' }),
                headers: { 'content-type': 'application/json' },
              })
              const pending = yield* decodeBegin(unfinished.body)
              const early = yield* call(worker, `/uploads/${participant}/${idOf(pending)}/complete`, { method: 'POST', token })
              assert.strictEqual(early.status, 404, 'completing an upload with no bytes refuses')
              assert.strictEqual((yield* catalog(worker)).artifacts.length, 1, 'and creates no catalog entry')

              // An object the recorder will not forward creates none either: the bound is the catalog's, not the route's cap.
              const big = new TextEncoder().encode('x'.repeat(recordMaxBytes + 1))
              const bigBegun = yield* call(worker, '/uploads', {
                method: 'POST',
                token,
                body: JSON.stringify({ size: big.byteLength, mediaType: 'text/plain', name: 'big.txt' }),
                headers: { 'content-type': 'application/json' },
              })
              assert.strictEqual(bigBegun.status, 200, 'the upload route accepts a body within its own cap')
              const bigUpload = yield* decodeBegin(bigBegun.body)
              const bigPut = yield* call(worker, bigUpload.url, { method: 'PUT', body: big, headers: { 'content-type': 'text/plain' } })
              assert.strictEqual(bigPut.status, 200)
              const tooBig = yield* call(worker, `/uploads/${participant}/${idOf(bigUpload)}/complete`, {
                method: 'POST',
                token,
                body: JSON.stringify({ name: 'big.txt' }),
                headers: { 'content-type': 'application/json' },
              })
              assert.strictEqual(tooBig.status, 502, 'a recorder that refuses its bound fails the completion')
              assert.include((yield* decodeRefusal(tooBig.body)).hint, 'artifact catalog', 'the refusal names the catalog as the place to look')
              assert.strictEqual((yield* catalog(worker)).artifacts.length, 1, 'and creates no catalog entry either')

              return read.artifact
            }),
          )

          const reopened = yield* withWorkerd({ config, persist }, worker =>
            Effect.gen(function* () {
              const got = yield* invoke(worker, 'artifacts.get', { id, include: 'base64' }, token)
              assert.strictEqual(got.status, 200, `the catalog still holds the entry after a restart: ${got.body}`)
              return yield* decodeGot(got.body)
            }),
          )
          assert.deepStrictEqual(reopened.artifact, stored, 'the Durable Object SQLite keeps the metadata across a workerd restart')
          assert.strictEqual(reopened.base64, Base64.encode(bytes), 'and the bytes with it')
        }),
      // Justified: two workerd boots (the restart is the durability claim), a fresh bundle of the artifacts plugin, and
      // the first request of each boot initialising the Durable Object and running its migrations.
      30_000,
    )
  })
})
