import type { WorkerRpc } from './graph-fetch.ts'

/** What the setup files and the recorders read of `globalThis.__vitest_worker__`, Vitest's state of the worker they run in. */
export interface WorkerState {
  /** The test file the worker is running. */
  readonly filepath?: string | undefined
  /** The module runner reads it at every fetch; `graph-fetch.ts` puts its own in front. */
  rpc?: WorkerRpc
  readonly config?: { readonly root?: string; readonly isolate?: boolean; readonly setupFiles?: ReadonlyArray<string> } | undefined
  readonly evaluatedModules?: {
    /** `promise` is set while a module is loaded: `vi.resetModules()` clears it. */
    readonly fileToModulesMap: Map<string, Set<{ readonly id: string; readonly imports: Set<string>; readonly promise?: Promise<object> | undefined }>>
    getModuleByUrl(url: string): object | undefined
    getModuleById(id: string): { readonly file: string | null } | undefined
    getModuleSourceMapById(id: string): { readonly map: { readonly mappings: string; readonly sourcesContent?: ReadonlyArray<string | null> } } | null
  }
}
