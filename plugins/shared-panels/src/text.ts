import { SharedPanelRefused, type SharedPanelEntry } from '@notrecode/runtime-contracts/shared-panel-feed'
import { Effect, Result } from 'effect'
import { Base64 } from 'effect/encoding'

/** Like drafts, load Yjs only for text. Each attempt owns its document, so a refused write cannot leak edits. */
export const mergeText = (entry: SharedPanelEntry | undefined, update: string) =>
  Effect.tryPromise({
    try: async () => {
      const Y = await import('yjs')
      const doc = new Y.Doc()
      try {
        const text = doc.getText('text')
        if (entry?.state) Y.applyUpdate(doc, Result.getOrThrow(Base64.decode(entry.state)))
        else if (entry?.value !== undefined) throw new Error('Missing snapshot')
        const bytes = Result.getOrThrow(Base64.decode(update))
        for (const item of Y.decodeUpdate(bytes).structs) {
          if (item instanceof Y.Item && (!(item.content instanceof Y.ContentString || item.content instanceof Y.ContentDeleted) || item.parentSub !== null))
            throw new Error('Expected plain text')
        }
        Y.applyUpdate(doc, bytes)
        if (doc.share.size !== 1 || doc.store.pendingStructs || doc.store.pendingDs || text.toString().length !== text.length)
          throw new Error('Incomplete text')
        return { value: text.toString(), state: Base64.encode(Y.encodeStateAsUpdate(doc)) }
      } finally {
        doc.destroy()
      }
    },
    catch: cause =>
      new SharedPanelRefused({
        reason: 'bad-value',
        message: `The shared text update could not be merged (${cause instanceof Error ? cause.name : 'invalid update'}).`,
        hint: 'Reopen the field and resend the complete plain text update.',
      }),
  })
