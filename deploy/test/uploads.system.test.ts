import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Digest, Mac, SecureRandom } from 'effect/crypto'
import { Effect, FileSystem, Layer, Path, Schema } from 'effect'
import { Hex } from 'effect/encoding'
import { unstable_startWorker } from 'wrangler'
import { bundleWorker } from '../src/build-worker.ts'

/**
 * Uploads on the hosted Worker, in local workerd on a real `R2Bucket` binding: `POST /uploads` answers a short-lived
 * presigned PUT (signed with the same SigV4 the R2 S3 API verifies), the bytes go to the bound bucket, and
 * `POST /uploads/:participant/:id/complete` reads them back and records the artifact. No multipart body and no
 * `FileSystem` are involved anywhere, which is the whole point on Workers.
 *
 * The presigned URL is checked here against an implementation of AWS's own canonicalization written in this file, so
 * the helper is proved against the published algorithm rather than against itself, and a tampered signature is refused.
 */

/** The token the generated `wrangler.json` binds, so the local run authenticates like a deployed secret binding would. */
const token = 'local-test-token'

/** Look-alike credentials: nothing here is anyone's real key, and the test verifies signatures with them. */
const credentials = { accessKeyId: 'AKIDUPLOADSTEST', secretAccessKey: 'uploads-test-secret/not-real' }

/** The cap the generated entry configures, small enough that a two-times-cap body is refused without allocating much. */
const maxBytes = 1024

const bytes = new TextEncoder().encode('hello uploads from a Worker')

const crypto = Layer.mergeAll(Digest.layerWebCrypto, Mac.layerWebCrypto).pipe(Layer.provideMerge(SecureRandom.layerWebCrypto))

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
    return { status: response.status, body: await response.text(), contentType: response.headers.get('content-type') }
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
  upload: Schema.Struct({
    key: Schema.String,
    size: Schema.Number,
    mediaType: Schema.String,
    name: Schema.NullOr(Schema.String),
  }),
  artifact: Schema.NullOr(
    Schema.Struct({ id: Schema.String, uri: Schema.String, size: Schema.Number, mediaType: Schema.String, name: Schema.NullOr(Schema.String) }),
  ),
  read: Schema.Struct({ url: Schema.String, expiresAt: Schema.Number }),
})

const decodeBegin = Schema.decodeUnknownEffect(Schema.fromJsonString(Begin))
const decodeRefusal = Schema.decodeUnknownEffect(Schema.fromJsonString(Refusal))
const decodeCompleted = Schema.decodeUnknownEffect(Schema.fromJsonString(Completed))

/** RFC 3986 percent-encoding as AWS applies it; a bare `encodeURIComponent` leaves `!'()*`. */
const encodeSegment = (value: string) => encodeURIComponent(value).replace(/[!'()*]/gu, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)

/** The canonical query AWS signs: a presigned URL's parameters, sorted by name then value, minus the signature. */
const canonicalQueryOf = (url: URL) =>
  [...url.searchParams.entries()]
    .filter(([name]) => name !== 'X-Amz-Signature')
    .map(([name, value]) => [encodeSegment(name), encodeSegment(value)] as const)
    .sort(([leftName, leftValue], [rightName, rightValue]) =>
      leftName === rightName ? (leftValue < rightValue ? -1 : leftValue > rightValue ? 1 : 0) : leftName < rightName ? -1 : 1,
    )
    .map(([name, value]) => `${name}=${value}`)
    .join('&')

/**
 * The signature AWS's documentation specifies for a presigned URL, recomputed here from the URL alone (plus the headers
 * the URL declares signed), so the upload route's helper is checked against the algorithm instead of against itself.
 */
const expectedSignatureOf = (url: URL, method: string, headers: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const digest = yield* Digest.Digest
    const mac = yield* Mac.Mac
    const utf8 = new TextEncoder()
    const amzDate = url.searchParams.get('X-Amz-Date') ?? assert.fail('the presigned URL carries no X-Amz-Date')
    const credential = url.searchParams.get('X-Amz-Credential') ?? assert.fail('the presigned URL carries no X-Amz-Credential')
    const scope = credential.split('/').slice(1).join('/')
    const signedHeaders = url.searchParams.get('X-Amz-SignedHeaders') ?? assert.fail('the presigned URL carries no X-Amz-SignedHeaders')
    const signed = Object.fromEntries(signedHeaders.split(';').map(name => [name, (name === 'host' ? url.host : (headers[name] ?? '')).trim()] as const))
    const canonicalRequest = [
      method.toUpperCase(),
      url.pathname.split('/').map(encodeSegment).join('/'),
      canonicalQueryOf(url),
      Object.keys(signed)
        .sort()
        .map(name => `${name}:${signed[name] ?? ''}\n`)
        .join(''),
      signedHeaders,
      'UNSIGNED-PAYLOAD',
    ].join('\n')
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, yield* digest.digestHex(Digest.sha256, utf8.encode(canonicalRequest))].join('\n')
    const hmac = (key: Uint8Array, data: string) => Effect.flatMap(Mac.key(Mac.hmacSha256, key), key => mac.sign(key, utf8.encode(data)))
    const [date = '', region = '', service = ''] = scope.split('/')
    const dateKey = yield* hmac(utf8.encode(`AWS4${credentials.secretAccessKey}`), date)
    const regionKey = yield* hmac(dateKey, region)
    const serviceKey = yield* hmac(regionKey, service)
    const signingKey = yield* hmac(serviceKey, 'aws4_request')
    return Hex.encode(yield* hmac(signingKey, stringToSign))
  })

/** The generated entry: the upload routes on a real bucket binding, with an artifact recorder the test can check. */
const entrySource = (workerApp: string) => `import { makeWorkerApp } from '${workerApp}'

const hex = bytes => [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')

export class UploadsObject {
  constructor(state, env) {
    this.storage = state.storage
    this.env = env
    this.app = undefined
  }

  fetch(request) {
    this.app ??= makeWorkerApp({
      storage: this.storage,
      token: this.env.NOTRECODE_TOKEN ?? '',
      participantId: 'local-test',
      uploads: {
        bucket: this.env.UPLOADS,
        bucketName: 'maocode-uploads-local',
        accessKeyId: '${credentials.accessKeyId}',
        secretAccessKey: '${credentials.secretAccessKey}',
        maxBytes: ${String(maxBytes)},
        // What a deployment passes: the kernel's artifact catalog reading the object back. Here it is a plain
        // content address, so the test proves the bytes R2 holds are the bytes it uploaded.
        record: async upload => {
          const object = await this.env.UPLOADS.get(upload.key)
          const stored = new Uint8Array(await object.arrayBuffer())
          const id = \`sha256:\${hex(new Uint8Array(await crypto.subtle.digest('SHA-256', stored)))}\`
          return { id, uri: \`artifact:\${id}\`, size: stored.length, mediaType: upload.mediaType, name: upload.name }
        },
      },
    })
    return this.app.handler(request)
  }
}

export default {
  fetch: (request, env) => env.THREADS.getByName('default').fetch(request),
}
`

describe('uploads: presigned R2 PUT on the hosted Worker', () => {
  it.layer(Layer.mergeAll(NodeServices.layer, crypto), { excludeTestServices: true })(it => {
    it.effect(
      'signs a size-capped PUT, stores the bytes in R2, records the artifact and refuses over-size bodies',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-uploads-workerd-' })
          const workerApp = yield* path.fromFileUrl(new URL('../src/worker-app.ts', import.meta.url))
          const entry = path.join(directory, 'entry.js')
          yield* fs.writeFileString(entry, entrySource(workerApp))
          const bundle = yield* bundleWorker({ entry, file: path.join(directory, 'worker.js'), minify: true })
          assert.deepStrictEqual(bundle.imports, [], 'the uploads Worker bundle has no external imports, node: included')

          const config = path.join(directory, 'wrangler.json')
          yield* fs.writeFileString(
            config,
            JSON.stringify({
              name: 'maocode-uploads-test',
              main: 'worker.js',
              compatibility_date: '2026-11-01',
              no_bundle: true,
              durable_objects: { bindings: [{ name: 'THREADS', class_name: 'UploadsObject' }] },
              migrations: [{ tag: 'v1', new_sqlite_classes: ['UploadsObject'] }],
              r2_buckets: [{ binding: 'UPLOADS', bucket_name: 'maocode-uploads-local' }],
              vars: { NOTRECODE_TOKEN: token },
            }),
          )
          const persist = path.join(directory, 'state')

          yield* withWorkerd({ config, persist }, worker =>
            Effect.gen(function* () {
              const anonymous = yield* call(worker, '/uploads', { method: 'POST', body: JSON.stringify({ size: 4, mediaType: 'text/plain' }) })
              assert.strictEqual(anonymous.status, 401, 'an upload start needs the bearer token')

              const overSize = yield* call(worker, '/uploads', {
                method: 'POST',
                token,
                body: JSON.stringify({ size: maxBytes * 2, mediaType: 'text/plain' }),
                headers: { 'content-type': 'application/json' },
              })
              assert.strictEqual(overSize.status, 413, 'a body twice the cap is refused before anything is signed')
              assert.notInclude(overSize.body, 'X-Amz-Signature', 'a refused upload gets no URL')
              assert.include((yield* decodeRefusal(overSize.body)).hint, 'smaller')

              const begun = yield* call(worker, '/uploads', {
                method: 'POST',
                token,
                body: JSON.stringify({ size: bytes.byteLength, mediaType: 'text/plain', name: 'note.txt' }),
                headers: { 'content-type': 'application/json' },
              })
              assert.strictEqual(begun.status, 200)
              const upload = yield* decodeBegin(begun.body)
              assert.strictEqual(upload.method, 'PUT')
              assert.deepStrictEqual(upload.headers, { 'content-type': 'text/plain' }, 'the content type is pinned by the signature')
              assert.match(upload.key, /^uploads\/local-test\/[0-9a-f]{32}$/u, 'the key is scoped to the caller')

              const signedUrl = new URL(upload.url)
              assert.strictEqual(signedUrl.host, 'maocode.local', 'without an R2 endpoint the Worker serves the PUT itself')
              assert.strictEqual(signedUrl.pathname, `/uploads/local-test/${upload.key.slice(upload.key.lastIndexOf('/') + 1)}`)
              assert.strictEqual(signedUrl.searchParams.get('X-Amz-Algorithm'), 'AWS4-HMAC-SHA256')
              assert.isAtMost(Number(signedUrl.searchParams.get('X-Amz-Expires')), 600, 'a presigned URL lives at most ten minutes')
              assert.strictEqual(signedUrl.searchParams.get('X-Amz-SignedHeaders'), 'content-type;host')
              // The expiry is the URL's own issue time plus its declared lifetime: no wall clock in the assertion.
              const issuedAt = Date.parse(
                `${(signedUrl.searchParams.get('X-Amz-Date') ?? '').replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/u, '$1-$2-$3T$4:$5:$6Z')}`,
              )
              // The lifetime is the URL's declared one, whatever the millisecond the clock was read at.
              assert.strictEqual(Number(signedUrl.searchParams.get('X-Amz-Expires')), 300, 'the default lifetime is five minutes')
              assert.isAtLeast(upload.expiresAt - issuedAt, 299_000)
              assert.isAtMost(upload.expiresAt - issuedAt, 301_000)
              assert.strictEqual(
                signedUrl.searchParams.get('X-Amz-Signature'),
                yield* expectedSignatureOf(signedUrl, 'PUT', { 'content-type': 'text/plain' }),
                'the URL carries the signature AWS prescribes for it',
              )

              const tampered = new URL(upload.url)
              const signature = tampered.searchParams.get('X-Amz-Signature') ?? ''
              tampered.searchParams.set('X-Amz-Signature', `${signature.slice(0, -1)}${signature.endsWith('0') ? '1' : '0'}`)
              const forged = yield* call(worker, tampered.href, { method: 'PUT', body: bytes, headers: { 'content-type': 'text/plain' } })
              assert.strictEqual(forged.status, 403, 'a signature that was not signed here is refused')

              const wrongType = yield* call(worker, upload.url, { method: 'PUT', body: bytes, headers: { 'content-type': 'application/json' } })
              assert.strictEqual(wrongType.status, 403, 'the content type is pinned: another one is not the signed request')

              const early = yield* call(worker, `/uploads/local-test/${upload.key.slice(upload.key.lastIndexOf('/') + 1)}/complete`, {
                method: 'POST',
                token,
              })
              assert.strictEqual(early.status, 404, 'completing before the bytes are there records nothing')
              assert.include((yield* decodeRefusal(early.body)).hint, 'PUT', 'the refusal names the step that is missing')

              const put = yield* call(worker, upload.url, { method: 'PUT', body: bytes, headers: { 'content-type': 'text/plain' } })
              assert.strictEqual(put.status, 200)

              const foreign = yield* call(worker, `/uploads/someone-else/${upload.key.slice(upload.key.lastIndexOf('/') + 1)}/complete`, {
                method: 'POST',
                token,
              })
              assert.strictEqual(foreign.status, 403, 'a key is never signed or completed for another participant')

              const completed = yield* call(worker, `/uploads/local-test/${upload.key.slice(upload.key.lastIndexOf('/') + 1)}/complete`, {
                method: 'POST',
                token,
                body: JSON.stringify({ name: 'note.txt' }),
                headers: { 'content-type': 'application/json' },
              })
              assert.strictEqual(completed.status, 200)
              const record = yield* decodeCompleted(completed.body)
              assert.deepStrictEqual(record.upload, { key: upload.key, size: bytes.byteLength, mediaType: 'text/plain', name: 'note.txt' })
              const digest = yield* Effect.flatMap(Digest.Digest, digest => digest.digestHex(Digest.sha256, bytes))
              assert.deepStrictEqual(
                record.artifact,
                {
                  id: `sha256:${digest}`,
                  uri: `artifact:sha256:${digest}`,
                  size: bytes.byteLength,
                  mediaType: 'text/plain',
                  name: 'note.txt',
                },
                'the artifact reports the digest, the size and the type of the bytes R2 holds',
              )

              const read = yield* call(worker, record.read.url, { method: 'GET' })
              assert.strictEqual(read.status, 200)
              assert.strictEqual(read.body, new TextDecoder().decode(bytes), 'the presigned GET hands the same bytes back')
              assert.strictEqual(read.contentType, 'text/plain')

              const tooBig = yield* call(worker, '/uploads', {
                method: 'POST',
                token,
                body: JSON.stringify({ size: maxBytes, mediaType: 'text/plain' }),
                headers: { 'content-type': 'application/json' },
              })
              const oversized = yield* decodeBegin(tooBig.body)
              const refused = yield* call(worker, oversized.url, {
                method: 'PUT',
                body: new Uint8Array(maxBytes * 2),
                headers: { 'content-type': 'text/plain' },
              })
              assert.strictEqual(refused.status, 413, 'a body larger than the cap never reaches R2')
            }),
          )
        }),
      // A fresh bundle, one workerd boot with a new Durable Object database, and one signing round trip per request.
      20_000,
    )
  })
})
