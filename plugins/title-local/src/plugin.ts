import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { ThreadTitleUnavailable, type ThreadTitleSuggestion, threadsSuggestTitle } from '@notrecode/thread-titles/contracts'
import { firstExchangeMessages, firstExchangeOf, textOf } from '@notrecode/thread-titles/exchange'
import { openHealth, reportHealth } from '@notrecode/runtime-contracts/health'
import { messagesList } from '@notrecode/threads/contracts'
import { Duration, Effect, FileSystem, Path, RcRef, Schema, type Scope, Semaphore } from 'effect'
import { type TitleSession, titleCandidates } from './beam.ts'
import { defaultKeepMinutes, defaultSize, defaultThreads, type TitleLocalConfig, type TitleModelSize } from './config.ts'
import { openOnnxTitleSession, TitleModelUnavailable } from './onnx-session.ts'
import { pickTitle } from './picker.ts'
import { SentencePiece, type Tokenizer } from './tokenizer.ts'

/** What answers titles: a session over the model and the tokenizer of the same folder. */
interface TitleModel {
  readonly session: TitleSession<TitleModelUnavailable>
  readonly tokenizer: Tokenizer
}

/** Opens the model `size` from its subfolder of the model folder; closing the scope frees its memory. */
export type OpenTitleModel = (
  folder: string,
  size: TitleModelSize,
  threads: number,
) => Effect.Effect<TitleModel, TitleModelUnavailable, FileSystem.FileSystem | Path.Path | Scope.Scope>

const ModelShape = Schema.Struct({ num_heads: Schema.Int, d_kv: Schema.Int, vocab_size: Schema.Int })

const otherSize = { large: 'small', small: 'large' } as const satisfies Record<TitleModelSize, TitleModelSize>

const missingModel = (folder: string, size: TitleModelSize) =>
  new TitleModelUnavailable({
    message: `the ${size} title model is not in ${folder}`,
    hint: `Put its files in that folder, or use the ${otherSize[size]} model instead: Settings › Plugins › Local titles › Size (\`notre config set plugins.builtin.title-local.config.size ${otherSize[size]}\`).`,
  })

/** One model's subfolder, as the notre-title export writes it, run by onnxruntime-node. */
const openFolderModel: OpenTitleModel = Effect.fn('title model folder open')(function* (root: string, size: TitleModelSize, threads: number) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const folder = path.join(root, size)
  const there = yield* fs.exists(path.join(folder, 'config.json')).pipe(Effect.orElseSucceed(() => false))
  if (!there) return yield* missingModel(folder, size)
  const unreadable = (what: string) => (cause: unknown) =>
    new TitleModelUnavailable({
      message: `${what} in ${folder} could not be read: ${String(cause)}`,
      hint: 'Copy the files of the notre-title export into that folder again, then ask for a title again.',
    })
  const shape = yield* fs
    .readFileString(path.join(folder, 'config.json'))
    .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(ModelShape))), Effect.mapError(unreadable('config.json')))
  const tokenizer = yield* fs.readFile(path.join(folder, 'spiece.model')).pipe(
    Effect.mapError(unreadable('spiece.model')),
    Effect.flatMap(bytes => Effect.try({ try: () => SentencePiece.make(SentencePiece.readPieces(bytes)), catch: unreadable('spiece.model') })),
  )
  const session = yield* openOnnxTitleSession({
    folder,
    fileIn: name => path.join(folder, name),
    heads: shape.num_heads,
    keySize: shape.d_kv,
    vocabulary: shape.vocab_size,
    threads,
  })

  return { session, tokenizer }
})

/** An automatic title fails with nobody watching, so a model that does not load goes to Health, which tells the inbox. */
const healthSource = 'title-local.model'
const healthProblem = 'Local titles cannot load its title model, so new threads keep their first message as title'
const dayMillis = 86_400_000

const reportUnloaded = (error: { readonly message: string; readonly hint: string }) =>
  reportHealth({ source: healthSource, problem: healthProblem, hint: error.hint, error: error.message, notifyEveryMillis: dayMillis })

/** Answers the report of an earlier load, also one from before a settings change or a restart. */
const reportLoaded = openHealth(source => source === healthSource).pipe(
  Effect.flatMap(
    Effect.forEach(({ source, problem }) => reportHealth({ source, problem, hint: 'Nothing to do: the title model loaded.', status: 'recovered' }), {
      discard: true,
    }),
  ),
)

const noFolder = new TitleModelUnavailable({
  message: 'no folder holds the local title models',
  hint: 'Set Settings › Plugins › Local titles › Folder (`notre config set plugins.builtin.title-local.config.folder <folder>`), or turn Local titles off.',
})

/**
 * Local titles: replaces the title source of `thread-titles` with a small T5 model run on this machine, its beam titles
 * checked by the picker. It names a thread from the first message a person wrote, the text it was trained on, for an
 * automatic title and for one asked for alike. Off by default; the model loads on the first title and is freed once no title
 * was asked for during `keepMinutes`.
 */
export const titleLocalPlugin = (config: TitleLocalConfig = {}, open: OpenTitleModel = openFolderModel) =>
  definePlugin({
    id: 'title-local',
    version: '0.1.0',
    setup: Effect.gen(function* () {
      const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>()
      const folder = config.folder
      /** One title at a time: each one under way needs its own working memory. */
      const writing = yield* Semaphore.make(1)
      /** A failed load is not kept, so installing the runtime or fixing the folder needs no restart. */
      const model = yield* RcRef.make({
        acquire:
          folder === undefined
            ? Effect.fail(noFolder)
            : open(folder, config.size ?? defaultSize, config.threads ?? defaultThreads).pipe(Effect.tap(() => reportLoaded)),
        idleTimeToLive: Duration.minutes(config.keepMinutes ?? defaultKeepMinutes),
      })

      const suggest = (input: typeof threadsSuggestTitle.input.Type) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const page = yield* kernel.invoke(messagesList, { thread: input.thread, order: 'asc', limit: firstExchangeMessages })
          const exchange = firstExchangeOf(page.messages)
          if (exchange === undefined)
            return yield* new ThreadTitleUnavailable({
              message: 'the thread has no message from a person to name it from',
              hint: 'Send the thread its first message, then ask for a title again.',
            })
          const message = textOf(exchange.prompt)
          const candidates = yield* RcRef.get(model).pipe(
            Effect.tapError(reportUnloaded),
            Effect.flatMap(({ session, tokenizer }) => titleCandidates(session, tokenizer, message)),
            Effect.scoped,
            writing.withPermit,
          )
          const picked = pickTitle(candidates, message)
          yield* Effect.annotateCurrentSpan({ 'title.candidates': candidates.length, 'title.passed': picked.passed })
          if (picked.title === '')
            return yield* new ThreadTitleUnavailable({
              message: 'the local title model wrote no title for this thread',
              hint: 'Rename the thread from the thread list, or turn Local titles off to use the title model of Generated titles.',
            })

          return { title: picked.title, suggestedBy: 'title-local/model', model: null, costMicros: 0 } satisfies ThreadTitleSuggestion
        }).pipe(
          Effect.catchTag('TitleModelUnavailable', error => Effect.fail(new ThreadTitleUnavailable({ message: error.message, hint: error.hint }))),
          Effect.provide(services),
          Effect.withSpan('thread title local', { attributes: { source: input.source ?? 'first-exchange' } }),
        )

      return [contribute(threadsSuggestTitle).impl({ name: 'model', strength: 'default', overrides: ['thread-titles/model'], run: suggest })]
    }),
  })
