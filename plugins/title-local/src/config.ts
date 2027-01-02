import { Schema } from 'effect'

/** The title models there are; each is a subfolder of the model folder with the same name. */
export const TitleModelSize = Schema.Literals(['large', 'small'])
export type TitleModelSize = typeof TitleModelSize.Type

export const defaultSize: TitleModelSize = 'large'

/** What Ollama keeps a model loaded for after its last request. */
export const defaultKeepMinutes = 5

/** `plugins.builtin.title-local.config`; every field is optional. */
export const TitleLocalConfig = Schema.Struct({
  folder: Schema.optionalKey(Schema.NonEmptyString).annotate({
    description:
      'The folder that holds the title models, one subfolder each: large and small. Each has encoder.onnx, decoder.onnx, weights.bin, spiece.model and config.json, as the notre-title export writes them. Nothing is downloaded.',
  }),
  size: Schema.optionalKey(TitleModelSize).annotate({
    description:
      'Which title model names threads. `large` (default) writes better titles and takes about 1.2 GB of memory; `small` takes about 0.5 GB, for a machine short on memory. That memory is freed a few minutes after the last title (Keep minutes).',
    default: defaultSize,
  }),
  keepMinutes: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1440 }))).annotate({
    description:
      'Minutes the title model stays in memory after a title (0–1440). Default 5. The next title after that loads it again, which takes about 2 seconds.',
    default: defaultKeepMinutes,
  }),
  threads: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 16 }))).annotate({
    description: 'Processor threads one title may use (1–16). Default 4.',
    default: 4,
  }),
})
export type TitleLocalConfig = typeof TitleLocalConfig.Type

export const defaultThreads = 4
