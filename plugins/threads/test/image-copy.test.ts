// @vitest-environment node
import { afterAll, assert, beforeAll, beforeEach, describe, it, vi } from '@effect/vitest'
import { Effect, Exit, Schema } from 'effect'
import { ImageActions } from '@notrecode/threads/web/image-actions'

/**
 * Copy image, as the page runs it (owner 2026-01-01, ask 7q2qx5c6): a Copy that said "the image could not be copied:
 * Failed to fetch — download the image instead, or copy it from a page on a secure origin", and now and then did nothing
 * at all.
 *
 * The thread view reads a picture's whole bytes for exactly this action (`attachment-io.ts`, `as: 'bytes'`), so the
 * address a Copy is handed is the picture itself, a `data:` URL. `fetch`ing one is a connection to the page's own data,
 * which the page's policy refuses (`connect-src 'self'`, `page-security-headers.ts`): the browser rejects it with
 * "Failed to fetch" — the one sentence a person read, for a picture Download saves without trouble.
 */

/** What `ClipboardItem` was handed, and what the page's clipboard kept: a browser takes the write and the promise per type. */
interface Kept {
  readonly types: ReadonlyArray<string>
  readonly getType: (type: string) => Promise<Blob>
}

interface Clipboard {
  kept: Kept | undefined
  writes: number
  write: (items: ReadonlyArray<Kept>) => Promise<void>
}

/** Chrome takes the write and keeps the clipboard it had when the item's own promise rejects: no error reaches the page. */
const clipboard: Clipboard = {
  kept: undefined,
  writes: 0,
  write: items => {
    clipboard.writes += 1
    clipboard.kept = items[0]
    return Promise.resolve()
  },
}

/** The browser's own item: the types it holds, and the bytes behind each one, once its promise settles. */
class ClipboardItemStandIn implements Kept {
  readonly held: Record<string, Promise<Blob> | Blob>
  constructor(held: Record<string, Promise<Blob> | Blob>) {
    this.held = held
  }
  get types(): ReadonlyArray<string> {
    return Object.keys(this.held)
  }
  getType(type: string): Promise<Blob> {
    const bytes = this.held[type]
    return bytes === undefined ? Promise.reject(new Error(`no ${type} on this item`)) : Promise.resolve(bytes)
  }
}

const fetched: Array<string> = []

/** What this page may connect to: its own origin, and nothing else — not even the `data:` it already holds. */
const answer = (url: string): Promise<Response> => {
  fetched.push(url)
  if (url.startsWith('data:')) return Promise.reject(new TypeError('Failed to fetch'))
  const html = { 'content-type': 'text/html' }
  if (url.startsWith('/artifacts/gone')) return Promise.resolve(new Response('<h1>no</h1>', { status: 403, headers: html }))
  if (url.startsWith('/artifacts/page')) return Promise.resolve(new Response('<h1>sign in</h1>', { status: 200, headers: html }))
  return Promise.resolve(new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/png' } }))
}

beforeAll(() => {
  vi.stubGlobal('ClipboardItem', ClipboardItemStandIn)
  vi.stubGlobal('navigator', { clipboard })
  vi.stubGlobal('fetch', (url: string) => answer(url))
})

// Test files share a worker: a later file must find the page it expects, not these stand-ins.
afterAll(() => {
  vi.unstubAllGlobals()
})

beforeEach(() => {
  clipboard.kept = undefined
  clipboard.writes = 0
  fetched.length = 0
})

const dataUrlOf = (text: string) => `data:image/png;base64,${btoa(text)}`

/** A refusal as the page shows it: what happened, and the one next step beside it. */
const Refusal = Schema.Struct({ message: Schema.String, hint: Schema.String })

const refused = (exit: Exit.Exit<void, unknown>) => {
  if (Exit.isSuccess(exit)) return assert.fail('expected a refused copy')
  const error = exit.cause.reasons.find(reason => reason._tag === 'Fail')
  if (error?._tag !== 'Fail') return assert.fail('expected a typed failure')
  return Schema.is(Refusal)(error.error) ? error.error : assert.fail('expected a refusal with a line and a next step')
}

describe('copying an image', () => {
  it.effect('takes the bytes the page holds, without asking the network for them', () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(ImageActions.copy(dataUrlOf('picture')))
      assert.isTrue(Exit.isSuccess(exit), 'the picture the page holds is copied')
      assert.deepStrictEqual(fetched, [], 'no request for bytes the page already has')
      const png = yield* Effect.promise(() => clipboard.kept?.getType('image/png') ?? Promise.reject(new Error('nothing was written')))
      assert.strictEqual(png.type, 'image/png')
      assert.strictEqual(yield* Effect.promise(() => png.text()), 'picture', 'the clipboard holds the picture, byte for byte')
    }),
  )

  it.effect('reads an answer that holds no picture as one refusal, naming the answer and the way out', () =>
    Effect.gen(function* () {
      const gone = refused(yield* Effect.exit(ImageActions.copy('/artifacts/gone.png?token=1.a')))
      assert.strictEqual(gone.message, 'the image could not be copied: the server answered 403')
      assert.include(gone.hint, 'download the image instead', 'a refusal always says what to do instead')
      const page = refused(yield* Effect.exit(ImageActions.copy('/artifacts/page.png')))
      assert.strictEqual(page.message, 'the image could not be copied: that address holds no picture')
      assert.include(page.hint, 'download the image instead')
    }),
  )

  it.effect('says why even when the browser takes the write and keeps the clipboard it had', () =>
    Effect.gen(function* () {
      // The write settles as a success here, as Chrome's does once the item's own promise fails: silence would be the only
      // other answer, and a Copy that did nothing is what the owner saw the rest of the time.
      const picture = refused(yield* Effect.exit(ImageActions.copy('/artifacts/page.png')))
      assert.strictEqual(clipboard.writes, 1, 'the write was started inside the click, as Safari needs')
      assert.include(picture.message, 'the image could not be copied', 'the item’s own failure is the line a person reads')
      assert.include(picture.hint, 'download the image instead')
    }),
  )
})
