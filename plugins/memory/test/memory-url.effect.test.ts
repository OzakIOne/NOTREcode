import { describe, it } from '@effect/vitest'
import { Story } from '@effect/ui/testing'
import { assert } from '@effect/vitest'
import { Effect } from 'effect'
import { LoadArchived, LoadNotes, LoadProposals, MemoryMessage, MemoryNoDeps, memoryUrl, Search as SearchNotes } from '../src/ui/memory.ts'

/**
 * Settings › Memory owns its search in the address bar as `p.memory.q` (`PanelUrl`): a link, a reload and Back are
 * that search again.
 */

describe('Settings › Memory keeps its search in the URL', () => {
  it.effect('the memory search, and Back clearing its hits', () =>
    Effect.gen(function* () {
      const memory = yield* Story.make(MemoryNoDeps, {})
      memory
        .resolve(memoryUrl.reading, memoryUrl.defaults)
        .resolve(LoadNotes, MemoryMessage.Loaded({ notes: [] }))
        .resolve(LoadProposals, MemoryMessage.LoadedProposals({ proposals: [] }))
      memory
        .send(MemoryMessage.TypedQuery({ value: 'release notes' }))
        .expectExact(memoryUrl.save({ kind: '', q: 'release notes', view: 'notes' }))
        .resolve(memoryUrl.writing, undefined)

      // Back: the address bar names no search, and the list is shown again.
      memory.send(MemoryMessage.ReadUrl({ kind: '', q: '', view: 'notes' }))
      assert.strictEqual(memory.model.query, '')
      assert.isNull(memory.model.hits)

      // A reload boots on the search the URL names: its answers load with the notes.
      const reloaded = yield* Story.make(MemoryNoDeps, {})
      reloaded
        .resolve(LoadNotes, MemoryMessage.Loaded({ notes: [] }))
        .resolve(LoadProposals, MemoryMessage.LoadedProposals({ proposals: [] }))
        .resolve(memoryUrl.reading, { kind: '', q: 'release notes', view: 'notes' })
        .expectExact(SearchNotes.make({ query: 'release notes', archived: false }))
        .resolve(SearchNotes, MemoryMessage.Searched({ query: 'release notes', hits: [] }))
      assert.strictEqual(reloaded.model.query, 'release notes')
      assert.isFalse(reloaded.model.busy)
    }),
  )

  it.effect('the tab is URL state too: a link to Archived opens it and searches the archived notes with the rest', () =>
    Effect.gen(function* () {
      const memory = yield* Story.make(MemoryNoDeps, {})
      memory
        .resolve(LoadNotes, MemoryMessage.Loaded({ notes: [] }))
        .resolve(LoadProposals, MemoryMessage.LoadedProposals({ proposals: [] }))
        .resolve(memoryUrl.reading, { kind: '', q: 'gateway', view: 'archived' })
        .resolve(LoadArchived, MemoryMessage.LoadedArchived({ notes: [] }))
        .expectExact(SearchNotes.make({ query: 'gateway', archived: true }))
        .resolve(SearchNotes, MemoryMessage.Searched({ query: 'gateway', hits: [] }))
      assert.strictEqual(memory.model.view, 'archived')
      memory
        .send(MemoryMessage.ChoseView({ view: 'review' }))
        .resolve(memoryUrl.writing, undefined)
        .resolve(LoadProposals, MemoryMessage.LoadedProposals({ proposals: [] }))
      assert.strictEqual(memory.model.view, 'review')
    }),
  )
})
