import { Schema } from 'effect'

/** `plugins.builtin.title-local.config`; every field is optional. */
export const TitleLocalConfig = Schema.Struct({
  folder: Schema.optionalKey(Schema.NonEmptyString).annotate({
    description:
      'The folder of the title model: encoder_model.onnx, decoder_model_merged.onnx, spiece.model and config.json, as the notre-title export writes them. Nothing is downloaded.',
  }),
  threads: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 16 }))).annotate({
    description: 'Processor threads one title may use (1–16). Default 4.',
    default: 4,
  }),
})
export type TitleLocalConfig = typeof TitleLocalConfig.Type

export const defaultThreads = 4
