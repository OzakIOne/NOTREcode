import type { R2Bucket } from '@cloudflare/workers-types'
import { isCacheKey } from '@maocode/runtime-contracts/cache-key'
import { sameToken } from '@maocode/runtime-contracts/tokens'

/**
 * The result cache as a Worker: Turborepo's `/v8/artifacts/:hash` API (GET/HEAD/PUT) in front of one R2 bucket, under a
 * `cache/` prefix so the release mirror's lifecycle rules stay separate. The prototype's `tooling/cache/store.ts` speaks
 * this API unchanged (`httpStore`), so a Worker deploy needs no client code at all.
 *
 * Bodies stream straight through: a `PUT` hands the request stream to R2 and a `GET` hands the object's stream back, so
 * no deployment needs a filesystem (the reason `deploy/` exists for Workers). One entry is one small JSON document, so
 * R2's single-object PUT covers it and no multipart upload is involved.
 *
 * Two bearer tokens: a read token for GET/HEAD, a write token for PUT (a writer may always read back what it wrote).
 * Both are Worker secret bindings, bound by the deployment from `secret:` aliases; an empty binding refuses its methods
 * rather than accepting anything, and neither value ever appears in a response or a log line.
 */

const artifactPrefix = '/v8/artifacts/'
const defaultPrefix = 'cache/'

const bearerOf = (request: CacheRequest): string => {
  const header = request.headers.get('authorization') ?? ''
  return header.startsWith('Bearer ') ? header.slice('Bearer '.length) : ''
}

/** The only three answers this API writes, none of which ever holds a token. */
type CacheAnswer = { readonly error: string } | { readonly key: string } | { readonly status: 'ok' }

const json = (status: number, body: CacheAnswer, headers: Readonly<Record<string, string>> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

/** The value `R2Bucket.put` takes as a body: the request's stream goes over as it arrives, never buffered. */
type CacheBody = Parameters<R2Bucket['put']>[1]

/** What the handler reads of a request: a `Request` in workerd, and one a test can build without a socket. */
interface CacheRequest {
  readonly method: string
  readonly url: string
  readonly headers: Pick<Headers, 'get'>
  readonly body: CacheBody
}

/** `R2Bucket.head` returns no body while `get` does; the two share the metadata. */
type StoredObject = Awaited<ReturnType<R2Bucket['head']>>

/** The response body of a `get`, which is a `ReadableStream<Uint8Array>` in workerd; a `head` answer has none. */
const yieldBody = (object: StoredObject): ReadableStream<Uint8Array> | undefined => {
  if (object === null || !('body' in object)) return undefined
  const body: unknown = object.body
  // SAFETY: workerd types `R2ObjectBody.body` as exactly this stream; the check keeps a hostile stub from passing a string.
  return body instanceof ReadableStream ? (body as ReadableStream<Uint8Array>) : undefined
}

export interface CacheWorkerBindings {
  /** The bucket the release mirror already uses, bound as `CACHE`. */
  readonly CACHE: R2Bucket
  /** Bearer token for GET and HEAD. A Worker secret bound from `secret:NOTRECODE_CACHE_READ_TOKEN`. */
  readonly NOTRECODE_CACHE_READ_TOKEN?: string | undefined
  /** Bearer token for PUT. A Worker secret bound from `secret:NOTRECODE_CACHE_WRITE_TOKEN`. */
  readonly NOTRECODE_CACHE_WRITE_TOKEN?: string | undefined
}

export interface CacheWorkerOptions {
  readonly bucket: R2Bucket
  /** Object key prefix inside the bucket. Default `cache/`; it always ends with a slash. */
  readonly prefix?: string | undefined
  readonly readToken?: string | undefined
  readonly writeToken?: string | undefined
}

const withSlash = (prefix: string) => (prefix === '' || prefix.endsWith('/') ? prefix : `${prefix}/`)

/** The `cache/<key>` object a request names, or `undefined` when the path is not one this API serves. */
const objectKeyOf = (input: { readonly prefix: string; readonly request: CacheRequest }): string | undefined => {
  const path = new URL(input.request.url).pathname
  if (!path.startsWith(artifactPrefix)) return undefined
  const key = path.slice(artifactPrefix.length)
  if (!isCacheKey(key)) return undefined
  return `${input.prefix}${key}`
}

/**
 * The Worker's whole behaviour, as one function of its bindings: mount it with `export default { fetch }`, or call it
 * directly from a test with a bucket.
 */
export const makeCacheHandler = (options: CacheWorkerOptions) => {
  const prefix = withSlash(options.prefix ?? defaultPrefix)
  const read = options.readToken ?? ''
  const write = options.writeToken ?? ''
  /** A writer reads back what it wrote; the read token alone never writes. */
  const mayRead = (request: CacheRequest) => sameToken(bearerOf(request), read) || sameToken(bearerOf(request), write)

  return async (request: CacheRequest): Promise<Response> => {
    const path = new URL(request.url).pathname
    if (path === '/health') {
      if (request.method !== 'GET' && request.method !== 'HEAD') return json(405, { error: 'GET /health' })
      return json(200, { status: 'ok' })
    }
    const key = objectKeyOf({ prefix, request })
    if (key === undefined) return json(404, { error: 'GET, HEAD or PUT /v8/artifacts/<hash>' })
    switch (request.method) {
      case 'GET':
      case 'HEAD': {
        if (!mayRead(request)) return json(401, { error: 'a bearer read token is required (Authorization: Bearer <read token>)' })
        const object = request.method === 'HEAD' ? await options.bucket.head(key) : await options.bucket.get(key)
        if (object === null) return json(404, { error: 'no cached entry for this key; run the task to earn one' })
        const metadata = object.httpMetadata?.contentType ?? 'application/octet-stream'
        const duration = object.customMetadata?.['duration']
        // The two things R2 knows about a stored entry: its media type and the duration the writer sent.
        const headers = Object.assign(
          { 'content-type': metadata, 'content-length': String(object.size), 'cache-control': 'private, max-age=31536000, immutable' },
          duration === undefined ? {} : { 'x-artifact-duration': duration },
        )
        if (request.method === 'HEAD') return new Response(null, { status: 200, headers })
        const body = yieldBody(object)
        return body === undefined ? json(404, { error: 'the cached entry has no body; run the task again' }) : new Response(body, { status: 200, headers })
      }
      case 'PUT': {
        if (write === '') return json(500, { error: 'this deployment binds no write token (NOTRECODE_CACHE_WRITE_TOKEN), so nothing can be cached' })
        if (!sameToken(bearerOf(request), write)) return json(401, { error: 'a bearer write token is required (Authorization: Bearer <write token>)' })
        const body = request.body
        if (body === null) return json(400, { error: 'PUT needs a body: the JSON entry for this key' })
        const duration = request.headers.get('x-artifact-duration')
        // SAFETY: workerd types `Request.body` and `R2Bucket.put`'s body as the same stream; the two `ReadableStream`
        // declarations (workers-types and lib.dom) differ only by the BYOB reader overload R2 never asks for.
        await options.bucket.put(key, body as ReadableStream & CacheBody, {
          httpMetadata: { contentType: request.headers.get('content-type') ?? 'application/octet-stream' },
          customMetadata: duration === null ? {} : { duration },
        })
        return json(200, { key: key.slice(prefix.length) })
      }
      default:
        return json(405, { error: `${request.method} is not how the cache is written: use GET, HEAD or PUT` }, { allow: 'GET, HEAD, PUT' })
    }
  }
}

/** `export default` entry: the bindings are the deployment's, resolved from `secret:` aliases before they reach here. */
export default {
  // SAFETY: a `Request` in workerd satisfies every field `CacheRequest` reads; the narrower interface exists so a test can
  // build one without a socket, and the handler only reads method, url, headers and the body stream.
  fetch: (request: Request, env: CacheWorkerBindings): Promise<Response> =>
    makeCacheHandler({ bucket: env.CACHE, readToken: env.NOTRECODE_CACHE_READ_TOKEN, writeToken: env.NOTRECODE_CACHE_WRITE_TOKEN })(request as CacheRequest),
}
