import { assert, describe, it } from '@effect/vitest'
import type { Quote } from '@maocode/threads/contracts'
import { messageCopyPayload } from '../src/web/views/message-copy.ts'

/**
 * What a message's Copy puts on the clipboard: the Markdown with its text, the passages it quotes (annotations) and its
 * files as references, and the uri of the image the clipboard may also carry as a picture.
 */

const quote = (seed: Partial<Quote> & Pick<Quote, 'text'>): Quote => ({
  comment: '',
  messageId: 'm1',
  ...seed,
})

describe('the copy payload of a message', () => {
  it('carries the text, each annotation as a blockquote with its comment, and each file as a Markdown reference', () => {
    const payload = messageCopyPayload({
      text: 'Ship it.\n\nWith the fix below.',
      quotes: [
        quote({ text: 'The watcher misses a read.', comment: 'Why twice?' }),
        quote({ text: 'const retries = 2', comment: '', path: 'src/retries.ts', startLine: 4, endLine: 4 }),
      ],
      files: [
        { uri: 'artifact:shot', name: 'shot.png', mediaType: 'image/png', size: 2048 },
        { uri: 'artifact:notes', name: 'notes.txt', mediaType: 'text/plain', size: 12 },
      ],
    })
    assert.strictEqual(
      payload.text,
      [
        'Ship it.\n\nWith the fix below.',
        '> The watcher misses a read.\n>\n> Comment: Why twice?',
        '> const retries = 2',
        '![shot.png](artifact:shot)',
        '[notes.txt](artifact:notes)',
      ].join('\n\n'),
    )
    assert.strictEqual(payload.imageUri, 'artifact:shot', 'the first image is the one the clipboard may also carry')
  })

  it('copies a message of only files, or only its text, without empty sections', () => {
    assert.strictEqual(
      messageCopyPayload({
        text: '   ',
        quotes: [],
        files: [{ uri: 'artifact:shot', name: 'shot.png', mediaType: 'image/png', size: 1 }],
      }).text,
      '![shot.png](artifact:shot)',
    )
    assert.deepStrictEqual(messageCopyPayload({ text: 'Just words.', quotes: [], files: [] }), { text: 'Just words.', imageUri: '' })
    assert.deepStrictEqual(messageCopyPayload({ text: '', quotes: [], files: [] }), { text: '', imageUri: '' })
  })

  it('names a file by its uri when it has no name, and never marks a non-image as one', () => {
    const payload = messageCopyPayload({ text: '', quotes: [], files: [{ uri: 'artifact:raw', name: '', mediaType: 'application/pdf', size: 3 }] })
    assert.strictEqual(payload.text, '[artifact:raw](artifact:raw)')
    assert.strictEqual(payload.imageUri, '')
  })
})
