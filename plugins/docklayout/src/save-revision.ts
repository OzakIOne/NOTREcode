import { Intent } from '@notrecode/web-plugin/client'
import type * as Contracts from '@notrecode/runtime-contracts/layout-operations'
import type { LayoutDocument } from '@notrecode/runtime-contracts/layout'
import { Effect } from 'effect'
import type { Invoke, LayoutStoreFailure, ServerLayoutStands, StoredRevision } from './store.ts'

/**
 * The save path of `kernelStore`, loaded on the first save (`store.ts` imports it with `pageCode`): a page's first draw
 * never runs a save, so the revision check and the save ids stay out of the entry chunk.
 */

/** The store's own state, kept by `kernelStore`: the stored revision it last saw, and the save ids this page sent. */
export interface SaveState {
  known: StoredRevision | undefined
  own: Array<string>
}

/** How many of its own save ids a page remembers: enough for the saves in flight, and the one a closing tab sent. */
const ownIdsKept = 16

/** Notes a save id as this page's own: repeats drop, the newest `ownIdsKept` stay. */
const remember = (state: SaveState, saveId: string) => {
  state.own = [...new Set([...state.own, saveId])].slice(-ownIdsKept)
}

/**
 * One save: made on the revision the page last read, and applied only while the stored layout is still at that revision.
 * A stored layout another tab of this device wrote since is kept and returned (`ServerLayoutStands`); a save this page sent
 * itself earlier (a keepalive request as the tab hid) is retried once on top of it, not treated as a conflict.
 */
export const saveRevision = (
  options: { readonly device: string; readonly invoke: Invoke },
  contracts: Effect.Effect<typeof Contracts>,
  state: SaveState,
  document: LayoutDocument,
  // A save the caller did not name gets a fresh id.
  saveId: string = Intent.fresh(),
): Effect.Effect<void | ServerLayoutStands, LayoutStoreFailure> => {
  const attempt = (contracts: typeof Contracts, retried: boolean): Effect.Effect<void | ServerLayoutStands, LayoutStoreFailure> =>
    Effect.gen(function* () {
      remember(state, saveId)
      const base = state.known?.revision
      const answer = yield* options.invoke(contracts.layoutSet, {
        device: options.device,
        document,
        saveId,
        ...(base === undefined ? {} : { base }),
      })
      if (answer.applied) {
        state.known = { revision: answer.revision, saveId }
        return
      }
      const stored = yield* options.invoke(contracts.layoutGet, { device: options.device })
      state.known = { revision: stored.revision, saveId: stored.saveId }
      // This page's own save got there first (sent as the tab hid): not another tab's arrangement, so this one goes on it.
      if (stored.saveId === saveId) return
      if (!retried && stored.saveId !== null && state.own.includes(stored.saveId)) return yield* attempt(contracts, true)
      yield* Effect.logDebug('docklayout: another tab of this device saved since this page read the layout; the stored layout stands').pipe(
        Effect.annotateLogs({ device: options.device, revision: stored.revision }),
      )

      return { _tag: 'ServerLayoutStands' as const, document: stored.document }
    })
  return Effect.flatMap(contracts, module => attempt(module, false))
}
