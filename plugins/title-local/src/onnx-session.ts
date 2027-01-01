import { Effect, Schema } from 'effect'

import type { DecoderRun, TitleSession } from './beam.ts'
import { beams } from './beam.ts'

/**
 * The model runner: onnxruntime-node over the encoder and the merged decoder that the notre-title `export.py` writes.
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
}
interface OrtModule {
  readonly Tensor: new (type: 'float32' | 'int64' | 'bool', data: Float32Array | BigInt64Array | Uint8Array, dims: ReadonlyArray<number>) => OrtTensor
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
    hint: 'Point Settings › Plugins › Local titles › Model folder at a folder holding encoder_model.onnx, decoder_model_merged.onnx, spiece.model and config.json, as the notre-title export writes them.',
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

/** An encoder and a merged decoder over the model folder, with the cached keys of each beam handled as `notre_title.py` does. */
export const openOnnxTitleSession = Effect.fn('title model open')(function* (options: OnnxTitleSessionOptions) {
  const ort = yield* importRuntime
  const failed = failedRun(options.folder)
  const sessionOptions = {
    intraOpNumThreads: options.threads,
    interOpNumThreads: 1,
    graphOptimizationLevel: 'all',
    executionProviders: ['cpu'],
  } as const
  const [encoder, decoder] = yield* Effect.tryPromise({
    try: () =>
      Promise.all([
        ort.InferenceSession.create(options.fileIn('encoder_model.onnx'), sessionOptions),
        ort.InferenceSession.create(options.fileIn('decoder_model_merged.onnx'), sessionOptions),
      ]),
    catch: failed,
  })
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
      const hidden = yield* Effect.try({ try: () => floatData(encoded['last_hidden_state'], 'last_hidden_state'), catch: failed })
      const repeated = new Float32Array(hidden.length * beams)
      for (let beam = 0; beam < beams; beam++) repeated.set(hidden, beam * hidden.length)
      const hiddenState = float(repeated, [beams, length, hidden.length / length])
      const mask = int64(
        Array.from({ length: beams * length }, () => 1),
        [beams, length],
      )
      let past: Record<string, OrtTensor> = Object.fromEntries(
        pastNames.map(name => {
          // The first step reads no cached keys (`use_cache_branch` is false), but the inputs still need their shapes.
          const positions = name.includes('.decoder.') ? 0 : length
          return [name, float(new Float32Array(beams * heads * positions * keySize), [beams, heads, positions, keySize])]
        }),
      )
      /** What the last step wrote, in the beam order of that step. */
      let written: Record<string, OrtTensor> = {}
      let step = 0
      const decoderRun: DecoderRun<TitleModelUnavailable> = {
        step: (tokens, keep) =>
          Effect.gen(function* () {
            if (keep !== null) {
              // Decoder keys follow their beam; encoder keys are the ones the first step wrote, the same for every beam.
              const moved = step === 1
              past = yield* Effect.try({
                try: () =>
                  Object.fromEntries(
                    pastNames.map(name => {
                      const fresh = written[name.replace('past_key_values', 'present')]
                      const reuse = past[name]
                      if (fresh === undefined || reuse === undefined) throw new Error(`the decoder wrote no ${name}`)
                      return [name, name.includes('.decoder.') || moved ? reorder(fresh, keep) : reuse]
                    }),
                  ),
                catch: failed,
              })
            }
            const outputs = yield* run(decoder, {
              encoder_attention_mask: mask,
              input_ids: int64(tokens, [beams, 1]),
              encoder_hidden_states: hiddenState,
              use_cache_branch: new ort.Tensor('bool', Uint8Array.of(step > 0 ? 1 : 0), [1]),
              ...past,
            })
            written = outputs
            step++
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
