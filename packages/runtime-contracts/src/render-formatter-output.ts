import { Schema } from 'effect'

/**
 * What a `Formatter` render operation answers. Its own module so an operation contract that declares a formatter (and the
 * web page that loads it) does not pull the render engine in `render.ts`.
 */
export const RenderFormatterOutput = Schema.Struct({ lines: Schema.Array(Schema.Struct({ status: Schema.Boolean, text: Schema.String })) })
