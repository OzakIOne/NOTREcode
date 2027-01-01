import { Schema } from 'effect'

/** The title models there are; each is a subfolder of the model folder with the same name. */
export const TitleModelSize = Schema.Literals(['large', 'small'])
export type TitleModelSize = typeof TitleModelSize.Type

export const defaultSize: TitleModelSize = 'large'

/** `plugins.builtin.title-local.config`; every field is optional. */
export const TitleLocalConfig = Schema.Struct({
  folder: Schema.optionalKey(Schema.NonEmptyString).annotate({
    description:
      'The folder that holds the title models, one subfolder each: large and small. Each has encoder_model.onnx, decoder_model_merged.onnx, weights.bin, spiece.model and config.json, as the notre-title export writes them. Nothing is downloaded.',
  }),
  size: Schema.optionalKey(TitleModelSize).annotate({
    description:
      'Which title model names threads. `large` (default) writes better titles and takes about 2.3 GB of memory while it writes one; `small` takes about 1.1 GB, for a machine short on memory. Most of it stays in use after the first title.',
    default: defaultSize,
  }),
  threads: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 16 }))).annotate({
    description: 'Processor threads one title may use (1–16). Default 4.',
    default: 4,
  }),
})
export type TitleLocalConfig = typeof TitleLocalConfig.Type

export const defaultThreads = 4
