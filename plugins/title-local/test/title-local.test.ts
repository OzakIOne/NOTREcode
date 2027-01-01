import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { human } from '@notrecode/kernel-test/invocation'
import { temporaryDatabase } from '@notrecode/storage-test/database'
import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { type HealthEntry, healthList, healthReport, type HealthReportInput } from '@notrecode/runtime-contracts/health'
import { threadsRetitle, threadsSuggestTitle } from '@notrecode/thread-titles/contracts'
import { threadTitlesPlugin } from '@notrecode/thread-titles'
import { threadsPlugin } from '@notrecode/threads'
import { messagesSend, threadsCreate, threadsGet, ThreadTitles } from '@notrecode/threads/contracts'
import { Effect, FileSystem } from 'effect'
import { TestClock } from 'effect/testing'
import { beams, type TitleSession } from '../src/beam.ts'
import { TitleModelUnavailable } from '../src/onnx-session.ts'
import { type OpenTitleModel, titleLocalPlugin } from '../src/plugin.ts'
import { type Piece, SentencePiece } from '../src/tokenizer.ts'

const alice = human('alice')
const agent: Invocation = { participant: { id: 'claude', kind: 'agent', onBehalfOf: { id: 'alice', kind: 'human' } }, scope: {}, correlationId: 'turn-1' }

const words = ['▁Fix', '▁login', '▁redirect', '▁title', ':', '▁the', '▁page']
const pieces: ReadonlyArray<Piece> = [
  { piece: '<pad>', score: 0, type: 3 },
  { piece: '</s>', score: 0, type: 3 },
  { piece: '<unk>', score: 0, type: 2 },
  ...words.map(piece => ({ piece, score: -1, type: 1 })),
]
const tokenizer = SentencePiece.make(pieces)
const idOf = (piece: string) => pieces.findIndex(entry => entry.piece === piece)

/** A model that writes `Fix login redirect` on every beam, and records the ids its encoder read. */
const scriptedModel = (read: Array<ReadonlyArray<number>>): TitleSession<never> => {
  const script = [idOf('▁Fix'), idOf('▁login'), idOf('▁redirect'), 1]
  return {
    vocabulary: pieces.length,
    start: ids =>
      Effect.sync(() => {
        read.push(ids)
        let step = 0
        return {
          step: () =>
            Effect.sync(() => {
              const next = script[Math.min(step++, script.length - 1)] ?? 1
              return Float32Array.from({ length: beams * pieces.length }, (_, index) => (index % pieces.length === next ? 4 : 0))
            }),
        }
      }),
  }
}

const withKernel = <A, E>(
  plugin: ReturnType<typeof titleLocalPlugin>,
  use: (kernel: KernelShape) => Effect.Effect<A, E>,
  others: ReadonlyArray<ReturnType<typeof titleLocalPlugin>> = [],
) =>
  Effect.gen(function* () {
    const kernel = yield* makeKernelWithBus([threadsPlugin, threadTitlesPlugin(), plugin, ...others])
    return yield* use(kernel)
  }).pipe(Effect.provide(temporaryDatabase('threads.db')), Effect.provide(NodeServices.layer))

const started = (kernel: KernelShape, firstMessage: string) =>
  Effect.gen(function* () {
    const thread = yield* kernel.invoke(threadsCreate, { title: ThreadTitles.fromMessage(firstMessage) }).pipe(withInvocation(alice))
    yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: firstMessage }] }).pipe(withInvocation(alice))

    return thread
  })

describe('title-local', () => {
  it.effect('names a thread from its first message with the local model, at no cost', () => {
    const read: Array<ReadonlyArray<number>> = []
    const opened: Array<string> = []
    const open: OpenTitleModel = folder => Effect.sync(() => (opened.push(folder), { session: scriptedModel(read), tokenizer }))
    return withKernel(titleLocalPlugin({ folder: '/models/title' }, open), kernel =>
      Effect.gen(function* () {
        const thread = yield* started(kernel, 'the login page redirect loops')
        yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'The cookie is dropped.' }] }).pipe(withInvocation(agent))
        const suggestion = yield* kernel.invoke(threadsSuggestTitle, { thread: thread.id }).pipe(withInvocation(alice))
        assert.deepStrictEqual(suggestion, { title: 'Fix login redirect', suggestedBy: 'title-local/model', model: null, costMicros: 0 })
        assert.deepStrictEqual(read[0], tokenizer.encode('title: the login page redirect loops').concat(1), 'the encoder reads the prefixed first message')

        const again = yield* kernel.invoke(threadsSuggestTitle, { thread: thread.id, source: 'current-thread' }).pipe(withInvocation(alice))
        assert.strictEqual(again.title, 'Fix login redirect', 'a title asked for reads the same first message')
        assert.deepStrictEqual(opened, ['/models/title'], 'the model loads once')
      }),
    )
  })

  it.effect('renames a thread after its first answer through thread-titles', () => {
    const open: OpenTitleModel = () => Effect.succeed({ session: scriptedModel([]), tokenizer })
    return withKernel(titleLocalPlugin({ folder: '/models/title' }, open), kernel =>
      Effect.gen(function* () {
        const thread = yield* started(kernel, 'the login page redirect loops')
        const answer = yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'Fixed.' }] }).pipe(withInvocation(agent))
        const retitled = yield* kernel.invoke(threadsRetitle, { thread: thread.id, answer: answer.id }).pipe(withInvocation(alice))
        assert.deepStrictEqual(retitled, { title: 'Fix login redirect', renamed: true, skipped: null })
        assert.strictEqual((yield* kernel.invoke(threadsGet, { thread: thread.id })).title, 'Fix login redirect')
      }),
    )
  })

  it.effect('names the setting to fill when no model folder is set, and loads nothing', () => {
    const open: OpenTitleModel = () => Effect.die(new Error('no folder, no load'))
    return withKernel(titleLocalPlugin({}, open), kernel =>
      Effect.gen(function* () {
        const thread = yield* started(kernel, 'the login page redirect loops')
        const error = yield* Effect.flip(kernel.invoke(threadsSuggestTitle, { thread: thread.id }).pipe(withInvocation(alice)))
        assert.strictEqual(error._tag, 'ThreadTitleUnavailable')
        assert.include(error._tag === 'ThreadTitleUnavailable' ? error.hint : '', 'config.folder')
      }),
    )
  })

  it.effect('opens the large model by default and the small one when the setting says so', () => {
    const opened: Array<string> = []
    const open: OpenTitleModel = (folder, size) => Effect.sync(() => (opened.push(`${folder} ${size}`), { session: scriptedModel([]), tokenizer }))
    const named = (config: Parameters<typeof titleLocalPlugin>[0]) =>
      withKernel(titleLocalPlugin(config, open), kernel =>
        Effect.gen(function* () {
          const thread = yield* started(kernel, 'the login page redirect loops')
          yield* kernel.invoke(threadsSuggestTitle, { thread: thread.id }).pipe(withInvocation(alice))
        }),
      )
    return Effect.gen(function* () {
      yield* named({ folder: '/models' })
      yield* named({ folder: '/models', size: 'small' })
      assert.deepStrictEqual(opened, ['/models large', '/models small'])
    })
  })

  it.effect('names the missing model and the setting that uses the other one, and reports it to Health until a model loads', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const folder = yield* fs.makeTempDirectoryScoped()
      const reports: Array<HealthReportInput> = []
      const entryOf = (input: HealthReportInput): HealthEntry => ({
        key: `${input.source}|${input.problem}`,
        source: input.source,
        problem: input.problem,
        hint: input.hint,
        state: input.status === 'recovered' ? 'recovered' : 'failing',
        count: 1,
        firstAt: 0,
        lastAt: 0,
        lastError: input.error ?? null,
        notifiedAt: null,
      })
      const health = definePlugin({
        id: 'health-recorder',
        version: '0.0.0',
        operations: [healthReport, healthList],
        setup: Effect.succeed([
          contribute(healthReport).impl({
            name: 'recorder',
            run: input => Effect.sync(() => (reports.push(input), { entry: entryOf(input), notified: false })),
          }),
          contribute(healthList).impl({
            name: 'recorder',
            run: () =>
              Effect.sync(() => ({
                entries: reports
                  .slice(-1)
                  .map(entryOf)
                  .filter(entry => entry.state === 'failing'),
              })),
          }),
        ]),
      })
      const suggested = (kernel: KernelShape) =>
        Effect.gen(function* () {
          const thread = yield* started(kernel, 'the login page redirect loops')
          return yield* kernel.invoke(threadsSuggestTitle, { thread: thread.id }).pipe(withInvocation(alice))
        })

      const error = yield* withKernel(titleLocalPlugin({ folder }), kernel => Effect.flip(suggested(kernel)), [health])
      assert.strictEqual(error._tag, 'ThreadTitleUnavailable')
      if (error._tag !== 'ThreadTitleUnavailable') return
      assert.strictEqual(error.message, `the large title model is not in ${folder}/large`)
      assert.include(error.hint, 'notre config set plugins.builtin.title-local.config.size small')
      assert.strictEqual(reports.length, 1)
      assert.deepInclude(reports[0], { source: 'title-local.model', hint: error.hint, error: error.message })
      assert.isDefined(reports[0]?.notifyEveryMillis, 'the first report reaches the inbox at once')

      const open: OpenTitleModel = () => Effect.succeed({ session: scriptedModel([]), tokenizer })
      yield* withKernel(titleLocalPlugin({ folder, size: 'small' }, open), suggested, [health])
      assert.deepInclude(reports[1], { source: 'title-local.model', problem: reports[0]?.problem, status: 'recovered' })
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('frees the model after the minutes the setting names, and loads it again for the next title', () => {
    const log: Array<string> = []
    const open: OpenTitleModel = () =>
      Effect.acquireRelease(
        Effect.sync(() => (log.push('load'), { session: scriptedModel([]), tokenizer })),
        () => Effect.sync(() => log.push('free')),
      )
    return withKernel(titleLocalPlugin({ folder: '/models/title', keepMinutes: 10 }, open), kernel =>
      Effect.gen(function* () {
        const thread = yield* started(kernel, 'the login page redirect loops')
        const title = kernel.invoke(threadsSuggestTitle, { thread: thread.id }).pipe(withInvocation(alice))
        yield* title
        yield* TestClock.adjust('9 minutes')
        yield* title
        yield* TestClock.adjust('9 minutes')
        assert.deepStrictEqual(log, ['load'], 'each title starts the minutes again')
        yield* TestClock.adjust('1 minute')
        assert.deepStrictEqual(log, ['load', 'free'])
        yield* title
        assert.deepStrictEqual(log, ['load', 'free', 'load'])
      }),
    )
  })

  it.effect('writes one title at a time', () => {
    let writing = 0
    let most = 0
    const scripted = scriptedModel([])
    const session: TitleSession<never> = {
      vocabulary: scripted.vocabulary,
      start: ids =>
        Effect.gen(function* () {
          most = Math.max(most, ++writing)
          yield* Effect.yieldNow
          const run = yield* scripted.start(ids)
          writing--

          return run
        }),
    }
    return withKernel(
      titleLocalPlugin({ folder: '/models/title' }, () => Effect.succeed({ session, tokenizer })),
      kernel =>
        Effect.gen(function* () {
          const threads = yield* Effect.forEach(['one', 'two', 'three'], text => started(kernel, `the ${text} page`))
          yield* Effect.forEach(threads, thread => kernel.invoke(threadsSuggestTitle, { thread: thread.id }).pipe(withInvocation(alice)), {
            concurrency: 'unbounded',
          })
          assert.strictEqual(most, 1)
        }),
    )
  })

  it.effect('tries the load again after it failed, so installing the runtime needs no restart', () => {
    let attempts = 0
    const open: OpenTitleModel = () =>
      Effect.suspend(() =>
        ++attempts === 1
          ? Effect.fail(new TitleModelUnavailable({ message: 'onnxruntime-node could not be imported', hint: 'pnpm add onnxruntime-node@1.31.1' }))
          : Effect.succeed({ session: scriptedModel([]), tokenizer }),
      )
    return withKernel(titleLocalPlugin({ folder: '/models/title' }, open), kernel =>
      Effect.gen(function* () {
        const thread = yield* started(kernel, 'the login page redirect loops')
        const error = yield* Effect.flip(kernel.invoke(threadsSuggestTitle, { thread: thread.id }).pipe(withInvocation(alice)))
        assert.deepInclude(error, { _tag: 'ThreadTitleUnavailable', hint: 'pnpm add onnxruntime-node@1.31.1' })
        const suggestion = yield* kernel.invoke(threadsSuggestTitle, { thread: thread.id }).pipe(withInvocation(alice))
        assert.strictEqual(suggestion.title, 'Fix login redirect')
        assert.strictEqual(attempts, 2)
      }),
    )
  })
})
