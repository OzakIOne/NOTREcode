import type { DurableObjectClass, DurableObjectStorage, WorkerLoaderWorkerCode } from '@cloudflare/workers-types'

/** What a Durable Object, a facet and a namespace stub have in common, in the platform-neutral `Request` and `Response`. */
export interface Fetches {
  fetch(request: Request): Promise<Response>
}
interface LoadedWorker {
  getDurableObjectClass(name: string): DurableObjectClass
}
/** The Dynamic Worker binding: `get` keeps an isolate under its id, `load` always starts a new one. */
export interface Loader {
  get(id: string, code: () => WorkerLoaderWorkerCode): LoadedWorker
  load(code: WorkerLoaderWorkerCode): LoadedWorker
}
export interface ObjectState {
  readonly storage: DurableObjectStorage
  readonly facets: {
    get(name: string, start: () => { readonly class: DurableObjectClass }): Fetches
    abort(name: string, reason: Error): void
    delete(name: string): void
    /** In the installed types and runtime; Cloudflare's facets page does not name it. */
    clone(from: string, to: string): void
  }
}
export interface Namespace {
  getByName(name: string): Fetches
}
