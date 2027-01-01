import type { KernelLayoutStore, LayoutStoreShape, ServerLayoutStands } from '@notrecode/docklayout'
import type { UnsentLayout as Pending } from '@notrecode/docklayout/ui/update'
import { LayoutDocument, type LayoutDocument as LayoutDocumentType } from '@notrecode/runtime-contracts/layout'
import { Intent } from '@notrecode/web-plugin/client'
import { Deferred, Effect, Option, Schema } from 'effect'

/**
 * A layout change made in the last 400 ms before a reload or a tab close was lost: the page saves a while after the last
 * change (`docklayout-save`), and the page ended first (pgsvhdn3; council 2026-12-31). So the change still waiting is sent at
 * once as the tab hides — over the socket while the page lives on, with a keepalive request as it goes (`pagehide`) — and
 * a copy of it is kept for this tab alone (sessionStorage) until the server answered. The load after a reload settles
 * that copy: the server already holds it (its save id), or nothing was written since it was made (its base revision) and
 * it is sent now, or another tab of this device saved since and the server's layout stands, with a debug line and no
 * notice. The shared copy of `drawn-layout.ts` stays the last layout the server took.
 */

/** Per participant and device, like the drawn copy; in this tab's own storage, so two tabs never read each other's. */
const prefix = 'notrecode.layout.unsent'

/** The operation a keepalive request names: the store's own `docklayout.set`, whose contract this page loads lazily. */
const saveOperation = 'docklayout.set'

const Copy = Schema.Struct({ saveId: Schema.String, base: Schema.Int, document: LayoutDocument })
type Copy = typeof Copy.Type
const decodeCopy = Schema.decodeUnknownOption(Schema.fromJsonString(Copy))
const encodeCopy = Schema.encodeUnknownOption(Schema.fromJsonString(Copy))
/** The body of the keepalive `docklayout.set`: its input, encoded as the socket would. */
const encodeSave = Schema.encodeUnknownOption(Schema.fromJsonString(Schema.Struct({ device: Schema.String, ...Copy.fields })))

/** Two documents are the same arrangement when the schema that typed them says so, whatever their key order. */
const sameDocument = Schema.toEquivalence(LayoutDocument)

/** The part of `sessionStorage` the copy needs, so a test hands each tab its own. */
export type TabStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

/** Sends one operation call, its input already encoded as JSON, that outlives the page; `keepalive-invoke.ts` in the page. */
export type KeepaliveSend = (call: { readonly operation: string; readonly body: string }) => void

/** A flush over the socket: the copy it sent, and the answer a later save of the same document waits on. */
interface Flushing {
  readonly copy: Copy
  readonly outcome: Deferred.Deferred<void | ServerLayoutStands, unknown>
  done: boolean
}

/** One tab's unsent change over the kernel store: `store` is what the page uses, `hidden` and `closing` its two flushes. */
export interface TabLayout {
  readonly store: LayoutStoreShape
  /** What the layout part reports at each update (`LayoutPartOptions.unsent`). */
  readonly report: (pending: Pending | null) => void
  /** The tab hid: the waiting change goes now over the socket. */
  readonly hidden: Effect.Effect<void>
  /** The page goes: the waiting change, or the socket's flush not yet answered, leaves as a keepalive request. */
  readonly closing: () => void
}

export class UnsentLayout {
  /** The page's tab, which the layout part reports to through `report`; `undefined` while no kernel store is built. */
  static current: TabLayout | undefined = undefined

  /** For `makeLayoutPart({ unsent })`: the shell builds the layout part before its store exists. */
  static readonly report = (pending: Pending | null): void => UnsentLayout.current?.report(pending)

  /** Whether a save was refused for the layout another tab saved, which then stands; anything else was taken. */
  static readonly stood = (outcome: void | ServerLayoutStands): outcome is ServerLayoutStands => outcome !== undefined

  static readonly keyOf = (options: { readonly participant: string; readonly device: string }): string => `${prefix}.${options.participant}.${options.device}`

  static readonly over = (options: {
    readonly store: KernelLayoutStore
    readonly key: string
    readonly device: string
    readonly storage: TabStorage | undefined
    readonly keepalive: KeepaliveSend | undefined
  }): TabLayout => {
    const { store } = options
    let pending: Pending | null = null
    let sentRevision = -1
    let flushing: Flushing | undefined

    const readCopy = (): Option.Option<Copy> => {
      try {
        return decodeCopy(options.storage?.getItem(options.key) ?? '')
      } catch {
        return Option.none()
      }
    }
    const writeCopy = (copy: Copy): void => {
      const text = encodeCopy(copy)
      if (Option.isNone(text)) return
      try {
        options.storage?.setItem(options.key, text.value)
      } catch {
        // Full or refused: the flush still goes, only the reload after a lost one forgets it.
      }
    }
    const dropCopy = (): void => {
      try {
        options.storage?.removeItem(options.key)
      } catch {
        // Nothing was kept.
      }
    }

    /** The change waiting now, kept as this tab's copy before it is sent; nothing once sent or before the store answered. */
    const take = (): Copy | undefined => {
      const at = store.stored()
      if (pending === null || at === undefined || pending.revision === sentRevision) return undefined
      sentRevision = pending.revision
      const copy = { saveId: Intent.fresh(), base: at.revision, document: pending.document() }
      writeCopy(copy)
      return copy
    }

    const hidden = Effect.gen(function* () {
      const copy = take()
      if (copy === undefined) return
      const outcome = yield* Deferred.make<void | ServerLayoutStands, unknown>()
      const flush: Flushing = { copy, outcome, done: false }
      flushing = flush
      const exit = yield* Effect.exit(store.saveAs(copy.document, copy.saveId))
      flush.done = true
      // Taken or refused for a newer layout, the server decided: the copy has nothing left to say. A failure keeps it.
      if (exit._tag === 'Success') dropCopy()
      yield* Deferred.done(outcome, exit)
    })

    const closing = (): void => {
      const copy = take() ?? (flushing !== undefined && !flushing.done ? flushing.copy : undefined)
      if (copy === undefined || options.keepalive === undefined) return
      // The server applies one of the two at most: the socket's and this one share the save id and the base.
      store.sentElsewhere(copy.saveId)
      const body = encodeSave({ device: options.device, ...copy })
      if (Option.isSome(body)) options.keepalive({ operation: saveOperation, body: body.value })
    }

    /** The copy a reload found, settled against what the server holds now (`store.stored()`, read by the load). */
    const settle = (document: LayoutDocumentType | null): Effect.Effect<LayoutDocumentType | null> => {
      const kept = readCopy()
      // Settled here whatever it holds: one this build cannot read as a layout any more is dropped with the rest.
      dropCopy()
      if (Option.isNone(kept)) return Effect.succeed(document)
      const copy = kept.value
      const at = store.stored()
      // The save sent as the tab went arrived: what the server answered is that copy.
      if (at?.saveId === copy.saveId) return Effect.succeed(document)
      if (at?.revision !== copy.base)
        return Effect.as(
          Effect.logDebug('docklayout: another tab of this device saved since this tab kept its unsent layout; the stored layout stands').pipe(
            Effect.annotateLogs({ device: options.device, revision: at?.revision ?? 0, base: copy.base }),
          ),
          document,
        )
      return store.saveAs(copy.document, copy.saveId).pipe(
        Effect.map(outcome => (UnsentLayout.stood(outcome) ? outcome.document : copy.document)),
        // Not sent again either: the copy stays for the next load, and this one shows it meanwhile.
        Effect.catch(() =>
          Effect.sync(() => {
            writeCopy(copy)
            return copy.document
          }),
        ),
      )
    }

    return {
      store: {
        ...store,
        load: Effect.flatMap(store.load, settle),
        // The save a flush already sent is not sent twice: the timer's own save of it waits on that answer instead.
        save: document =>
          flushing === undefined || !sameDocument(flushing.copy.document, document)
            ? store.save(document)
            : Deferred.await(flushing.outcome).pipe(Effect.catch(() => store.save(document))),
      },
      report: next => {
        pending = next
      },
      hidden,
      closing,
    }
  }

  /** The page's listeners for a tab: the flush as it hides, the keepalive as it goes. Returns what removes them. */
  static readonly listen = (tab: TabLayout): (() => void) => {
    const onVisibility = () => {
      if (globalThis.document?.visibilityState === 'hidden') Effect.runFork(tab.hidden)
    }
    globalThis.document?.addEventListener('visibilitychange', onVisibility)
    globalThis.addEventListener?.('pagehide', tab.closing)
    return () => {
      globalThis.document?.removeEventListener('visibilitychange', onVisibility)
      globalThis.removeEventListener?.('pagehide', tab.closing)
    }
  }
}
