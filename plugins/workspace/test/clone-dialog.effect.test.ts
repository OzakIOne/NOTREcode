import { Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { cloneFailure, Clone, LookInFolder, CloneDialogEvents, CloneDialogMessage, CloneDialogNoDeps } from '../src/ui/clone-dialog.ts'

/**
 * Clone a repository… as data (`ui/clone-dialog.ts`): the folder follows the repository until the person edits it, Clone
 * runs `projects.clone` on the page's machine, its progress is drawn while it runs, and the cloned folder closes the
 * dialog. The real clone is `clone.system.test.ts`.
 */
describe('Clone a repository…', () => {
  it.effect('names the folder after the repository, clones it with jj on the chosen machine and hands back the folder', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(CloneDialogNoDeps, { id: 'clone', anchor: 'start-where', host: 'box', parent: '~/dev', source: '', destination: '' })
      s.send(CloneDialogMessage.TypedSource({ value: 'effect-ts/effect' }))
      assert.strictEqual(s.model.destination, '~/dev/effect')
      s.send(CloneDialogMessage.PressedClone())
        .expectExact(Clone.make({ host: 'box', source: 'effect-ts/effect', destination: '~/dev/effect', vcs: 'jj' }))
        .keepPending(Clone)
      assert.deepStrictEqual(s.model.progress, { stage: 'connecting', percent: null })
      s.send(CloneDialogMessage.Progressed({ progress: { stage: 'receiving', percent: 42 } }))
      assert.deepStrictEqual(s.model.progress, { stage: 'receiving', percent: 42 })
      s.resolve(Clone, CloneDialogMessage.Cloned({ path: '/home/me/dev/effect' })).emitted(
        CloneDialogEvents.Closed({ path: '/home/me/dev/effect', source: '', destination: '' }),
      )
    }),
  )

  it.effect('keeps a folder the person typed, clones with git when picked, and a failure stays open with its words', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(CloneDialogNoDeps, {
        id: 'clone',
        anchor: 'start-where',
        host: '',
        parent: '~',
        source: 'git@github.com:a/app.git',
        destination: '',
      })
      assert.strictEqual(s.model.destination, '~/app', 'a pasted source names the folder at once')
      s.send(CloneDialogMessage.TypedDestination({ value: '~/work/app' }))
      s.send(CloneDialogMessage.TypedSource({ value: 'git@github.com:a/other.git' }))
      assert.strictEqual(s.model.destination, '~/work/app')
      s.send(CloneDialogMessage.PickedVcs({ vcs: 'git' }))
      s.send(CloneDialogMessage.PressedClone()).expectExact(
        Clone.make({ host: '', source: 'git@github.com:a/other.git', destination: '~/work/app', vcs: 'git' }),
      )
      s.resolve(Clone, CloneDialogMessage.Failed({ message: 'CloneFailed: Permission denied (publickey)' }))
      assert.strictEqual(s.model.cloning, '')
      assert.include(s.model.error, 'publickey')
      // Closing (✕, Escape or a press outside the popover) keeps what was typed for the next open (r37 item 7).
      s.send(CloneDialogMessage.PressedClose()).emitted(CloneDialogEvents.Closed({ path: '', source: 'git@github.com:a/other.git', destination: '~/work/app' }))
    }),
  )

  it.effect('reopened with what a dismissal kept, it restores the repository and the folder the person typed', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(CloneDialogNoDeps, {
        id: 'clone',
        anchor: 'start-where',
        host: '',
        parent: '~',
        source: 'git@github.com:a/other.git',
        destination: '~/work/app',
      })
      assert.deepStrictEqual({ source: s.model.source, destination: s.model.destination }, { source: 'git@github.com:a/other.git', destination: '~/work/app' })
      // The typed folder stays the person's: a new repository no longer renames it.
      s.send(CloneDialogMessage.TypedSource({ value: 'a/third' }))
      assert.strictEqual(s.model.destination, '~/work/app')
      // A folder that only followed the repository is not kept: the next open names it again.
      const fresh = yield* Story.make(CloneDialogNoDeps, { id: 'clone', anchor: 'start-where', host: '', parent: '~', source: '', destination: '' })
      fresh.send(CloneDialogMessage.TypedSource({ value: 'a/app' }))
      fresh.send(CloneDialogMessage.PressedClose()).emitted(CloneDialogEvents.Closed({ path: '', source: 'a/app', destination: '' }))
      // Back returns to the folder picker with the draft (the add-flow council, r37 #7).
      s.send(CloneDialogMessage.PressedBack()).emitted(CloneDialogEvents.WentBack({ draft: { source: 'a/third', destination: '~/work/app' } }))
    }),
  )
})

it.effect('a lost reply leaves the result unknown without retrying', () =>
  Effect.gen(function* () {
    const s = yield* Story.make(CloneDialogNoDeps, { id: 'clone', anchor: 'folder', host: 'box', source: 'a/app', parent: '~/dev', destination: '' })
    s.send(CloneDialogMessage.PressedClone())
      .resolve(Clone, cloneFailure({ _tag: 'Disconnected', message: 'socket closed' }))
      .expectNone()
    assert.include(s.model.error, 'whether the clone finished')
    s.send(CloneDialogMessage.PressedClone()).expectNone()
    s.send(CloneDialogMessage.LookInFolder())
      .expectExact(LookInFolder.make({ host: 'box', destination: '~/dev/app' }))
      .resolve(LookInFolder, CloneDialogMessage.Looked({ destination: '~/dev/app', words: 'Folder exists.' }))
      .expectNone()
    assert.include(s.model.error, 'Folder exists.')
    assert.strictEqual(s.model.cloning, '')
  }),
)
