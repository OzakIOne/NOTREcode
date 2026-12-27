import { WallClock } from '@notrecode/runtime-contracts/wall-clock'
import { Effect } from 'effect'
import { hostCredential } from './plugin-object.ts'
import type { Fetches, Loader, Namespace, ObjectState } from './workers.ts'

interface HostEnv {
  readonly HOST: Namespace
  readonly LOADER: Loader
  readonly HOST_TOKEN: string
}

interface Version {
  readonly id: number
  readonly hash: string
}
interface Live extends Version {
  readonly code: Fetches
  readonly running: Set<Promise<unknown>>
}

const refused = (status: number, error: string) => Response.json({ error }, { status })
const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))
const sha256 = async (text: string) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))), byte => byte.toString(16).padStart(2, '0')).join('')

/** How long an update waits for calls already running in the old version before it stops them. */
const drainMillis = 5_000

/**
 * Hosts plugins as Dynamic Workers. Each plugin is one facet: the code is loaded at runtime from this object's own
 * database, and the facet's SQLite database stays when the code changes.
 */
export class PluginHost {
  readonly #state: ObjectState
  readonly #env: HostEnv
  readonly #live = new Map<string, Live>()
  /** Present while a plugin changes version; calls that arrive meanwhile wait for it instead of failing. */
  readonly #changing = new Map<string, Promise<void>>()
  readonly #publishing = new Set<string>()

  constructor(state: ObjectState, env: HostEnv) {
    this.#state = state
    this.#env = env
    const { sql } = state.storage
    sql.exec('CREATE TABLE IF NOT EXISTS bundles (hash TEXT PRIMARY KEY, code TEXT NOT NULL)')
    sql.exec(
      'CREATE TABLE IF NOT EXISTS versions (plugin TEXT NOT NULL, id INTEGER NOT NULL, hash TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (plugin, id))',
    )
    sql.exec('CREATE TABLE IF NOT EXISTS previews (id INTEGER PRIMARY KEY AUTOINCREMENT, plugin TEXT NOT NULL, hash TEXT NOT NULL)')
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const [, plugin = '', what = '', ...rest] = url.pathname.split('/')
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(plugin)) return refused(404, 'name a plugin: /<plugin>/run/…')
    try {
      if (what === 'run') return await this.#call(plugin, this.#inner(request, url, rest))
      if (what === 'versions' && request.method === 'GET') return Response.json(this.#versions(plugin))
      if (what === 'versions') return await this.#publish(plugin, await this.#keep(await request.text()))
      if (what === 'revert') return await this.#revert(plugin, Number(rest[0]))
      if (what === 'previews' && rest.length === 0) return await this.#preview(plugin, await request.text())
      if (what === 'previews') return await this.#inPreview(plugin, Number(rest[0]), request, url, rest.slice(1))
      return refused(404, 'not found')
    } catch (cause) {
      return refused(500, messageOf(cause))
    }
  }

  #inner(request: Request, url: URL, path: ReadonlyArray<string>): Request {
    const headers = new Headers(request.headers)
    headers.set('authorization', `Bearer ${hostCredential}`)
    return new Request(`https://plugin/${path.join('/')}${url.search}`, { method: request.method, headers, body: request.body })
  }

  async #keep(code: string): Promise<string> {
    const hash = await sha256(code)
    this.#state.storage.sql.exec('INSERT OR IGNORE INTO bundles VALUES (?, ?)', hash, code)
    return hash
  }

  #versions(plugin: string): ReadonlyArray<Version> {
    return this.#state.storage.sql.exec<{ id: number; hash: string }>('SELECT id, hash FROM versions WHERE plugin = ? ORDER BY id DESC', plugin).toArray()
  }

  #start(facet: string, plugin: string, hash: string): Fetches {
    return this.#state.facets.get(facet, () => ({
      class: this.#env.LOADER.get(`${plugin}:${hash}`, () => ({
        compatibilityDate: '2026-11-01',
        mainModule: 'plugin.js',
        modules: { 'plugin.js': this.#state.storage.sql.exec<{ code: string }>('SELECT code FROM bundles WHERE hash = ?', hash).one().code },
        env: {},
        globalOutbound: null,
      })).getDurableObjectClass('PluginObject'),
    }))
  }

  /** Why this code cannot serve, or `undefined` when it answered its health check. */
  async #unfit(code: Fetches): Promise<string | undefined> {
    try {
      const answer = await code.fetch(new Request('https://plugin/health'))
      return answer.ok ? undefined : await answer.text()
    } catch (cause) {
      return messageOf(cause)
    }
  }

  /** Starts `hash` on a throwaway copy of the live data and asks whether it serves. The live version keeps answering. */
  async #try(plugin: string, hash: string): Promise<string | undefined> {
    const trial = `trial-${WallClock.randomId()}`
    if (this.#versions(plugin).length > 0) this.#state.facets.clone(`live-${plugin}`, trial)
    try {
      return await this.#unfit(this.#start(trial, plugin, hash))
    } finally {
      this.#state.facets.delete(trial)
    }
  }

  async #publish(plugin: string, hash: string): Promise<Response> {
    if (this.#publishing.has(plugin)) return refused(409, 'another version is being published; try again when it has ended')
    this.#publishing.add(plugin)
    try {
      const started = WallClock.currentTimeMillis()
      const unfit = await this.#try(plugin, hash)
      if (unfit !== undefined) return refused(422, unfit)
      const checked = WallClock.currentTimeMillis()
      const failed = await this.#swap(plugin, hash)
      if (failed !== undefined) return refused(422, failed)
      return Response.json({ version: this.#versions(plugin)[0]?.id, checkMillis: checked - started, swapMillis: WallClock.currentTimeMillis() - checked })
    } finally {
      this.#publishing.delete(plugin)
    }
  }

  /**
   * One facet runs one class at a time, so the old code stops before the new code opens the same database. The new code
   * was already loaded and checked on a copy, calls that arrive wait, and running calls finish first.
   */
  async #swap(plugin: string, hash: string): Promise<string | undefined> {
    const facet = `live-${plugin}`
    const old = this.#live.get(plugin)
    const previous = this.#versions(plugin)[0]
    const { promise, resolve } = Promise.withResolvers<void>()
    this.#changing.set(plugin, promise)
    try {
      if (old !== undefined)
        await Effect.runPromise(
          Effect.timeoutOption(
            Effect.promise(() => Promise.allSettled(old.running)),
            drainMillis,
          ),
        )
      this.#state.facets.abort(facet, new Error('this version was replaced'))
      this.#live.delete(plugin)
      const failed = await this.#unfit(this.#start(facet, plugin, hash))
      if (failed !== undefined) {
        this.#state.facets.abort(facet, new Error('this version did not start'))
        return failed
      }
      this.#state.storage.sql.exec('INSERT INTO versions VALUES (?, ?, ?, ?)', plugin, (previous?.id ?? 0) + 1, hash, WallClock.currentTimeMillis())
      return undefined
    } finally {
      const now = this.#versions(plugin)[0] ?? previous
      if (now !== undefined) this.#serve(plugin, now)
      this.#changing.delete(plugin)
      resolve()
    }
  }

  #serve(plugin: string, version: Version): Live {
    const live: Live = { id: version.id, hash: version.hash, code: this.#start(`live-${plugin}`, plugin, version.hash), running: new Set() }
    this.#live.set(plugin, live)
    return live
  }

  /** Going back publishes the old code again as a new version: the code changes, the data stays as it is now. */
  async #revert(plugin: string, id: number): Promise<Response> {
    const version = this.#versions(plugin).find(candidate => candidate.id === id)
    return version === undefined ? refused(404, `${plugin} has no version ${id}`) : await this.#publish(plugin, version.hash)
  }

  async #call(plugin: string, request: Request): Promise<Response> {
    await this.#changing.get(plugin)
    const newest = this.#versions(plugin)[0]
    if (newest === undefined) return refused(404, `${plugin} is not installed here`)
    const live = this.#live.get(plugin) ?? this.#serve(plugin, newest)
    const answer = live.code.fetch(request).then(async response => {
      const headers = new Headers(response.headers)
      headers.set('x-plugin-version', String(live.id))
      return new Response(await response.arrayBuffer(), { status: response.status, headers })
    })
    live.running.add(answer)
    try {
      return await answer
    } finally {
      live.running.delete(answer)
    }
  }

  async #preview(plugin: string, code: string): Promise<Response> {
    const hash = await this.#keep(code)
    const { id } = this.#state.storage.sql.exec<{ id: number }>('INSERT INTO previews (plugin, hash) VALUES (?, ?) RETURNING id', plugin, hash).one()
    const started = WallClock.currentTimeMillis()
    this.#state.facets.clone(`live-${plugin}`, `preview-${id}`)
    const unfit = await this.#unfit(this.#start(`preview-${id}`, plugin, hash))
    if (unfit === undefined) return Response.json({ preview: id, startMillis: WallClock.currentTimeMillis() - started })
    this.#drop(id)
    return refused(422, unfit)
  }

  async #inPreview(plugin: string, id: number, request: Request, url: URL, path: ReadonlyArray<string>): Promise<Response> {
    const [preview] = this.#state.storage.sql.exec<{ hash: string }>('SELECT hash FROM previews WHERE id = ? AND plugin = ?', id, plugin).toArray()
    if (preview === undefined) return refused(404, `${plugin} has no preview ${id}`)
    if (request.method !== 'DELETE') return await this.#start(`preview-${id}`, plugin, preview.hash).fetch(this.#inner(request, url, path))
    this.#drop(id)
    return Response.json({ dropped: id })
  }

  #drop(id: number) {
    this.#state.facets.delete(`preview-${id}`)
    this.#state.storage.sql.exec('DELETE FROM previews WHERE id = ?', id)
  }
}

/** Every call needs the host's token, except the page itself, which carries no data. */
export default {
  fetch: async (request: Request, env: HostEnv): Promise<Response> => {
    const page = request.method === 'GET' && new URL(request.url).pathname.endsWith('/run/page')
    if (!page && (env.HOST_TOKEN === '' || request.headers.get('authorization') !== `Bearer ${env.HOST_TOKEN}`)) return refused(401, 'send the host token')
    return await env.HOST.getByName('default').fetch(request)
  },
}
