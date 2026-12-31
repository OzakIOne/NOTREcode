import type { HttpMountModule } from '@notrecode/transport/http-mount'
import type { PeerClientModule } from '@notrecode/runtime-contracts/services'

// oxlint-disable-next-line antislop/no-unsafe-dictionary-type -- a module imported by path has no static export types; `distribution-entries.ts` narrows each export before use
export type EntryModule = Readonly<Record<string, unknown>>

/** One HTTP route a plugin's manifest declares (`notrecode.mounts`), its module loaded only when the server binds. */
export interface DistributionMount {
  readonly plugin: string
  readonly prefix: `/${string}`
  readonly load: () => Promise<HttpMountModule>
}

/** One plugin package a release build ships with a built-in entry: its id and name, the chunks of its `./builtin` module, its routes and its peer client. */
export interface BundledEntryModule {
  readonly id: string
  readonly package: string
  readonly load: () => Promise<EntryModule>
  readonly mounts: ReadonlyArray<DistributionMount>
  /** The module of `notrecode.peerClient`, for the one plugin that declares it. */
  readonly peerClient?: () => Promise<PeerClientModule>
}

/**
 * The distribution's plugin index as a release build embeds it: `apps/cli/build.ts` replaces this module with the
 * default profile's packages, each with the `import()` of its entry chunk and of its routes' and peer client's chunks (a bundler cannot follow `import(path)`). A
 * source run reads `null` and indexes the checkout's plugin packages instead (`distribution-entries.ts`).
 */
export const bundledDistribution: ReadonlyArray<BundledEntryModule> | null = null
