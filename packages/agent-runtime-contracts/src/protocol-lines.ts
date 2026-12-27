import { Option, Schema } from 'effect'

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))

/** One stdout line as JSON, or None for blank output, a warning printed to stdout, or a cut line. */
export const jsonOf = (line: string): Option.Option<unknown> => {
  const trimmed = line.trim()
  if (trimmed === '') return Option.none()
  return decodeJson(trimmed)
}

/** A CLI's own failure text as the run reason carries it: enough to act on, never the whole output. */
export const short = (text: string, limit: number) => (text.length > limit ? `${text.slice(0, limit)}…` : text)
