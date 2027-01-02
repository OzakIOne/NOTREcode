import type { Command } from '@effect/ui'
import { assert, describe, it } from '@effect/vitest'
import { Message } from '@notrecode/threads/contracts'
import { NamedImages } from '@notrecode/threads/web/named-images'
import { openThread, ThreadViewMessage, ThreadViewPart } from '@notrecode/threads/web/thread-view-part'
import { Schema } from 'effect'

const argsOf = (command: Command.Command<unknown, unknown> | undefined) => (command === undefined || command._tag === 'Interrupt' ? undefined : command.args)

const said = (
  thread: string,
  input: { readonly seq?: number; readonly text?: string; readonly kind?: 'agent' | 'human'; readonly also?: ReadonlyArray<object> } = {},
) =>
  Schema.decodeUnknownSync(Message)({
    id: `${thread}-${input.seq ?? 1}`,
    thread,
    seq: input.seq ?? 1,
    parts: [{ _tag: 'Text', text: input.text ?? 'see shot.png' }, ...(input.also ?? [])],
    author: { id: input.kind ?? 'agent', kind: input.kind ?? 'agent', installation: null },
    onBehalfOf: null,
    correlationId: '',
    at: 1,
  })

describe('the image preview card', () => {
  // Owner 2026-12-17: a picture hovered while its thread was left stayed "Reading the image…" when the thread came back.
  it('reads a picture again when its thread comes back before the first read answered', () => {
    const first = { ...openThread(ThreadViewPart.init().model, 't1', 'One', undefined), messages: [said('t1')] }
    const reading = ThreadViewPart.update(first, ThreadViewMessage.PreviewedImage({ uri: 'shot.png' }))
    assert.strictEqual(reading.model.thumbs['shot.png'], '', 'the read is out')

    const away = { ...openThread(reading.model, 't2', 'Two', undefined), messages: [said('t2')] }
    const back = openThread(away, 't1', 'One', undefined)
    const again = ThreadViewPart.update(back, ThreadViewMessage.PreviewedImage({ uri: 'shot.png' }))

    assert.deepStrictEqual(
      again.commands.filter(command => command.name === 'LoadThumb').map(command => argsOf(command)),
      [{ uri: 'shot.png', threadId: 't1', seq: 1 }],
    )
  })

  it('names the agent message that names a path, so the server can copy a picture the page may not read', () => {
    const opened = { ...openThread(ThreadViewPart.init().model, 't1', 'One', undefined), messages: [said('t1')] }
    const step = ThreadViewPart.update(opened, ThreadViewMessage.PreviewedImage({ uri: 'other.png' }))
    assert.deepStrictEqual(
      step.commands.map(command => argsOf(command)),
      [{ uri: 'other.png', threadId: 't1' }],
      'a path no agent message names is read as it is',
    )
  })
})

// Owner 2026-12-19: a broken image link should look broken without a hover, from one check of the whole thread.
describe('the image links a thread names', () => {
  const snapshot = (messages: ReadonlyArray<Message>) =>
    ThreadViewPart.update(
      openThread(ThreadViewPart.init().model, 't1', 'One', undefined),
      Schema.decodeUnknownSync(ThreadViewMessage)({ _tag: 'ReceivedMessages', event: { _tag: 'Snapshot', thread: 't1', messages, cursor: messages.length } }),
    )

  it('are checked in one call when the thread opens, leaving out what an agent names', () => {
    const opened = snapshot([
      said('t1', { seq: 1, kind: 'human', text: 'look at /etc/a.png and docs/b.jpg' }),
      said('t1', { seq: 2, kind: 'human', text: 'and /etc/c.webp' }),
      said('t1', { seq: 3, text: 'saved shot.png' }),
    ])
    const checks = opened.commands.filter(command => command.name === 'CheckNamedImages')
    assert.deepStrictEqual(
      checks.map(command => argsOf(command)),
      [
        {
          entries: [
            { text: 'look at /etc/a.png and docs/b.jpg', skip: [] },
            { text: 'and /etc/c.webp', skip: [] },
          ],
          threadId: 't1',
        },
      ],
    )
  })

  it('mark each path the server refused, and nothing an agent names or a read already drew', () => {
    const opened = snapshot([said('t1', { seq: 1, kind: 'human', text: '/etc/a.png docs/b.jpg' }), said('t1', { seq: 2, text: 'shot.png' })])
    const drawn = { ...opened.model, thumbs: { ...opened.model.thumbs, 'docs/b.jpg': 'data:image/jpeg;base64,AA' } }
    const step = ThreadViewPart.update(
      drawn,
      ThreadViewMessage.CheckedNamedImages({
        unreadable: [
          { uri: '/etc/a.png', reason: '/etc/a.png is outside the workspace' },
          { uri: 'docs/b.jpg', reason: 'gone' },
          { uri: 'shot.png', reason: 'not found' },
        ],
      }),
    )
    assert.deepStrictEqual(step.model.unreadable, { '/etc/a.png': '/etc/a.png is outside the workspace' })
  })

  // Owner 2026-12-24: a picture refused when its message was posted never came back, and a press on its name did nothing.
  it('are tried again when their message refused them, but not a bare name no file ever had', () => {
    const refused = {
      _tag: 'Extension',
      kind: 'artifacts.unshown-media',
      data: {
        items: [
          { path: 'red/all.png', reason: 'red/all.png is outside this thread’s workspace' },
          { path: 'image.png', reason: 'image.png does not exist on the server: the agent named a file it did not write' },
        ],
      },
    }
    const opened = snapshot([said('t1', { seq: 4, text: 'red/all.png, saved as image.png', also: [refused] })])
    assert.deepStrictEqual(
      opened.commands.filter(command => command.name === 'LoadThumb').map(command => argsOf(command)),
      [{ uri: 'red/all.png', threadId: 't1', seq: 4 }],
    )
    const loaded = ThreadViewPart.update(opened.model, ThreadViewMessage.LoadedThumb({ uri: 'red/all.png', dataUrl: 'data:image/png;base64,AA' })).model
    const pressed = ThreadViewPart.update(loaded, ThreadViewMessage.OpenedImage({ uri: 'red/all.png' })).model
    const named = [
      { uri: 'red/all.png', name: 'all.png' },
      { uri: 'image.png', name: 'image.png' },
    ]
    const step = ThreadViewPart.update(pressed, ThreadViewMessage.ReceivedNamedImages({ images: named, open: 'red/all.png' }))
    assert.strictEqual(step.model.gallery, 'red/all.png')
  })

  it('are read once more on Try again, and shown when that read answers', () => {
    const opened = snapshot([said('t1', { seq: 4, text: 'See red/all.png' })])
    const refused = ThreadViewPart.update(opened.model, ThreadViewMessage.UnreadableImage({ uri: 'red/all.png', reason: 'The file is gone.' })).model
    const again = ThreadViewPart.update(refused, ThreadViewMessage.RetriedImage({ uri: 'red/all.png' }))
    assert.deepStrictEqual(
      again.commands.filter(command => command.name === 'LoadThumb').map(command => argsOf(command)),
      [{ uri: 'red/all.png', threadId: 't1', seq: 4 }],
    )
    assert.deepStrictEqual(again.model.unreadable, { 'red/all.png': 'Trying again…' })
    const loaded = ThreadViewPart.update(again.model, ThreadViewMessage.LoadedThumb({ uri: 'red/all.png', dataUrl: 'data:image/png;base64,AA' })).model
    assert.deepStrictEqual(loaded.unreadable, {})
  })

  // Owner ask00005: a path that holds a brace names candidates, never the piece cut out of it (`/x.png`), which no read
  // can draw: the page marked that piece broken, and the gallery opened on it waited on "Reading the image…" forever.
  it('take no image out of a path that holds a brace', () => {
    assert.deepStrictEqual(NamedImages.of(['the shots: .tmp/{a,b}/x.png']), [])
    assert.deepStrictEqual(NamedImages.of(['![shot](.tmp/{a,b}/x.png)']), [])
    assert.deepStrictEqual(NamedImages.embedded([{ text: '![](shots/{tmp}/x.png)', skip: [] }]), [])
  })

  // Owner 2027-01-02: a refused path (`/etc/a.png`) opened the gallery on "Reading the image…", which never ended.
  it('open the gallery on a refused path without asking for a read that would never answer', () => {
    const opened = snapshot([said('t1', { seq: 1, kind: 'human', text: 'see /etc/a.png' })])
    const named = ThreadViewPart.update(opened.model, ThreadViewMessage.ReceivedNamedImages({ images: [{ uri: '/etc/a.png', name: 'a.png' }], open: '' })).model
    const refused = ThreadViewPart.update(
      named,
      ThreadViewMessage.UnreadableImage({ uri: '/etc/a.png', reason: 'It is outside what this thread may read.' }),
    ).model
    const step = ThreadViewPart.update(refused, ThreadViewMessage.OpenedImage({ uri: '/etc/a.png' }))
    assert.strictEqual(step.model.gallery, '/etc/a.png', 'the gallery opens on the refused picture')
    // The gallery has its reason to draw at once: nothing is asked of a path the server already refused.
    assert.deepStrictEqual(
      step.commands.filter(command => command.name === 'LoadThumb' || command.name === 'LoadFull').map(command => argsOf(command)),
      [],
    )
    assert.strictEqual(step.model.unreadable['/etc/a.png'], 'It is outside what this thread may read.')
  })

  it('open the copy their message carries', () => {
    const copy = { _tag: 'AttachmentRef', uri: 'artifact:sha256:aa', mediaType: 'image/png', name: 'all.png', named: 'red/all.png' }
    const opened = snapshot([said('t1', { text: 'red/all.png', also: [copy] })])
    const loaded = ThreadViewPart.update(opened.model, ThreadViewMessage.LoadedThumb({ uri: copy.uri, dataUrl: '/artifacts/aa?token=1' })).model
    const step = ThreadViewPart.update(loaded, ThreadViewMessage.OpenedImage({ uri: 'red/all.png' }))
    assert.strictEqual(step.model.gallery, copy.uri)
  })
})
