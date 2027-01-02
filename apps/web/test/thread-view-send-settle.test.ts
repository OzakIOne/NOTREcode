import { assert, describe, it } from '@effect/vitest'
import type { Message as ThreadMessage } from '@notrecode/threads/contracts'
import type { Item } from '@notrecode/threads/timeline'
import { openThread, Recording, ThreadViewMessage, type ThreadViewModel, ThreadViewPart } from '@notrecode/threads/web/thread-view-part'
import { Option, Schema } from 'effect'

/**
 * Owner 2026-12-14: every send flickered for half a second, the sent message drawn twice (the sending bubble and the
 * server's copy) and then jumping into place. The rows the timeline draws are read after every update between the press
 * and the settled turn: the message is one row, under one key, in one place, from the press on.
 */

const decode = Schema.decodeUnknownSync(ThreadViewMessage)
/** The id a `SendMessage` command names its send by. */
const decodeSent = Schema.decodeUnknownOption(Schema.Struct({ correlationId: Schema.String }))

const send = (model: ThreadViewModel, message: ThreadViewMessage) => ThreadViewPart.update(model, message).model

const minute = 60_000
const base = Date.UTC(2026, 11, 14, 9, 0)

const message = (seq: number, at: number, author: 'alice' | 'agent:default', parts: ThreadMessage['parts']): ThreadMessage => ({
  id: `m${seq}`,
  thread: 't1',
  seq,
  parts,
  author: { id: author, kind: author === 'alice' ? 'human' : 'agent', installation: null },
  onBehalfOf: null,
  correlationId: `c${seq}`,
  at,
})

const arrived = (posted: ThreadMessage) => decode({ _tag: 'ReceivedMessages', event: { _tag: 'Delta', message: posted, cursor: posted.seq } })

const picture = { name: 'shot.png', mediaType: 'image/png', size: 70, dataUrl: 'data:image/png;base64,AAAA', imageRef: '@Image1' }

/** Alice's page on t1 after one exchange, her draft typed. */
const idle = (options: { readonly draft: string; readonly pending?: ThreadViewModel['pending'] }): ThreadViewModel => {
  const opened = openThread(ThreadViewPart.init().model, 't1', 'Banner', undefined)
  const known = send(opened, ThreadViewMessage.ReceivedContext({ me: 'alice', agentId: 'default', model: 'scripted/default', agents: {}, profiles: [] }))
  const history = [
    message(1, base, 'alice', [{ _tag: 'Text', text: 'Hello' }]),
    message(2, base + minute, 'agent:default', [
      { _tag: 'Text', text: 'Hi' },
      { _tag: 'Extension', kind: 'agent.step', data: { runId: 'run-0', step: 1 } },
    ]),
  ]
  const loaded = history.reduce((model, posted) => send(model, arrived(posted)), known)
  // A finished turn leaves its last step's run id behind (`idleTurn`).
  return {
    ...loaded,
    turnKnown: true,
    draft: options.draft,
    pending: options.pending ?? [],
    live: { runId: 'run-0', step: 1, text: '', reasoning: '', calls: [] },
  }
}

/** One frame as the reader sees it: each row's tag and key, and the text of each person's bubble. */
const frame = (model: ThreadViewModel) =>
  Recording.timeline(model).items.map((item: Item) => ({ tag: item._tag, key: item.key, text: item._tag === 'User' ? item.text : '' }))

/** Where the message sits among the rows: a date line is drawn by the view only when the time earns it (checked below). */
const rowsOf = (frames: ReadonlyArray<ReturnType<typeof frame>>, text: string) =>
  frames.map(rows =>
    rows.filter(row => row.tag !== 'Divider').flatMap((row, index) => (row.tag === 'User' && row.text === text ? [{ key: row.key, index }] : [])),
  )

/** The server's copy of what `pressed` sent carries the press's id. */
const copyOf = (pressed: ThreadViewModel, copy: ThreadMessage): ThreadMessage => ({ ...copy, correlationId: pressed.ownSend?.key ?? '' })

/** Replays the press, the server's copy, the run's answer and its first step, keeping the frame after each one. */
const sendAndSettle = (start: ThreadViewModel, echo: ThreadMessage) => {
  const pressed = send(start, ThreadViewMessage.Submitted({}))
  const steps = [
    arrived(copyOf(pressed, echo)),
    ThreadViewMessage.StartedRun({ runId: 'run-1' }),
    decode({ _tag: 'ReceivedAgentEvent', event: { _tag: 'StepStarted', runId: 'run-1', threadId: 't1', step: 1 } }),
  ]
  const models = steps.reduce<ReadonlyArray<ThreadViewModel>>((done, step) => [...done, send(done.at(-1) ?? start, step)], [pressed])
  return models.map(frame)
}

describe('a sent message settles in place', () => {
  it('is drawn once, under one key, at one place, from the press to the running turn', () => {
    const frames = sendAndSettle(idle({ draft: 'Fix the banner' }), message(3, base + 2 * minute, 'alice', [{ _tag: 'Text', text: 'Fix the banner' }]))
    const sent = rowsOf(frames, 'Fix the banner')
    sent.forEach((rows, at) => assert.lengthOf(rows, 1, `frame ${at} draws the message once: ${JSON.stringify(frames[at])}`))
    assert.strictEqual(new Set(sent.map(rows => rows[0]?.key)).size, 1, `one key throughout: ${JSON.stringify(sent)}`)
    assert.strictEqual(new Set(sent.map(rows => rows[0]?.index)).size, 1, `one place throughout: ${JSON.stringify(sent)}`)
    // What was drawn above it stays as it was: the finished turn keeps its footer while the new one starts.
    const above = frames.map(rows => {
      const drawn = rows.filter(row => row.tag !== 'Divider')
      return JSON.stringify(
        drawn.slice(
          0,
          drawn.findIndex(row => row.text === 'Fix the banner'),
        ),
      )
    })
    assert.strictEqual(new Set(above).size, 1, `the rows above never change: ${above.join(' | ')}`)
  })

  it('after a quiet half hour, its date line is the same row before and after the server answered', () => {
    const start = idle({ draft: 'Back again' })
    const frames = sendAndSettle(start, message(3, base + 3 * 60 * minute, 'alice', [{ _tag: 'Text', text: 'Back again' }]))
    const dividers = frames.map(rows => rows.flatMap(row => (row.tag === 'Divider' ? [row.key] : [])).at(-1))
    assert.strictEqual(new Set(dividers).size, 1, `the line above the message keeps its key: ${JSON.stringify(dividers)}`)
  })

  it('with a picture, the bubble keeps its picture key as the server copy replaces the picked bytes', () => {
    const start = idle({ draft: 'what is wrong in @Image1 ', pending: [picture] })
    const echo = message(3, base + 2 * minute, 'alice', [
      { _tag: 'Text', text: 'what is wrong in @Image1' },
      { _tag: 'AttachmentRef', uri: 'artifact:shot', mediaType: 'image/png', name: 'shot.png', size: 70, imageRef: '@Image1' },
    ])
    const pressed = send(start, ThreadViewMessage.Submitted({}))
    const steps = [arrived(copyOf(pressed, echo)), ThreadViewMessage.StartedRun({ runId: 'run-1' })]
    const models = steps.reduce<ReadonlyArray<ThreadViewModel>>((done, step) => [...done, send(done.at(-1) ?? pressed, step)], [pressed])
    const sent = rowsOf(models.map(frame), 'what is wrong in @Image1')
    sent.forEach((rows, at) => assert.lengthOf(rows, 1, `frame ${at} draws the message once`))
    assert.strictEqual(new Set(sent.map(rows => rows[0]?.key)).size, 1)
    const settled = models.at(-1)
    assert.strictEqual(settled?.thumbs['artifact:shot'], picture.dataUrl, 'the server copy shows the picked picture while its thumbnail would load')
  })

  // Owner 2026-12-24: "the 'sending' state takes too long (even on not busy machines)": it stayed until the server's copy
  // was read back, long after the server had the message.
  it('stops saying it is being sent once the server has it, in the same row, before its copy is read back', () => {
    const pressed = send(idle({ draft: 'Fix the banner' }), ThreadViewMessage.Submitted({}))
    const posted = send(pressed, ThreadViewMessage.PostedMessage({ key: pressed.ownSend?.key ?? '' }))
    const own = (model: ThreadViewModel) =>
      Recording.timeline(model).items.flatMap(item =>
        item._tag === 'User' && item.text === 'Fix the banner' ? [{ pending: item.pending, posted: item.posted }] : [],
      )
    assert.deepStrictEqual(own(pressed), [{ pending: true, posted: undefined }])
    assert.deepStrictEqual(own(posted), [{ pending: true, posted: true }])
    assert.deepStrictEqual(rowsOf([frame(posted)], 'Fix the banner'), rowsOf([frame(pressed)], 'Fix the banner'))
    const read = send(posted, arrived(copyOf(pressed, message(3, base + 2 * minute, 'alice', [{ _tag: 'Text', text: 'Fix the banner' }]))))
    assert.deepStrictEqual(own(read), [{ pending: undefined, posted: undefined }])
    assert.deepStrictEqual(rowsOf([frame(read)], 'Fix the banner'), rowsOf([frame(pressed)], 'Fix the banner'))
  })

  // Owner 2026-12-25: "my message is shown as last message, that is not ok, it was sent earlier than this". The page kept
  // its own copy of the words, and drew it last again as soon as the stored message was no longer among the loaded ones.
  describe('stays where it was sent once it is no longer among the loaded messages', () => {
    const words = 'to try it on m1'
    const text = { _tag: 'Text', text: words } as const
    const shot = { _tag: 'AttachmentRef', uri: 'artifact:shot', mediaType: 'image/png', name: 'shot.png', size: 70, imageRef: '@Image1' } as const
    const note = { _tag: 'Quote', text: 'Fix the banner', messageId: 'm2', comment: 'highlight this' }
    const answers = (from: number, to: number) =>
      Array.from({ length: to - from + 1 }, (_, index) =>
        message(from + index, base + (from + index) * minute, 'agent:default', [{ _tag: 'Text', text: `Answer ${from + index}` }]),
      )
    const newestPage = (from: number, to: number) =>
      decode({ _tag: 'ReceivedMessages', event: { _tag: 'Snapshot', thread: 't1', messages: answers(from, to), cursor: to, earlier: from } })
    const drawn = (model: ThreadViewModel) => rowsOf([frame(model)], words)[0]
    const pressed = (pending: ThreadViewModel['pending'] = []) => send(idle({ draft: words, pending }), ThreadViewMessage.Submitted({}))
    const posted = (model: ThreadViewModel) => ThreadViewMessage.PostedMessage({ key: model.ownSend?.key ?? '', seq: 3 })

    for (const [name, pending, parts] of [
      ['words alone', [], [text]],
      ['a picture', [picture], [text, shot]],
      ['a picture and an annotation', [picture], [text, shot, { _tag: 'Extension', kind: 'quote', data: note }]],
    ] as const)
      it(`${name}: the page lets go of far messages, or reads the newest page after a reconnect`, () => {
        const sent = pressed([...pending])
        const copy = copyOf(sent, message(3, base + 2 * minute, 'alice', parts))
        // The answer and the copy come in either order; a new thread's create posts the words and answers no seq.
        for (const steps of [[posted(sent), arrived(copy)], [arrived(copy), posted(sent)], [arrived(copy)]]) {
          const stored = steps.reduce(send, sent)
          assert.lengthOf(drawn(stored) ?? [], 1, 'drawn once')
          const read = answers(4, 300).map(arrived).reduce(send, stored)
          const cut = send(read, ThreadViewMessage.MeasuredWindow({ threadId: 't1', opened: read.opened, from: 'm200', until: null }))
          assert.isAbove(cut.messages[0]?.seq ?? 0, 3, 'the stored message is above the loaded ones')
          assert.deepStrictEqual(drawn(cut), [], 'and is not drawn below them')
          const again = send(stored, newestPage(200, 300))
          assert.isAbove(again.messages[0]?.seq ?? 0, 3)
          assert.deepStrictEqual(drawn(again), [], 'nor after a reconnect')
        }
      })

    it('the connection was gone when its copy was posted: the newest page starts past it', () => {
      const sent = pressed()
      const waiting = send(sent, posted(sent))
      assert.lengthOf(drawn(waiting) ?? [], 1, 'shown until something at or after it is read')
      assert.deepStrictEqual(drawn(send(waiting, newestPage(200, 300))), [])
    })
  })

  // The page keeps its copy of a sent message after the send settled; that copy hid the line for the rest of the visit.
  it('says that subagents still work after the message was sent and its turn ended', () => {
    const works = ThreadViewMessage.ReceivedMirroredWork({ thread: 't1', work: { state: 'working', since: base } })
    const working = (model: ThreadViewModel) => frame(model).filter(row => row.tag === 'Working').length
    const start = send(idle({ draft: 'Fix the banner' }), works)
    assert.strictEqual(working(start), 1, 'before the send')
    const pressed = send(start, ThreadViewMessage.Submitted({}))
    assert.strictEqual(working(pressed), 0, 'not under a message on its way')
    const stored = [
      ThreadViewMessage.PostedMessage({ key: pressed.ownSend?.key ?? '', seq: 3 }),
      arrived(copyOf(pressed, message(3, base + 2 * minute, 'alice', [{ _tag: 'Text', text: 'Fix the banner' }]))),
      arrived(message(4, base + 3 * minute, 'agent:default', [{ _tag: 'Text', text: 'Done' }])),
    ].reduce(send, pressed)
    assert.strictEqual(working({ ...stored, busy: false, runId: '' }), 1, 'after it')
  })

  it('a send that did not post leaves no bubble behind', () => {
    const start = idle({ draft: 'Fix the banner' })
    const pressed = send(start, ThreadViewMessage.Submitted({}))
    const failed = send(pressed, ThreadViewMessage.SendFailed({ message: 'offline', tag: 'Offline', posted: false }))
    assert.lengthOf(rowsOf([frame(failed)], 'Fix the banner')[0] ?? [], 0)
    assert.strictEqual(failed.draft, 'Fix the banner')
  })

  it('a message sent while a turn runs is drawn once, by the server copy, with its steer status', () => {
    const start = { ...idle({ draft: 'also the footer' }), busy: true, runId: 'run-0' }
    const steps = [
      ThreadViewMessage.Submitted({}),
      arrived(message(3, base + 2 * minute, 'alice', [{ _tag: 'Text', text: 'also the footer' }])),
      ThreadViewMessage.Steered({ runId: 'run-0', delivered: 'joined', messageId: 'm3', mode: 'next-step' }),
    ]
    const models = steps.reduce<ReadonlyArray<ThreadViewModel>>((done, step) => [...done, send(done.at(-1) ?? start, step)], [])
    const sent = rowsOf(models.map(frame), 'also the footer')
    assert.deepStrictEqual(
      sent.map(rows => rows.length),
      [0, 1, 1],
    )
    assert.strictEqual(sent[1]?.[0]?.key, sent[2]?.[0]?.key)
  })
})

/**
 * Multiplayer M54: in a thread another installation hosts, every person of every other installation writes under a did,
 * so "the next human message under a did" settled this page's bubble on a third installation's words. The press stamps
 * its send with a correlation id of this page's own, which the host keeps on its copy; only that copy settles it.
 */
describe("a message sent in another installation's thread settles on its own copy", () => {
  const thread = 'notre://did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK/thread/t1'
  const bobKey = { id: 'did:key:z6MkiL5PPcjh6S214Xq7n6aPtuwvT4hFbsvGyEZpkB8rWHyg', kind: 'human', installation: null } as const
  const carolKey = { id: 'did:key:z6MkpTHR8VNsBxYAAWHut2Geadd9jSwuBV8xRoAnwWsdvktH', kind: 'human', installation: null } as const
  const posted = (seq: number, author: ThreadMessage['author'], text: string, correlationId: string): ThreadMessage => ({
    id: `m${seq}`,
    thread,
    seq,
    parts: [{ _tag: 'Text', text }],
    author,
    onBehalfOf: null,
    correlationId,
    at: base + seq * minute,
  })
  const peered = (draft: string): ThreadViewModel => {
    const opened = openThread(ThreadViewPart.init().model, thread, 'Banner', undefined)
    const known = send(opened, ThreadViewMessage.ReceivedContext({ me: 'bob', agentId: 'default', model: 'scripted/default', agents: {}, profiles: [] }))
    // The page read the thread's last run on open: it presses into a thread it knows the turn of.
    return { ...send(known, arrived(posted(1, { id: 'josselin', kind: 'human', installation: null }, 'Retries?', 'c1'))), turnKnown: true, draft }
  }
  const pendingOf = (model: ThreadViewModel) =>
    Recording.timeline(model).items.flatMap((item: Item) => (item._tag === 'User' ? [`${item.text}:${item.pending === true}`] : []))
  const sentWith = (step: ReturnType<typeof ThreadViewPart.update>) => {
    const command = step.commands.find(each => each.name === 'SendMessage')
    return command === undefined || command._tag === 'Interrupt'
      ? undefined
      : Option.getOrUndefined(Option.map(decodeSent(command.args), args => args.correlationId))
  }

  it("stays Sending… under a third installation's message, and settles on the copy carrying its correlation id", () => {
    const pressed = ThreadViewPart.update(peered('Ask the scout'), ThreadViewMessage.Submitted({}))
    const correlationId = sentWith(pressed)
    assert.isString(correlationId)
    assert.notStrictEqual(correlationId, '', 'the press names its send')
    const carols = send(pressed.model, arrived(posted(2, carolKey, 'Mine first', 'carol-web:7')))
    assert.deepStrictEqual(pendingOf(carols), ['Retries?:false', 'Mine first:false', 'Ask the scout:true'])
    const settled = send(carols, arrived(posted(3, bobKey, 'Ask the scout', correlationId ?? '')))
    assert.deepStrictEqual(pendingOf(settled), ['Retries?:false', 'Mine first:false', 'Ask the scout:false'])
  })

  it('names each press apart, and a retry of a send that may have posted keeps its name', () => {
    const first = ThreadViewPart.update(peered('One'), ThreadViewMessage.Submitted({}))
    const failed = send(first.model, ThreadViewMessage.SendFailed({ message: 'offline', tag: 'Offline', posted: false }))
    const retried = ThreadViewPart.update(failed, ThreadViewMessage.Submitted({}))
    assert.strictEqual(sentWith(retried), sentWith(first), 'the same send, perhaps already posted, keeps the id its copy carries')
    const landed = send(send(retried.model, arrived(posted(2, bobKey, 'One', sentWith(first) ?? ''))), ThreadViewMessage.StartedRun({ runId: 'run-1' }))
    const next = ThreadViewPart.update({ ...landed, draft: 'Two', busy: false }, ThreadViewMessage.Submitted({}))
    assert.notStrictEqual(sentWith(next), sentWith(first), 'the next send is another')
  })

  it("a send in this installation's own thread is named too, and another press gets another name", () => {
    const press = () => sentWith(ThreadViewPart.update(idle({ draft: 'Fix the banner' }), ThreadViewMessage.Submitted({})))
    const first = press()
    assert.notStrictEqual(first, '')
    assert.notStrictEqual(press(), first)
  })
})
