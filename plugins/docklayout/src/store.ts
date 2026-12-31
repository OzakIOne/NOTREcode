import type { OperationDef } from '@notrecode/kernel/operation'
import type { ClientError } from '@notrecode/web-plugin/errors'
import { pageCode } from '@notrecode/web-plugin/page-part'
import { Context, Effect } from 'effect'
import type { LayoutDocumentMissing, LayoutPresetMissing, LayoutStorageFailure } from '@notrecode/runtime-contracts/layout-operations'
import type { PresetShape, LayoutDocument, LayoutDocumentInvalid } from '@notrecode/runtime-contracts/layout'
import type { SaveState } from './save-revision.ts'

/**
 * What a layout store call can fail with: the `docklayout.*` operation's own typed failure, or the transport's
 * (`Disconnected` when the connection drops). A caller can `catchTag` one and decide for itself; the words for each, and
 * what the layout does next, live in `ui/update.ts` (`storeNotices`), once for every store.
 */
export type LayoutStoreFailure = LayoutStorageFailure | LayoutPresetMissing | LayoutDocumentMissing | LayoutDocumentInvalid | ClientError

/**
 * Where the layout reads and writes its layout. The shell provides `kernelStore` (the `docklayout.*`
 * operations over its kernel connection); `browserStore` keeps it in `localStorage` for a page without a kernel
 * (the package demo, `browser-store.ts`). Both import what they need on first use, so providing one at boot costs the entry chunk
 * nothing.
 */
export interface LayoutStoreShape {
  readonly load: Effect.Effect<LayoutDocument | null, LayoutStoreFailure>
  /** Nothing when the save was taken; `ServerLayoutStands` when the store kept a newer layout another tab wrote. */
  readonly save: (document: LayoutDocument) => Effect.Effect<void | ServerLayoutStands, LayoutStoreFailure>
  /** Named layouts shared by the user's devices; a store without them hides the menu's Layouts section. */
  readonly presets?: PresetStore
}

interface PresetStore {
  readonly list: Effect.Effect<ReadonlyArray<{ readonly name: string; readonly panels: number; readonly shape?: PresetShape | undefined }>, LayoutStoreFailure>
  readonly get: (name: string) => Effect.Effect<LayoutDocument, LayoutStoreFailure>
  readonly save: (name: string, document: LayoutDocument) => Effect.Effect<void, LayoutStoreFailure>
  readonly remove: (name: string) => Effect.Effect<void, LayoutStoreFailure>
}

/**
 * A save the store did not apply: the stored layout had moved on since this page read it (another tab of the same device
 * saved), and that layout stands over this page's (council 2026-12-31, pgsvhdn3: a layout is not content, so no notice).
 * `document` is what the store holds now, `null` when it holds none.
 */
export interface ServerLayoutStands {
  readonly _tag: 'ServerLayoutStands'
  readonly document: LayoutDocument | null
}

/** What a save answered: `stood` is the layout another tab saved, which the caller draws; anything else was taken. */
export class SaveOutcome {
  static readonly stood = (outcome: void | ServerLayoutStands): outcome is ServerLayoutStands => outcome !== undefined
}

/** What the store held at the last load or save: the revision the next save is made on, and the id of the save that wrote it. */
export interface StoredRevision {
  readonly revision: number
  readonly saveId: string | null
}

/** `kernelStore`: saves name the revision they were made on, and a caller may choose a save's id (`saveAs`). */
export interface KernelLayoutStore extends LayoutStoreShape {
  /** `undefined` until a load or a save answered. */
  readonly stored: () => StoredRevision | undefined
  /** `save` under an id the caller chose: a copy kept before sending names it, so the next load can tell it arrived. */
  readonly saveAs: (document: LayoutDocument, saveId: string) => Effect.Effect<void | ServerLayoutStands, LayoutStoreFailure>
  /** A save this page sent another way (a keepalive request as the tab closed): finding it stored is no conflict. */
  readonly sentElsewhere: (saveId: string) => void
}

/** How many of its own save ids a page remembers: enough for the saves in flight, and the one a closing tab sent. */
const ownIdsKept = 16

export class LayoutStore extends Context.Service<LayoutStore, LayoutStoreShape>()('notrecode/layout/LayoutStore') {}

/**
 * A kernel call as the transport client (or the kernel itself) makes it: the operation's own error, or the transport's.
 * `ClientError` comes from `@notrecode/web-plugin/errors`, a dependency this package already has, so the layout bundle
 * never carries the transport runtime.
 */
export type Invoke = <I, O, E>(operation: OperationDef<I, O, E, 'query' | 'mutation'>, input: I) => Effect.Effect<O, E | ClientError>

/** The detail of a failure, for the sentence `ui/update.ts` wraps around it. */
export const describe = (error: unknown): string =>
  typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string' ? error.message : String(error)

const contracts = pageCode(() => import('@notrecode/runtime-contracts/layout-operations'))
const presetCalls = pageCode(() => import('./preset-calls.ts'))
const saves = pageCode(() => import('./save-revision.ts'))

export const kernelStore = (options: { readonly device: string; readonly invoke: Invoke }): KernelLayoutStore => {
  const state: SaveState = { known: undefined, own: [] }
  const remember = (saveId: string) => {
    if (!state.own.includes(saveId)) state.own.push(saveId)
    if (state.own.length > ownIdsKept) state.own.shift()
  }
  // The whole save path (the revision check, the save ids, `Intent`) is loaded on the first save, not with the entry.
  const saveAs = (document: LayoutDocument, saveId: string): Effect.Effect<void | ServerLayoutStands, LayoutStoreFailure> =>
    saves.pipe(Effect.flatMap(revision => revision.saveRevision(options, contracts, state, remember, document, saveId)))

  return {
    load: contracts.pipe(
      Effect.flatMap(module => options.invoke(module.layoutGet, { device: options.device })),
      Effect.tap(stored => Effect.sync(() => (state.known = { revision: stored.revision, saveId: stored.saveId }))),
      Effect.map(stored => stored.document),
    ),
    save: document => saves.pipe(Effect.flatMap(revision => saveAs(document, revision.freshSaveId()))),
    saveAs,
    stored: () => state.known,
    sentElsewhere: remember,
    presets: {
      list: presetCalls.pipe(Effect.flatMap(calls => calls.PresetCalls.list(options.invoke))),
      get: name => presetCalls.pipe(Effect.flatMap(calls => calls.PresetCalls.get(options.invoke, name))),
      save: (name, document) => presetCalls.pipe(Effect.flatMap(calls => calls.PresetCalls.save(options.invoke, name, document))),
      remove: name => presetCalls.pipe(Effect.flatMap(calls => calls.PresetCalls.remove(options.invoke, name))),
    },
  }
}
