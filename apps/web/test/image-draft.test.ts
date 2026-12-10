import { assert, describe, it } from '@effect/vitest'
import { ImageDraft } from '../src/web/views/image-draft.ts'

const png = { name: 'chart.png', mediaType: 'image/png', dataUrl: 'data:image/png;base64,AA==', size: 1 }
const note = { name: 'notes.txt', mediaType: 'text/plain', dataUrl: 'data:,notes', size: 5 }

const items = { draft: 'Compare this with yesterday', pending: [], items: [png, note, png] }

describe('image references in an unsent draft', () => {
  it('replaces the selected words and counts images, not text files', () => {
    const added = ImageDraft.add({ ...items, selection: { value: items.draft, start: 8, end: 12 } })
    assert.strictEqual(added.draft, 'Compare @Image1 @Image2 with yesterday')
    assert.deepStrictEqual(added.draftCaret, { value: added.draft, offset: 'Compare @Image1 @Image2 '.length })
    assert.deepStrictEqual(
      added.pending.map(file => file.imageRef),
      ['@Image1', undefined, '@Image2'],
    )
  })

  it('removes all mentions of a deleted file without renumbering or matching a longer token', () => {
    const added = ImageDraft.add(items)
    const draft = ImageDraft.remove({ draft: `${added.draft}Read @Image1, not @Image12`, imageRef: '@Image1' })
    assert.strictEqual(draft, 'Compare this with yesterday @Image2 Read , not @Image12')
    assert.deepStrictEqual(
      ImageDraft.retain({ pending: added.pending, draft }).map(file => file.imageRef),
      [undefined, '@Image2'],
    )
  })

  it('leaves text files alone when the last mention of an image is deleted', () => {
    const added = ImageDraft.add(items)
    assert.deepStrictEqual(ImageDraft.retain({ pending: added.pending, draft: 'Compare the files' }), [note])
  })
})
