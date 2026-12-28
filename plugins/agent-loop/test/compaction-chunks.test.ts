import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { agent, human } from '@notrecode/kernel-test/invocation'
import type { ModelRequest } from '@notrecode/models/contracts'
import { type MessagePart, messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, type Scope } from 'effect'
import { summaryChunks } from '../src/compaction.ts'
import { Conversation, type ThreadHistory } from '../src/history.ts'
import { contextCompact } from '../src/index.ts'
import { scratch, session } from './harness.ts'

const model = 'scripted/default'

const alice = human('alice')
/** The thread's own agent, posting its answers without running a turn. */
const coder = agent('agent:default', { onBehalfOf: alice.participant })

type Entry = ThreadHistory['entries'][number]

const said = (seq: number, text: string): Entry => ({ _tag: 'User', seq, id: `m${seq}`, text, attachments: [], person: true })

const transcriptOf = (entries: ReadonlyArray<Entry>, summary: ThreadHistory['summary']) =>
  Conversation.transcript(Conversation.toModelMessages({ entries, summary, pruned: new Map() }))

/** A transcript in which every line says which entry it came from, so the order of the chunks is visible. */
const line = (index: number, size: number) => `LINE-${index} ${'x'.repeat(size - 8 - String(index).length)}`

/**
 * Every test here boots the local runtime profile on a temp home (SQLite, every built-in), as `compaction.test.ts` does:
 * 0.06 to 0.35 s on a quiet machine, up to 0.9 s under CPU contention, so the budget covers that boot.
 */
const live = <A, E>(name: string, test: () => Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), 10_000)

// A 1 000-token window with compaction above half of it: the summarizer's own budget is 500 tokens, 2 000 characters.
const compaction = { contextWindow: 1_000, threshold: 0.5, keepRecentTurns: 1, pruneMinChars: 100_000 }

describe('summary chunks', () => {
  it('cuts a head larger than the summarizer budget into ordered chunks of whole entries', () => {
    const entries = Array.from({ length: 6 }, (_, index) => said(index + 1, line(index + 1, 1_500)))
    const chunks = summaryChunks({ entries, first: { summary: undefined }, pruned: new Map(), budgetChars: 4_000 })

    assert.lengthOf(chunks, 3)
    for (const chunk of chunks) assert.isAtMost(chunk.length, 4_000)
    // Every entry lands in exactly one chunk, and the chunks read in seq order: nothing is dropped and nothing reorders.
    const joined = chunks.join('\n\n')
    for (let index = 1; index <= 6; index++) {
      assert.strictEqual(joined.split(`LINE-${index} `).length, 2, `LINE-${index} appears once`)
      if (index > 1) assert.isBelow(joined.indexOf(`LINE-${index - 1} `), joined.indexOf(`LINE-${index} `))
    }
  })

  it('keeps the start and the end of one entry that alone overflows the budget', () => {
    const entries = [said(1, 'y'.repeat(10_000))]
    const chunks = summaryChunks({ entries, first: { summary: undefined }, pruned: new Map(), budgetChars: 2_000 })

    assert.lengthOf(chunks, 1)
    const chunk = chunks[0] ?? ''
    assert.include(chunk, 'characters cut')
    assert.isAtMost(chunk.length, 2_040, 'the head, the tail and the count of what was cut')
    assert.isTrue(chunk.startsWith('[#1] User: yyy'), 'the entry still opens where it opened, after the seq a point cites')
    assert.isTrue(chunk.endsWith('yyy'), 'and ends where it ended')
    assert.isBelow(chunk.length, transcriptOf(entries, undefined).length)
  })

  it('sends a head that fits as one request: the summary it replaces, then one block per entry with its seq', () => {
    const entries = [said(1, 'first'), said(2, 'second')]
    const summary = { text: 'SUMMARY', throughSeq: 0, skills: [] }
    const chunks = summaryChunks({ entries, first: { summary }, pruned: new Map(), budgetChars: 4_000 })
    const preface = Conversation.transcript(Conversation.toModelMessages({ entries: [], summary, pruned: new Map() }))

    assert.deepStrictEqual(chunks, [`${preface}\n\n[#1] User: first\n\n[#2] User: second`])
    assert.include(chunks[0] ?? '', 'SUMMARY', 'the first chunk still carries the summary the head replaces')
  })

  it('keeps every chunk inside the budget and the entries in seq order, whatever shape the head holds', () => {
    let state = 7
    const below = (limit: number) => {
      state = (state * 48_271) % 2_147_483_647
      return state % limit
    }
    const self = (seq: number, parts: ReadonlyArray<MessagePart>): Entry => ({
      _tag: 'Self',
      seq,
      message: {
        id: `m${seq}`,
        thread: 't',
        seq,
        parts: [...parts],
        author: { id: 'agent:default', kind: 'agent', installation: null },
        onBehalfOf: null,
        correlationId: `c${seq}`,
        at: seq,
      },
    })
    const shapes = (seq: number, call: string): Entry => {
      const text = `${seq} ${'x'.repeat(below(400))}`
      const result: MessagePart = { _tag: 'ToolResult', callId: call, output: text, isError: below(4) === 0 }
      const next: MessagePart = { _tag: 'ToolCall', callId: `c${seq}`, tool: 'files.read', input: { text } }
      const kinds: ReadonlyArray<() => Entry> = [
        () => said(seq, text),
        () => ({ _tag: 'Injection', seq, text }),
        () => self(seq, [{ _tag: 'Text', text }]),
        () => self(seq, [{ _tag: 'Text', text }, next]),
        () => self(seq, [next]),
        () => self(seq, [result]),
        () => self(seq, [result, next]),
        () => self(seq, []),
        () => said(seq, 'y'.repeat(9_000)),
      ]
      // The very large message is rare; everything else is as likely as the rest.
      return kinds[below(40) === 0 ? 8 : below(8)]?.() ?? said(seq, text)
    }
    for (let thread = 0; thread < 200; thread++) {
      const entries: Array<Entry> = []
      for (let seq = 1; seq <= 60; seq++) entries.push(shapes(seq, `c${seq - 1 - below(2)}`))
      const summary = thread % 2 === 0 ? undefined : { text: 'SUMMARY', throughSeq: 0, skills: [] }
      const pruned = new Map(thread % 3 === 0 ? [[`c${below(60)}`, { headChars: 20, tailChars: 20 }] as const] : [])
      const chunks = summaryChunks({ entries, first: { summary }, pruned, budgetChars: 2_000 })

      // A chunk that had to be clipped keeps its start and end around the count of what was cut, so it passes 2 000 by that line.
      for (const chunk of chunks) assert.isAtMost(chunk.length, 2_040, `thread ${thread}: a request stays inside the budget`)
      // The seq labels a point may cite read in one order across the requests, and none names a message that is not there.
      const cited = chunks.flatMap(chunk => [...chunk.matchAll(/\[#(\d+)\] /gu)].map(match => Number(match[1])))
      assert.deepStrictEqual(
        cited,
        [...cited].sort((left, right) => left - right),
        `thread ${thread}: the entries keep their order`,
      )
      assert.isTrue(
        cited.every(seq => seq >= 1 && seq <= 60),
        `thread ${thread}: every label names an entry of the head`,
      )
      if (thread % 2 === 0) assert.isFalse(chunks[0]?.startsWith('User: Summary of'), `thread ${thread}: no summary to carry`)
      else assert.include(chunks[0] ?? '', 'SUMMARY', `thread ${thread}: the first request carries the summary the head replaces`)
    }
  })

  it('renders each entry a few times, however long the head is', () => {
    let rendered = 0
    const counted = (seq: number): Entry => ({
      ...said(seq, ''),
      get text() {
        rendered++
        return line(seq, 100)
      },
    })
    const entries = Array.from({ length: 2_000 }, (_, index) => counted(index + 1))
    const chunks = summaryChunks({ entries, first: { summary: undefined }, pruned: new Map(), budgetChars: 50_000 })

    assert.lengthOf(chunks, 5)
    assert.isAtMost(rendered, entries.length * 3)
  })

  live('summarizes a head larger than the summarizer window in chunks', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const summarizerRequests: Array<ModelRequest> = []
      const answer = (request: ModelRequest) => {
        // The summary now carries the thread's own system prompt, so the purpose names it instead.
        if (request.purpose !== 'compaction') return { text: ['answer'] }
        summarizerRequests.push(request)
        return { text: [`SUMMARY-${summarizerRequests.length}`] }
      }
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: { agents: [{ id: 'default', model, tools: [] }], compaction },
          turns: Array.from({ length: 16 }, () => answer),
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'long head' })
          // Six exchanges of 1 500 characters each: about 15 000 characters of head against a summarizer that fits
          // 2 000 per request. Posted directly, so no turn runs and nothing compacts before the forced one.
          // Each message carries its own correlation id: a compaction keys its marker on it, and a shared one would look
          // like a marker that was already written.
          for (let index = 0; index < 6; index++) {
            const key = `seed-${index}`
            yield* kernel
              .invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: line(index, 1_500) }] })
              .pipe(withInvocation({ ...alice, correlationId: `${key}/ask` }))
            yield* kernel
              .invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: `ANSWER-${index} ${'z'.repeat(1_400)}` }] })
              .pipe(withInvocation({ ...coder, correlationId: `${key}/answer` }))
          }

          const compacted = yield* kernel
            .invoke(contextCompact, { threadId: thread.id, force: true })
            .pipe(withInvocation({ ...alice, correlationId: 'force/compact' }))
          assert.isTrue(compacted.compacted)
          assert.isAtLeast(summarizerRequests.length, 2, 'one request cannot carry a head of about 15 000 characters')
          for (const request of summarizerRequests) {
            const content = request.messages[0]?.role === 'user' ? request.messages[0].content : ''
            // The summarizer's own brief, its instruction, and one transcript that fits the 2 000-character budget.
            assert.isAtMost(content.length, 3_200, 'a request stays inside the summarizer budget the fixture sets')
          }
          const first = summarizerRequests[0]?.messages[0]
          assert.include(first?.role === 'user' ? first.content : '', 'Summarize this conversation:')
          const second = summarizerRequests[1]?.messages[0]
          const continued = second?.role === 'user' ? second.content : ''
          assert.include(continued, 'Summary so far:')
          assert.include(continued, 'SUMMARY-1', 'the later request carries the answer so far')

          const stored = yield* kernel.invoke(messagesList, { thread: thread.id })
          const markers = stored.messages.flatMap(message => {
            const marker = Conversation.markerOf(message)
            return marker === undefined ? [] : [marker]
          })
          assert.strictEqual(markers.at(-1)?.summary, `SUMMARY-${summarizerRequests.length}`, 'the last answer is the summary')
        }),
      )
    }),
  )
})
