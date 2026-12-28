import { assert, describe, it } from '@effect/vitest'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { type MessagePart, messagesFind, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import { type Right, threadsShare } from '../src/contracts.ts'
import { database, membersKernel, root, text } from './harness.ts'

const as = (id: string): Invocation => ({ participant: { id, kind: 'human' }, scope: {}, correlationId: `corr-${id}` })

const viewer = as('guest:inv_v:1')
const approver = as('guest:inv_p:1')
const stranger = as('guest:inv_none:1')
const agent: Invocation = {
  participant: { id: 'claude', kind: 'agent', onBehalfOf: { id: 'root', kind: 'human' } },
  scope: {},
  correlationId: 'corr-agent',
}

/** The background command's own writer: the only author whose redacted text is searched by its stored words. */
const background: Invocation = { participant: { id: 'agent-loop', kind: 'service' }, scope: {}, correlationId: 'background-command-members-find' }

const toolCall = (command: string): MessagePart => ({ _tag: 'ToolCall', callId: 'c1', tool: 'shell.run', input: { command } })

const share = (kernel: KernelShape, thread: string, rights: ReadonlyArray<Right>, with_: string) =>
  kernel.invoke(threadsShare, { thread, with: with_, rights }).pipe(withInvocation(root))

const ask = (kernel: KernelShape, thread: string, query: string, kinds: ReadonlyArray<'user' | 'agent' | 'tools'>, who: Invocation, asRedacted?: boolean) =>
  kernel.invoke(messagesFind, { thread, query, kinds, ...(asRedacted === undefined ? {} : { asRedacted }) }).pipe(withInvocation(who))

const setUp = Effect.gen(function* () {
  const kernel = yield* membersKernel()
  const open = yield* kernel.invoke(threadsCreate, { title: 'Tools hold the word' }).pipe(withInvocation(root))
  const quiet = yield* kernel.invoke(threadsCreate, { title: 'Tools hold nothing' }).pipe(withInvocation(root))
  const spoken = yield* kernel.invoke(threadsCreate, { title: 'Words shown to a reader' }).pipe(withInvocation(root))
  yield* kernel
    .invoke(messagesSend, {
      thread: spoken.id,
      parts: [{ _tag: 'Text', text: 'originalword in the words stored', redacted: 'shownword in the words shown' }],
    })
    .pipe(withInvocation(background))
  yield* share(kernel, spoken.id, ['read'], 'guest:inv_v:*')
  yield* share(kernel, spoken.id, ['read', 'approve'], 'guest:inv_p:*')
  for (const [thread, command] of [
    [open.id, 'run needle'],
    [quiet.id, 'run something else'],
  ] as const) {
    const parts: ReadonlyArray<MessagePart> = [text('needle in text')]
    yield* kernel.invoke(messagesSend, { thread, parts }).pipe(withInvocation(root))
    const toolParts: ReadonlyArray<MessagePart> = [toolCall(command)]
    yield* kernel.invoke(messagesSend, { thread, parts: toolParts }).pipe(withInvocation(agent))
    yield* share(kernel, thread, ['read'], 'guest:inv_v:*')
    yield* share(kernel, thread, ['read', 'approve'], 'guest:inv_p:*')
  }

  return { kernel, open: open.id, quiet: quiet.id, spoken: spoken.id }
})

describe('messages.find access', () => {
  it.live('a caller without read is refused', () =>
    Effect.gen(function* () {
      const { kernel, open } = yield* setUp
      const refused = yield* Effect.flip(ask(kernel, open, 'needle', ['user', 'agent'], stranger))
      assert.strictEqual(refused._tag, 'OperationDenied')
    }).pipe(Effect.provide(database)),
  )

  it.live('a reader without approve gets toolsHidden and the same answer whether a tool call holds the word or not', () =>
    Effect.gen(function* () {
      const { kernel, open, quiet } = yield* setUp
      const held = yield* ask(kernel, open, 'needle', ['user', 'agent', 'tools'], viewer)
      const absent = yield* ask(kernel, quiet, 'needle', ['user', 'agent', 'tools'], viewer)
      assert.isTrue(held.toolsHidden)
      assert.isTrue(absent.toolsHidden)
      const shape = (answer: typeof held) => ({
        found: answer.found.map(hit => [hit.seq, hit.callId, hit.count]),
        newest: answer.newest,
        searchedTo: answer.searchedTo,
        toolsHidden: answer.toolsHidden,
      })
      assert.deepStrictEqual(shape(held), shape(absent), 'the answer gives no sign of which tool calls hold the word')
      assert.deepStrictEqual(shape(held).found, [[1, '', 1]])
      assert.isNull(held.searchedTo)
      assert.strictEqual(held.newest, 2)

      const toolsOnly = yield* ask(kernel, open, 'needle', ['tools'], viewer)
      assert.deepStrictEqual(toolsOnly, { found: [], newest: 2, searchedTo: null, toolsHidden: true })
    }).pipe(Effect.provide(database)),
  )

  it.live('a reader without approve finds only the words messages.list shows, whatever kinds or asRedacted it asks with', () =>
    Effect.gen(function* () {
      const { kernel, spoken } = yield* setUp
      const kindSets: ReadonlyArray<ReadonlyArray<'user' | 'agent' | 'tools'>> = [['user', 'agent'], ['tools'], ['user', 'agent', 'tools']]
      for (const kinds of kindSets) {
        const nowhere = yield* ask(kernel, spoken, 'nowhereword', kinds, viewer)
        for (const asRedacted of [undefined, false] as const) {
          const hidden = yield* ask(kernel, spoken, 'originalword', kinds, viewer, asRedacted)
          assert.deepStrictEqual(hidden, nowhere)
          assert.deepStrictEqual(hidden.found, [])
          assert.strictEqual(hidden.toolsHidden, kinds.includes('tools'))
        }
      }

      const shown = yield* ask(kernel, spoken, 'shownword', ['user', 'agent'], viewer)
      assert.deepStrictEqual(
        shown.found.map(hit => [hit.seq, hit.callId, hit.count]),
        [[1, '', 1]],
      )
      assert.isFalse(shown.toolsHidden)
      const shownWithTools = yield* ask(kernel, spoken, 'shownword', ['user', 'agent', 'tools'], viewer)
      assert.deepStrictEqual(
        shownWithTools.found.map(hit => [hit.seq, hit.callId, hit.count]),
        [[1, '', 1]],
      )
      assert.isTrue(shownWithTools.toolsHidden)
      assert.deepStrictEqual((yield* ask(kernel, spoken, 'shownword', ['tools'], viewer)).found, [])

      const approverOriginal = yield* ask(kernel, spoken, 'originalword', ['user', 'agent'], approver)
      assert.deepStrictEqual(
        approverOriginal.found.map(hit => [hit.seq, hit.callId, hit.count]),
        [[1, '', 1]],
      )
      assert.deepStrictEqual((yield* ask(kernel, spoken, 'shownword', ['user', 'agent'], approver)).found, [])
    }).pipe(Effect.provide(database)),
  )

  it.live('a reader who may approve sees the tool calls the others do not', () =>
    Effect.gen(function* () {
      const { kernel, open, quiet } = yield* setUp
      const held = yield* ask(kernel, open, 'needle', ['user', 'agent', 'tools'], approver)
      assert.isFalse(held.toolsHidden)
      assert.deepStrictEqual(
        held.found.map(hit => [hit.seq, hit.callId, hit.count]),
        [
          [2, 'c1', 1],
          [1, '', 1],
        ],
      )
      const absent = yield* ask(kernel, quiet, 'needle', ['user', 'agent', 'tools'], approver)
      assert.isFalse(absent.toolsHidden)
      assert.deepStrictEqual(
        absent.found.map(hit => [hit.seq, hit.callId, hit.count]),
        [[1, '', 1]],
      )
    }).pipe(Effect.provide(database)),
  )
})
