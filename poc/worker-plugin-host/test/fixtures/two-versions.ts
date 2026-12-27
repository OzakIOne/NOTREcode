import type { Loader, Namespace, ObjectState } from '../../src/workers.ts'

interface Env {
  readonly TWO: Namespace
  readonly LOADER: Pick<Loader, 'load'>
}

const counter = (version: string) => `export class Counter {
  constructor(state) { this.sql = state.storage.sql; this.sql.exec('CREATE TABLE IF NOT EXISTS calls (n INTEGER)') }
  fetch() {
    this.sql.exec('INSERT INTO calls VALUES (1)')
    return Response.json({ code: '${version}', calls: this.sql.exec('SELECT count(*) AS n FROM calls').one().n })
  }
}`

/** The smallest question behind an update: can one facet run two versions of its code over one database? */
export class TwoVersions {
  readonly #state: Pick<ObjectState, 'facets'>
  readonly #env: Env
  constructor(state: Pick<ObjectState, 'facets'>, env: Env) {
    this.#state = state
    this.#env = env
  }

  async fetch(): Promise<Response> {
    const ask = async (facet: string, version: string) => {
      const answer = await this.#state.facets
        .get(facet, () => ({
          class: this.#env.LOADER.load({
            compatibilityDate: '2026-11-01',
            mainModule: 'counter.js',
            modules: { 'counter.js': counter(version) },
          }).getDurableObjectClass('Counter'),
        }))
        .fetch(new Request('https://counter/'))
      return await answer.json()
    }
    const oldRuns = await ask('one', 'old')
    const newAsked = await ask('one', 'new')
    const newElsewhere = await ask('two', 'new')
    this.#state.facets.abort('one', new Error('replaced'))
    const newAfterStop = await ask('one', 'new')
    return Response.json({ oldRuns, newAsked, newElsewhere, newAfterStop })
  }
}

export default { fetch: (request: Request, env: Env) => env.TWO.getByName('one').fetch(request) }
