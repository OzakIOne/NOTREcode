// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { Drafts } from '@notrecode/threads/web/draft-store'

/**
 * Held by the landing lead (2026-12-29, ^dfsw4trp): coming back to a thread whose files wait in device storage deleted them.
 * The page reads the kept entry (`Drafts.read`, which names the device record in `files` and lists no pending file) and
 * draws it; that draw was compared with what the thread wrote on the earlier visit, so it wrote the entry again without
 * its `files`, and with no words it removed the entry. Either way the device record lost its owner.
 *
 * The steps are the page's: the first draw, an edit with a file, the entry a finished device save leaves in the browser,
 * then the switch back: one read and one draw of what it read.
 */

const file = { name: 'notes.txt', mediaType: 'text/plain', size: 5, dataUrl: 'data:text/plain;base64,aGVsbG8=' }

const cases = [
  { name: 'words and files', thread: 'thread-device-words', draft: 'Look at the attached notes' },
  { name: 'files only', thread: 'thread-device-files', draft: '' },
]

describe('a draft whose files wait in device storage, after a thread switch', () => {
  for (const { name, thread, draft } of cases) {
    it(`keeps its device record (${name})`, () => {
      globalThis.localStorage.clear()
      const key = `notrecode.draft.${thread}`
      const record = `${key}#:device-1`

      // The earlier visit: the first draw remembers, the edit with a file writes.
      Drafts.keep(thread, { draft: '', pending: [], place: null, sent: null })
      Drafts.keep(thread, { draft, pending: [file], place: null, sent: null })
      // The device save finished: the browser keeps the words and the record's name, the bytes are on the device.
      globalThis.localStorage.setItem(key, JSON.stringify({ draft, pending: [], files: record, place: null, sent: null }))

      // The switch back: the page reads the kept entry and draws it as it read it.
      const read = Drafts.read(thread)
      assert.strictEqual(read?.files, record, 'the kept entry names its device record')
      Drafts.keep(thread, { draft: read?.draft ?? '', pending: [], place: null, sent: null })

      assert.isTrue(Drafts.current(thread, record), 'the entry still names the device record, so its bytes are kept')
      assert.strictEqual(Drafts.read(thread)?.draft, draft)
    })
  }
})

describe('a draft whose files wait in device storage, after a reload', () => {
  it('keeps its device record when a draw changes the words before the files are read back', () => {
    globalThis.localStorage.clear()
    const thread = 'thread-device-reload'
    const key = `notrecode.draft.${thread}`
    const record = `${key}#:device-2`
    // What the page before the reload left: the words and the record's name, the bytes on the device.
    globalThis.localStorage.setItem(key, JSON.stringify({ draft: 'read both', pending: [], files: record, place: null, sent: null }))

    // The new page reads the entry and draws it; a second draw changes the words before device storage gives the files back.
    const read = Drafts.read(thread)
    Drafts.keep(thread, { draft: read?.draft ?? '', pending: [], place: null, sent: null })
    Drafts.keep(thread, { draft: 'read both, then reply', pending: [], place: null, sent: null })

    assert.isTrue(Drafts.current(thread, record), 'the entry still names the device record: the person did not remove the files')
    assert.strictEqual(Drafts.read(thread)?.draft, 'read both, then reply')
  })

  it('drops the record only when the words are sent or cleared', () => {
    globalThis.localStorage.clear()
    const thread = 'thread-device-cleared'
    const key = `notrecode.draft.${thread}`
    const record = `${key}#:device-3`
    globalThis.localStorage.setItem(key, JSON.stringify({ draft: 'read both', pending: [], files: record, place: null, sent: null }))

    const read = Drafts.read(thread)
    Drafts.keep(thread, { draft: read?.draft ?? '', pending: [], place: null, sent: null })
    Drafts.keep(thread, { draft: '', pending: [], place: null, sent: null })

    assert.isNull(globalThis.localStorage.getItem(key), 'a sent or cleared draft leaves no entry')
  })
})
