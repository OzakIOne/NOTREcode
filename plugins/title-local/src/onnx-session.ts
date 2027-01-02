import { Effect, Schema } from 'effect'

import type { DecoderRun, TitleSession } from './beam.ts'
import { beams } from './beam.ts'

/**
 * The model runner: onnxruntime-node over the encoder and the decoder that the notre-title `export.py` writes.
 * The package is not a dependency of notrecode (orchestrator, mail d398556a: it stays out of the default install); the
 * plugin lists it under `notrecode.requires.packages`, the enable refuses while it is missing, and it is imported on the
 * first title only. The types below are the part of its API this file calls, checked against onnxruntime-node 1.31.1.
 */

const onnxRuntimePackage = 'onnxruntime-node'
const onnxRuntimeVersion = '1.31.1'

interface OrtTensor {
  readonly data: unknown
  readonly dims: ReadonlyArray<number>
}
interface OrtSession {
  readonly inputNames: ReadonlyArray<string>
  readonly outputNames: ReadonlyArray<string>
  readonly run: (feeds: Record<string, OrtTensor>) => Promise<Record<string, OrtTensor>>
  /** Frees the model's memory, which garbage collection alone does not. */
  readonly release: () => Promise<void>
}
interface OrtModule {
  readonly Tensor: new (type: 'float32' | 'int64', data: Float32Array | BigInt64Array, dims: ReadonlyArray<number>) => OrtTensor
  readonly InferenceSession: {
    readonly create: (
      path: string,
      options: {
        readonly intraOpNumThreads: number
        readonly interOpNumThreads: number
        readonly graphOptimizationLevel: 'all'
        readonly executionProviders: ReadonlyArray<string>
      },
    ) => Promise<OrtSession>
  }
}

/** onnxruntime-node is not installed here, or the model files could not be loaded or run. */
export class TitleModelUnavailable extends Schema.TaggedError<TitleModelUnavailable>()('TitleModelUnavailable', {
  message: Schema.String,
  hint: Schema.String,
}) {}

const missingRuntime = (cause: unknown) =>
  new TitleModelUnavailable({
    message: `${onnxRuntimePackage} could not be imported: ${String(cause)}`,
    hint: `Install it where notrecode resolves its plugins' imports (pnpm add ${onnxRuntimePackage}@${onnxRuntimeVersion}), then ask for a title again.`,
  })

const failedRun = (folder: string) => (cause: unknown) =>
  new TitleModelUnavailable({
    message: `the title model in ${folder} could not run: ${String(cause)}`,
    hint: 'Copy the files of the notre-title export into that folder again (encoder.onnx, decoder.onnx, weights.bin, spiece.model and config.json), then ask for a title again.',
  })

/**
 * The module specifier sits in a variable so no bundler or type check tries to resolve a package notrecode does not
 * depend on; the import happens on the first title, never at boot.
 */
const importRuntime = Effect.tryPromise({
  try: async () => {
    const loaded: { readonly default?: OrtModule } & Partial<OrtModule> = await import(onnxRuntimePackage)
    // SAFETY: a module with an InferenceSession export is the ESM build of onnxruntime-node, whose named exports are OrtModule.
    const runtime = loaded.InferenceSession === undefined ? loaded.default : (loaded as OrtModule)
    if (runtime === undefined) throw new Error('the package has no InferenceSession')
    return runtime
  },
  catch: missingRuntime,
})

export interface OnnxTitleSessionOptions {
  readonly folder: string
  /** `path.join(folder, name)`, from the platform's Path service. */
  readonly fileIn: (name: string) => string
  /** `num_heads`, `d_kv` and `vocab_size` of the model's `config.json`. */
  readonly heads: number
  readonly keySize: number
  readonly vocabulary: number
  readonly threads: number
}

const floatData = (tensor: OrtTensor | undefined, name: string): Float32Array => {
  if (tensor === undefined || !(tensor.data instanceof Float32Array)) throw new Error(`the model returned no float output ${name}`)
  return tensor.data
}

/**
 * The two models of the folder. The encoder also writes the message's attention keys, one copy that every beam reads; the
 * decoder returns only the keys of the words written so far, so a step copies kilobytes instead of the whole message's keys.
 * Closing the scope releases both.
 */
export const openOnnxTitleSession = Effect.fn('title model open')(function* (options: OnnxTitleSessionOptions) {
  const ort = yield* importRuntime
  const failed = failedRun(options.folder)
  const sessionOptions = {
    intraOpNumThreads: options.threads,
    interOpNumThreads: 1,
    graphOptimizationLevel: 'all',
    executionProviders: ['cpu'],
  } as const
  const opened = (name: string) =>
    Effect.acquireRelease(Effect.tryPromise({ try: () => ort.InferenceSession.create(options.fileIn(name), sessionOptions), catch: failed }), session =>
      Effect.ignore(Effect.tryPromise(() => session.release())),
    )
  const [encoder, decoder] = yield* Effect.all([opened('encoder.onnx'), opened('decoder.onnx')], { concurrency: 2 })
  const pastNames = decoder.inputNames.filter(name => name.startsWith('past_key_values'))
  const { heads, keySize, vocabulary } = options
  const run = (session: OrtSession, feeds: Record<string, OrtTensor>) => Effect.tryPromise({ try: () => session.run(feeds), catch: failed })
  const int64 = (values: ReadonlyArray<number>, dims: ReadonlyArray<number>) => new ort.Tensor('int64', BigInt64Array.from(values, BigInt), dims)
  const float = (data: Float32Array, dims: ReadonlyArray<number>) => new ort.Tensor('float32', data, dims)
  /** Beam `b` of the result holds beam `keep[b]` of `tensor`. */
  const reorder = (tensor: OrtTensor, keep: ReadonlyArray<number>): OrtTensor => {
    const data = floatData(tensor, 'present')
    const size = data.length / beams
    const next = new Float32Array(data.length)
    keep.forEach((from, beam) => next.set(data.subarray(from * size, (from + 1) * size), beam * size))
    return float(next, tensor.dims)
  }

  const start = (ids: ReadonlyArray<number>) =>
    Effect.gen(function* () {
      const length = ids.length
      const encoded = yield* run(encoder, {
        input_ids: int64(ids, [1, length]),
        attention_mask: int64(
          ids.map(() => 1),
          [1, length],
        ),
      })
      const mask = int64(
        Array.from({ length: beams * length }, () => 1),
        [beams, length],
      )
      const messageKeys: Record<string, OrtTensor> = {}
      for (const name of pastNames.filter(past => !past.includes('.decoder.'))) {
        const key = encoded[name.replace('past_key_values', 'present')]
        if (key === undefined) return yield* failed(`the encoder wrote no ${name}`)
        messageKeys[name] = key
      }
      const wordNames = pastNames.filter(name => name.includes('.decoder.'))
      let words: Record<string, OrtTensor> = Object.fromEntries(wordNames.map(name => [name, float(new Float32Array(0), [beams, heads, 0, keySize])]))
      /** What the last step wrote, in the beam order of that step. */
      let written: Record<string, OrtTensor> = {}
      const decoderRun: DecoderRun<TitleModelUnavailable> = {
        step: (tokens, keep) =>
          Effect.gen(function* () {
            if (keep !== null) {
              words = yield* Effect.try({
                try: () =>
                  Object.fromEntries(
                    wordNames.map(name => {
                      const fresh = written[name.replace('past_key_values', 'present')]
                      if (fresh === undefined) throw new Error(`the decoder wrote no ${name}`)
                      return [name, reorder(fresh, keep)]
                    }),
                  ),
                catch: failed,
              })
            }
            const outputs = yield* run(decoder, {
              encoder_attention_mask: mask,
              input_ids: int64(tokens, [beams, 1]),
              ...messageKeys,
              ...words,
            })
            written = outputs
            const logitsTensor = outputs['logits']
            const all = yield* Effect.try({ try: () => floatData(logitsTensor, 'logits'), catch: failed })
            const positions = logitsTensor?.dims[1] ?? 1
            // The last position of each beam; with cached keys there is only one.
            const logits = new Float32Array(beams * vocabulary)
            for (let beam = 0; beam < beams; beam++) {
              const from = (beam * positions + positions - 1) * vocabulary
              logits.set(all.subarray(from, from + vocabulary), beam * vocabulary)
            }

            return logits
          }),
      }

      return decoderRun
    })

  return { vocabulary, start } satisfies TitleSession<TitleModelUnavailable>
})
