import type { DurableObjectStorage } from '@cloudflare/workers-types'
import { EventBuses, type EventBus } from '@notrecode/events-bus'
import type { Plugin } from '@notrecode/kernel/plugin'
import { hostedKernel } from '@notrecode/runtime/hosted'
import { durableObject } from '@notrecode/storage/durable-object'
import { type Authenticated, layerStaticTokens, makeTransportApp } from '@notrecode/transport/server'
import { Effect, Layer } from 'effect'
import { HttpRouter } from 'effect/http'
import type { SqlClient } from 'effect/sql'

/** What the host sends in place of the caller's own bearer token, so plugin code never sees the installation's token. */
export const hostCredential = 'from-the-host'

export interface PluginObjectOptions {
  readonly plugins: ReadonlyArray<Plugin<SqlClient.SqlClient | EventBus>>
  readonly expose: ReadonlyArray<string>
  /**
   * The migration ids each plugin of this bundle knows. A database that holds another one was written by newer code, and
   * this version then reports itself unfit instead of failing on the first query. Left out, nothing is compared.
   */
  readonly migrations?: Readonly<Record<string, ReadonlyArray<string>>>
  /** Served at `GET /page`. */
  readonly page?: string
}

const makeApp = (options: PluginObjectOptions, storage: DurableObjectStorage) => {
  const caller: Authenticated = { participant: { id: 'plugin-host', kind: 'service' }, scope: {} }
  const kernel = hostedKernel({ plugins: options.plugins, storage: durableObject(storage), bus: EventBuses.layerInProcess() })
  const route = HttpRouter.add('*', '/*', () => Effect.flatMap(makeTransportApp({ expose: options.expose, health: true }), handler => handler))
  return HttpRouter.toWebHandler(route.pipe(Layer.provideMerge(Layer.merge(kernel, layerStaticTokens(new Map([[hostCredential, caller]]))))), {
    disableLogger: true,
  })
}

/** The class one plugin bundle exports as `PluginObject`: our kernel over the database of the facet it runs in. */
export const pluginObject = (options: PluginObjectOptions) =>
  class {
    readonly #storage: DurableObjectStorage
    #app: ReturnType<typeof makeApp> | undefined

    constructor(state: { readonly storage: DurableObjectStorage }) {
      this.#storage = state.storage
    }

    async fetch(request: Request): Promise<Response> {
      const path = new URL(request.url).pathname
      if (path === '/page' && options.page !== undefined) return new Response(options.page, { headers: { 'content-type': 'text/html; charset=utf-8' } })
      this.#app ??= makeApp(options, this.#storage)
      const answer = await this.#app.handler(request)
      if (path !== '/health' || !answer.ok) return answer
      const unknown = this.#unknownMigrations()
      return unknown.length === 0
        ? answer
        : Response.json({ error: `this version does not know the database steps ${unknown.join(', ')}, which newer code applied` }, { status: 409 })
    }

    #unknownMigrations(): ReadonlyArray<string> {
      const known = options.migrations
      if (known === undefined) return []
      const applied = this.#storage.sql.exec<{ plugin: string; id: string }>('SELECT plugin, id FROM _migrations').toArray()
      return applied.filter(step => known[step.plugin]?.includes(step.id) !== true).map(step => `${step.plugin}/${step.id}`)
    }
  }
