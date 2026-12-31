import { artifactsPlugin } from '@notrecode/artifacts'
import { draftsGet, draftsPlugin, draftsUpdate } from '@notrecode/drafts'
import { CurrentInvocation, type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { temporaryDatabase } from '@notrecode/storage-test/database'
import { Effect, Result, Stream } from 'effect'
import { Base64 } from 'effect/encoding'
import * as Y from 'yjs'
import {
  makeSpacesPlugin,
  spacesCreate,
  spacesLink,
  spacesMediaPut,
  spacesPin,
  spacesPins,
  spacesSearch,
  spacesUnpin,
  spacesWatch,
  spacesGet,
  spacesList,
  spacesPageAppend,
  spacesPageCreate,
  spacesPageHistory,
  spacesPageMove,
  spacesPagePatch,
  spacesPageRead,
  spacesPageRemove,
  spacesPageRename,
  spacesPageRestore,
  spacesPageWrite,
  spacesRemove,
  spacesScopeOf,
} from '../src/index.ts'
import { agent, human } from '@notrecode/kernel-test/invocation'

/** A fresh SQLite file per test, scoped to the test that created it. */
export const database = temporaryDatabase('spaces.db')

/**
 * The plugins a page needs: drafts owns the body, artifacts owns the media (bytes in SQLite here, so no directory), spaces
 * owns the tree and the history. `artifacts: false` leaves it out, for the tests that prove a removal fails closed.
 */
export const plugins = (options: Parameters<typeof makeSpacesPlugin>[0] = {}, withArtifacts = true) => [
  draftsPlugin,
  ...(withArtifacts ? [artifactsPlugin({ expose: false, localParticipant: alice.participant })] : []),
  makeSpacesPlugin(options),
]

export const alice = human('alice')
export const bob = human('bob')
const coder = agent('agent:coder', { correlationId: 'corr-coder' })

export const createSpace = (kernel: KernelShape, input: typeof spacesCreate.input.Type, as: Invocation = coder) =>
  kernel.invoke(spacesCreate, input).pipe(withInvocation(as))

export const listSpaces = (kernel: KernelShape, input: typeof spacesList.input.Type = {}, as: Invocation = coder) =>
  kernel.invoke(spacesList, input).pipe(withInvocation(as))

export const getSpace = (kernel: KernelShape, space: string, as: Invocation = coder) => kernel.invoke(spacesGet, { space }).pipe(withInvocation(as))

export const scopeOf = (kernel: KernelShape, input: typeof spacesScopeOf.input.Type) => kernel.invoke(spacesScopeOf, input)

export const removeSpace = (kernel: KernelShape, space: string, as: Invocation = coder) =>
  kernel.invoke(spacesRemove, { space, confirm: true }).pipe(withInvocation(as))

export const createPage = (kernel: KernelShape, input: typeof spacesPageCreate.input.Type, as: Invocation = coder) =>
  kernel.invoke(spacesPageCreate, input).pipe(withInvocation(as))

export const readPage = (kernel: KernelShape, input: typeof spacesPageRead.input.Type, as: Invocation = alice) =>
  kernel.invoke(spacesPageRead, input).pipe(withInvocation(as))

export const writePage = (kernel: KernelShape, input: typeof spacesPageWrite.input.Type, as: Invocation = coder) =>
  kernel.invoke(spacesPageWrite, input).pipe(withInvocation(as))

export const appendPage = (kernel: KernelShape, input: typeof spacesPageAppend.input.Type, as: Invocation = coder) =>
  kernel.invoke(spacesPageAppend, input).pipe(withInvocation(as))

export const patchPage = (kernel: KernelShape, input: typeof spacesPagePatch.input.Type, as: Invocation = coder) =>
  kernel.invoke(spacesPagePatch, input).pipe(withInvocation(as))

export const historyPage = (kernel: KernelShape, input: typeof spacesPageHistory.input.Type, as: Invocation = coder) =>
  kernel.invoke(spacesPageHistory, input).pipe(withInvocation(as))

export const restorePage = (kernel: KernelShape, page: string, rev: number, as: Invocation = coder) =>
  kernel.invoke(spacesPageRestore, { page, rev }).pipe(withInvocation(as))

/** The first element of a list a test already asserted non-empty, without an index signature to fight. */
export const firstOf = <A>(entries: ReadonlyArray<A>): A => {
  const [first] = entries
  if (first === undefined) throw new Error('expected at least one entry')
  return first
}

export const removePage = (kernel: KernelShape, page: string, as: Invocation = coder) =>
  kernel.invoke(spacesPageRemove, { page, confirm: true }).pipe(withInvocation(as))

export const movePage = (kernel: KernelShape, input: typeof spacesPageMove.input.Type, as: Invocation = coder) =>
  kernel.invoke(spacesPageMove, input).pipe(withInvocation(as))

export const renamePage = (kernel: KernelShape, input: typeof spacesPageRename.input.Type, as: Invocation = coder) =>
  kernel.invoke(spacesPageRename, input).pipe(withInvocation(as))

export const putMedia = (kernel: KernelShape, input: typeof spacesMediaPut.input.Type, as: Invocation = coder) =>
  kernel.invoke(spacesMediaPut, input).pipe(withInvocation(as))

export const searchPages = (kernel: KernelShape, input: typeof spacesSearch.input.Type, as: Invocation = alice) =>
  kernel.invoke(spacesSearch, input).pipe(withInvocation(as))

export const pinPage = (kernel: KernelShape, input: typeof spacesPin.input.Type, as: Invocation = alice) =>
  kernel.invoke(spacesPin, input).pipe(withInvocation(as))

export const unpinPage = (kernel: KernelShape, input: typeof spacesUnpin.input.Type, as: Invocation = alice) =>
  kernel.invoke(spacesUnpin, input).pipe(withInvocation(as))

export const pinnedPages = (kernel: KernelShape, thread: string, as: Invocation = alice) => kernel.invoke(spacesPins, { thread }).pipe(withInvocation(as))

export const linkPage = (kernel: KernelShape, input: typeof spacesLink.input.Type, as: Invocation = coder) =>
  kernel.invoke(spacesLink, input).pipe(withInvocation(as))

export const watchSpace = (kernel: KernelShape, space: string, as: Invocation = alice) =>
  kernel.stream(spacesWatch, { space }).pipe(Stream.provideService(CurrentInvocation, as))

const decode = (base64: string): Uint8Array => {
  const decoded = Base64.decode(base64)
  if (Result.isFailure(decoded)) throw new Error('expected base64 bytes')
  return decoded.success
}

/** One editor: a real Yjs document that records the deltas its own transactions produce, as a client would send them. */
export interface TestClient {
  readonly doc: Y.Doc
  /** The deltas since the last drain, base64, oldest first: exactly what `drafts.update` takes. */
  readonly drain: () => ReadonlyArray<string>
  readonly text: () => string
  readonly insert: (index: number, value: string) => void
  readonly append: (value: string) => void
  /** Applies state or update bytes, as a reconnecting client does. */
  readonly apply: (base64: string) => void
  readonly close: () => void
}

export const clientFrom = (state: string): TestClient => {
  const doc = new Y.Doc()
  const updates: Array<string> = []
  doc.on('update', (update: Uint8Array) => {
    updates.push(Base64.encode(update))
  })
  Y.applyUpdate(doc, decode(state))
  updates.length = 0
  return {
    doc,
    drain: () => {
      const drained = [...updates]
      updates.length = 0
      return drained
    },
    text: () => doc.getText('text').toString(),
    insert: (index, value) => doc.getText('text').insert(index, value),
    append: value => doc.getText('text').insert(doc.getText('text').length, value),
    apply: base64 => Y.applyUpdate(doc, decode(base64)),
    close: () => doc.destroy(),
  }
}

/** The draft the page body lives in, read through drafts: what a co-editing client opens. */
export const pageDraft = (kernel: KernelShape, draftId: string, as: Invocation = alice) => kernel.invoke(draftsGet, { draftId }).pipe(withInvocation(as))

/** Pushes every delta a client produced, in order, so the merge arrives as the client sent it. */
export const push = (kernel: KernelShape, draftId: string, client: TestClient, as: Invocation = alice) =>
  Effect.forEach(client.drain(), update => kernel.invoke(draftsUpdate, { draftId, update }).pipe(withInvocation(as)), { discard: true })

/**
 * Lets every fiber the scheduler can run take its turn, so a detached `observe` contribution commits before the test
 * reads what it wrote. The kernel runs observers off the result path (`Effect.forkDetach`), so no signal exists until the
 * spaces change feed lands in C5; a fixed sleep would be slower and no more certain.
 */
export const settle = (rounds = 300): Effect.Effect<void> => Effect.forEach(Array.from({ length: rounds }), () => Effect.yieldNow, { discard: true })

/** Yields until `predicate` holds, then returns the value; a value it never accepts is returned so the test can assert it. */
export const waitFor = <A, E, R>(read: Effect.Effect<A, E, R>, predicate: (value: A) => boolean, rounds = 2_000): Effect.Effect<A, E, R> =>
  Effect.gen(function* () {
    let index = 0
    while (index < rounds) {
      const value = yield* read
      if (predicate(value)) return value
      index += 1
      yield* Effect.yieldNow
    }
    return yield* read
  })
