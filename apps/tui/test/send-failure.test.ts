import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { messagesList, messagesSend, type Thread, threadsCreate, ThreadsStorageFailure } from '@notrecode/threads/contracts'
import type { Connection } from '@notrecode/sdk/client'
import { Effect } from 'effect'
import { runCommand } from '../src/app/commands.ts'
import { DraftHistory } from '../src/app/draft-history.ts'
import { TuiModel, type Model, type Msg } from '../src/app/model.ts'
import { PromptHistory } from '../src/app/prompt-history.ts'
import { Text } from '../src/render/text.ts'
import { makeInputDecoder } from '../src/input/keys.ts'
import { bootedConnection, loadedBoot } from './booted-connection.ts'
import { charInput, keyInput, makeRawDriver, scratchHome } from './harness.ts'

await loadedBoot()

/**
 * A send the kernel refuses gives the draft back: the composer cleared when the prompt went out holds exactly what it
 * cleared — the text, the caret and the collapsed paste blocks — the banner names the way back, and nothing the failed
 * send touched becomes a prompt to walk back to. (Work order S20, VISION §10.43.)
 */

/** The kernel's own send, refused before anything is posted: a real store, a failing `messages.send` impl. */
const refusingSend = definePlugin({
  id: 'send-failure',
  version: '0.0.0',
  operations: [messagesSend],
  setup: Effect.succeed([
    contribute(messagesSend).impl({
      name: 'refusing',
      strength: 'default',
      overrides: ['threads/sqlite'],
      run: () =>
        Effect.fail(
          new ThreadsStorageFailure({
            message: 'the message store refused the write',
            hint: 'free space on the disk, then send again',
          }),
        ),
    }),
  ]),
})

const base = (threads: ReadonlyArray<Thread>, selected: string | null): Model => ({
  ...TuiModel.initial({ width: 80, height: 24, channel: 'local' }),
  connection: 'ready',
  me: 'local',
  threads,
  selected,
})

/** The TUI's own loop over the raw decoder, with the commands it asked the runtime for. */
const drive = (start: Model) => {
  const tui = makeRawDriver(start)
  const decode = makeInputDecoder()
  /** Commands the update asked for since the last `take`, so a test sees one step's work. */
  let seen = 0
  const feed = (inputs: ReadonlyArray<Parameters<typeof decode>[0]>) => {
    for (const input of inputs) for (const event of decode(input)) tui.send({ _tag: 'Input', event })
  }
  return {
    get model() {
      return tui.model
    },
    get screen() {
      return tui.screen
    },
    send: tui.send,
    bytes: tui.bytes,
    type: (text: string) => feed(Text.graphemes(text).map(charInput)),
    press: (...ids: ReadonlyArray<string>) => feed(ids.map(keyInput)),
    /** One long bracketed paste, as the terminal delivers it: a collapsed block in the composer. */
    paste: (text: string) => tui.bytes(`\u001b[200~${text}\u001b[201~`),
    take: () => {
      const commands = tui.commands.slice(seen)
      seen = tui.commands.length
      return commands
    },
  }
}

type Driven = ReturnType<typeof drive>
/** Runs the commands one key asked for, and applies what the kernel answered, as the runtime does. */
const deliver = (connection: Connection, tui: Driven, commands: ReadonlyArray<Parameters<typeof runCommand>[1]>) =>
  Effect.gen(function* () {
    const answered: Array<Msg> = []
    for (const command of commands) yield* runCommand(connection, command, msg => Effect.sync(() => void answered.push(msg)))

    for (const msg of answered) tui.send(msg)
    return answered
  })

interface Scene {
  readonly connection: Connection
  /** The first thread, the one every test types in. */
  readonly thread: Thread
  readonly threads: ReadonlyArray<Thread>
  readonly tui: Driven
}

/** One scratch installation whose `messages.send` refuses, the threads a test types in, and the TUI loop over them. */
const scene = <A, E>(titles: ReadonlyArray<string>, use: (scene: Scene) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const home = yield* scratchHome({})
    const connection = yield* bootedConnection({ home, project: null, capabilities: [], plugins: [refusingSend] })
    yield* Effect.addFinalizer(() => connection.close)
    const threads: Array<Thread> = []
    for (const title of titles) threads.push(yield* connection.invoke(threadsCreate, { title }))
    const first = threads[0]
    if (first === undefined) throw new Error('a scene needs one thread')
    return yield* use({ connection, thread: first, threads, tui: drive(base(threads, first.id)) })
  }).pipe(Effect.scoped)

/** Enter, then the kernel's answer: the one sequence every test here starts from. */
const send = (connection: Connection, tui: Driven) =>
  Effect.gen(function* () {
    tui.press('return')
    const commands = tui.take()
    assert.deepStrictEqual(
      commands.map(command => command._tag),
      ['SendAndRun'],
      'Enter asks the runtime to send the draft and start the turn',
    )
    const answered = yield* deliver(connection, tui, commands)
    assert.deepStrictEqual(
      answered.map(msg => msg._tag),
      ['SendFailed'],
      'the refusal is one banner, not a retry',
    )
  })

describe('a failed send', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect(
      'gives the composer back the text it cleared, and the banner names the way to retry',
      () =>
        scene(['Ship the flaky watcher fix'], ({ connection, thread, tui }) =>
          Effect.gen(function* () {
            tui.type('hello')
            tui.press('return')
            assert.strictEqual(tui.model.composer.text, '', 'the composer clears while the send is out')
            const commands = tui.take()
            assert.deepStrictEqual(
              commands.map(command => command._tag),
              ['SendAndRun'],
              'Enter asks the runtime to send the draft and start the turn',
            )
            const answered = yield* deliver(connection, tui, commands)
            assert.deepStrictEqual(
              answered.map(msg => msg._tag),
              ['SendFailed'],
              'the refusal is one banner, not a retry',
            )

            assert.strictEqual(tui.model.composer.text, 'hello', 'the draft the send cleared is back in the composer')
            assert.strictEqual(tui.model.composer.caret, 'hello'.length, 'with the caret where it was left')
            assert.include(tui.model.error, 'free space on the disk', 'the banner keeps the kernel’s hint')
            assert.include(tui.model.error, 'press enter to retry', 'and names the recovery the draft makes possible')
            assert.include(tui.screen, 'hello', 'the restored draft is drawn')
            const page = yield* connection.invoke(messagesList, { thread: thread.id })
            assert.lengthOf(page.messages, 0, 'the kernel posted nothing, so sending the restored draft again is not a duplicate')
          }),
        ),
      20_000,
    )

    it.effect(
      'gives back the caret and the collapsed paste blocks exactly, not the text alone',
      () =>
        scene(['Paste the log'], ({ connection, tui }) =>
          Effect.gen(function* () {
            tui.paste(Array.from({ length: 42 }, (_, index) => `line ${index + 1}`).join('\n'))
            tui.type(' then explain')
            const typed = tui.model.composer.text
            const carved = tui.model.composer.caret
            assert.strictEqual(typed, '[pasted 42 lines] then explain', 'the paste is one collapsed block in the draft')
            assert.lengthOf(tui.model.pastes, 1)

            yield* send(connection, tui)

            assert.strictEqual(tui.model.composer.text, typed, 'the same text, marker and all')
            assert.strictEqual(tui.model.composer.caret, carved, 'the same caret')
            assert.deepStrictEqual(tui.model.pastes, [
              { marker: '[pasted 42 lines]', text: Array.from({ length: 42 }, (_, index) => `line ${index + 1}`).join('\n'), expanded: false },
            ])
            assert.include(tui.screen, '▸ [pasted 42 lines]', 'and the block collapses again, as it was')
          }),
        ),
      20_000,
    )

    it.effect(
      'keeps the refused draft out of prompt history, and out of the thread’s drafts, until it is sent',
      () =>
        scene(['Ship the flaky watcher fix'], ({ connection, thread, tui }) =>
          Effect.gen(function* () {
            tui.type('hello')
            yield* send(connection, tui)

            const page = yield* connection.invoke(messagesList, { thread: thread.id })
            assert.lengthOf(page.messages, 0, 'a refused send posts nothing, so there is no prompt to walk to')
            assert.deepStrictEqual(PromptHistory.prompts(tui.model), [], 'the history is the thread’s own messages, still none')
            assert.isUndefined(tui.model.drafts.walk, 'and no walk opened to hold the failed prompt')
            assert.isUndefined(DraftHistory.of(tui.model.drafts, thread.id), 'the draft is in the composer, not stored twice')

            // Up on the first line of a draft with no history asks for a prompt: there is none, and the draft stays whole.
            tui.press('up')
            assert.strictEqual(tui.model.composer.text, 'hello', 'the key leaves the restored draft alone')
            assert.isUndefined(tui.model.drafts.walk)

            // Typing in it is the person’s own draft again: the restoration ends where the draft begins.
            tui.type(' there')
            assert.strictEqual(tui.model.composer.text, 'hello there', 'the restored draft is editable, as any draft is')
            tui.press('return')
            assert.deepStrictEqual(
              tui.take().map(command => command._tag),
              ['SendAndRun'],
              'and Enter asks for it again',
            )
          }),
        ),
      20_000,
    )

    it.effect(
      'gives the draft back only when the send itself failed, never for another command’s failure',
      () =>
        scene(['Ship the flaky watcher fix'], ({ thread, tui }) =>
          // Nothing here waits on the kernel: the failure and the landing arrive as the Messages the runtime feeds.
          Effect.sync(() => {
            tui.type('hello')
            tui.press('return')
            assert.strictEqual(tui.model.composer.text, '', 'the composer clears while the send is out')
            assert.deepStrictEqual(
              tui.take().map(command => command._tag),
              ['SendAndRun'],
              'Enter asks the runtime to send the draft and start the turn',
            )

            // A command that has nothing to do with the send fails while it is in the air: the banner says so, and the
            // prompt stays out, because the send this session owes the person is still the one being written.
            tui.send({ _tag: 'Failed', message: 'the inbox read failed → run `notre doctor`' })
            assert.strictEqual(tui.model.composer.text, '', 'another command’s failure gives no draft back')
            assert.include(tui.model.error, 'the inbox read failed', 'the banner still names what failed')

            // Then the send lands: the transcript holds the prompt, and nothing is left in the composer to send twice.
            tui.send({ _tag: 'RunStarted', thread: thread.id, runId: 'run-1' })
            assert.strictEqual(tui.model.composer.text, '', 'the send landed with the composer empty')
            assert.isUndefined(DraftHistory.of(tui.model.drafts, thread.id), 'and no draft waits to be sent a second time')
            assert.deepStrictEqual(
              tui.take().map(command => command._tag),
              [],
              'nothing asked the runtime for a second send',
            )
          }),
        ),
      20_000,
    )

    it.effect(
      'never overwrites a draft typed into another thread while the send was out',
      () =>
        scene(['Ship the flaky watcher fix', 'Port the inbox to the TUI'], ({ connection, thread, threads, tui }) =>
          Effect.gen(function* () {
            const second = threads[1]
            if (second === undefined) throw new Error('the scene needs two threads')
            tui.type('hello')
            tui.press('return')
            const commands = tui.take()
            // The person moves on while the send is in the air, and starts another prompt.
            tui.send({ _tag: 'ThreadSelect', id: second.id })
            tui.type('later')
            yield* deliver(connection, tui, commands)

            assert.strictEqual(tui.model.composer.text, 'later', 'the prompt typed since is never eaten')
            assert.strictEqual(DraftHistory.of(tui.model.drafts, thread.id)?.text, 'hello', 'the refused draft waits in the thread it was typed in')
            assert.include(tui.model.error, 'waits in the thread you typed it in', 'and the banner says where it went')

            tui.send({ _tag: 'ThreadSelect', id: thread.id })
            assert.strictEqual(tui.model.composer.text, 'hello', 'switching back finds it, whole')
          }),
        ),
      20_000,
    )
  })
})
