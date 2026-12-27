import { Schema } from 'effect'

const limit = (maximum: number, description: string) =>
  Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum }))).annotate({ description })

/** `plugins.builtin.fabric.config`. Which hosts may be reached, and how long one request may take, is `web-tools.fetch`. */
export const FabricConfig = Schema.Struct({
  maxFiles: limit(20_000, 'Files one copy may have. Default 2000.'),
  maxFileMegabytes: limit(20, 'Megabytes one file, or the shared data, may have. Default 5.'),
  maxMegabytes: limit(1_000, 'Megabytes one copy may have in all. Default 50.'),
  maxSeconds: limit(3_600, 'Seconds one copy may take. Default 300.'),
})
export type FabricConfig = typeof FabricConfig.Type
