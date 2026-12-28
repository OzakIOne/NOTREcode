import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'

import { Effect } from 'effect'
import { createPage, createSpace, database, getSpace, movePage, plugins, readPage, removeSpace, renamePage, writePage } from './harness.ts'
import { spacesPlugin } from '../src/index.ts'

/**
 * A page body is a drafts document, so an installation with spaces but without drafts can still browse the tree and fails
 * every body operation with the command that enables the missing plugin. Nothing is written when it refuses.
 */
describe('spaces: the drafts dependency', () => {
  it.effect('reads the tree without drafts and refuses a body operation with the enabling command', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([spacesPlugin])
      // The tree lives in spaces' own tables, so it works without drafts.
      yield* createSpace(kernel, { title: 'Launch', scope: { kind: 'team' } })
      assert.strictEqual((yield* getSpace(kernel, 'launch')).pages.length, 0)

      const refused = yield* Effect.flip(createPage(kernel, { space: 'launch', title: 'Plan', text: 'body' }))
      assert.strictEqual(refused._tag, 'SpacesDependencyMissing')
      if (refused._tag === 'SpacesDependencyMissing') {
        assert.strictEqual(refused.plugin, 'drafts')
        assert.include(refused.hint, 'plugins enable drafts', 'the hint names the command, not a JSON file')
      }

      // Failed closed: no page row and no draft reference were written.
      assert.strictEqual((yield* getSpace(kernel, 'launch')).pages.length, 0)
      // The body operations all refuse the same way, including a read of a page that does not exist: no body, no read.
      const missing = yield* Effect.flip(readPage(kernel, { page: 'launch/plan' }))
      assert.strictEqual(missing._tag, 'SpacesDependencyMissing')
      const write = yield* Effect.flip(writePage(kernel, { page: 'launch/plan', text: 'x', baseVersion: 0 }))
      assert.strictEqual(write._tag, 'SpacesDependencyMissing')
    }).pipe(Effect.provide(database)),
  )
})

describe('tree edits without drafts', () => {
  it.effect('removes an empty space', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([spacesPlugin])
      yield* createSpace(kernel, { title: 'Launch', scope: { kind: 'team' } })
      assert.strictEqual((yield* removeSpace(kernel, 'launch')).pages, 0)
    }).pipe(Effect.provide(database)),
  )

  for (const action of ['move', 'rename'] as const)
    it.effect(`can ${action} a page but cannot remove its body`, () =>
      Effect.gen(function* () {
        const writer = yield* makeKernelWithBus(plugins())
        yield* createSpace(writer, { title: 'Launch', scope: { kind: 'team' } })
        yield* createPage(writer, { space: 'launch', title: 'Plan', text: 'Keep me' })
        yield* createPage(writer, { space: 'launch', title: 'Notes', text: 'Notes' })
        const kernel = yield* makeKernelWithBus([spacesPlugin])
        if (action === 'move') yield* movePage(kernel, { page: 'launch/plan', parent: 'launch/notes' })
        else assert.strictEqual((yield* renamePage(kernel, { page: 'launch/plan', title: 'Updated' })).page.title, 'Updated')
        assert.strictEqual((yield* Effect.flip(removeSpace(kernel, 'launch')))._tag, 'SpacesDependencyMissing')
        const page = yield* readPage(writer, { page: action === 'move' ? 'launch/notes/plan' : 'launch/plan' })
        assert.strictEqual(page.text, 'Keep me')
      }).pipe(Effect.provide(database)),
    )
})
