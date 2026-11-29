import type { Message, MessagePart } from '@maocode/threads/contracts'
import { type CallerShape, type CliFailure, failure, isoTime } from '@maocode/cli-plugin'
import { Effect, Result, Schema } from 'effect'

/**
 * Extension kinds the loop writes as metadata only (`agent.step` carries `{ runId, step, promptThrough }`): the web and
 * the TUI timelines read them and draw nothing, so a transcript line leaves them out too.
 */
const stampKinds = new Set(['agent.step'])

/** One part as a terminal line fragment: text verbatim, everything else as a bracketed marker (a stamp prints nothing). */
const partText = (part: MessagePart): string => {
  switch (part._tag) {
    case 'Text':
      return part.text
    case 'ToolCall':
      return `[tool ${part.tool}]`
    case 'ToolResult':
      return `[${part.isError ? 'tool error' : 'tool result'} ${part.callId}]`
    case 'AttachmentRef':
      return `[attachment ${part.name ?? part.uri}]`
    case 'Extension':
      return stampKinds.has(part.kind) ? '' : `[${part.kind}]`
  }
}

/** Display names by participant id, resolved once per page by `participants.resolve`. */
export type AuthorNames = ReadonlyMap<string, string>

/** The most ids one `participants.resolve` call takes (its own input cap); a page is split into calls of at most this. */
const resolveBatch = 200

/**
 * The label a participant id prints without a profile: `agent:default` names `default`, every other id names itself.
 * The web and TUI timelines strip the same prefix, so a name equal to this label never changes a line.
 */
const labelOf = (id: string): string => id.replace(/^agent:/, '')

/**
 * `agent:default`, `human:alice`: an id that already starts with its kind is not prefixed twice (dogfooding F20:
 * `agent:agent:default`). With a resolved name that differs from today's label the name comes first and the kind:id
 * stays in reach: `Ada (human:local)`.
 */
const authorOf = (message: Message, names?: AuthorNames): string => {
  const tagged = message.author.id.startsWith(`${message.author.kind}:`) ? message.author.id : `${message.author.kind}:${message.author.id}`
  const name = names?.get(message.author.id)
  return name === undefined || name === labelOf(message.author.id) ? tagged : `${name} (${tagged})`
}

/** `seq  kind:id  text`: the line `threads show`, `threads messages` and `threads tail` print per message. */
const line = (message: Message, names?: AuthorNames): string =>
  `${message.seq}\t${authorOf(message, names)}\t${message.parts
    .map(partText)
    .filter(fragment => fragment !== '')
    .join(' ')}`

/** Like `line`, with the time first: a tail is read as it happens. */
const timedLine = (message: Message, names?: AuthorNames): string => `${isoTime(message.at)}\t${line(message, names)}`

/** What `participants.resolve` answers that a label needs; the operation's own Schema already validated the shapes. */
const ResolvedNames = Schema.Struct({
  profiles: Schema.Array(Schema.Struct({ participant: Schema.String, name: Schema.String })),
})

/** A resolve answer this CLI cannot read is reported, never dropped: the page then prints the labels it always printed. */
const decodeNames = (output: Schema.Json) =>
  Schema.decodeUnknownEffect(ResolvedNames)(output).pipe(
    Effect.mapError(() =>
      failure(
        'participants.resolve answered a shape the thread commands do not know',
        'Update the CLI or the participants plugin so their contracts match, then retry.',
      ),
    ),
  )

/**
 * The two answers that mean "the participants plugin is not installed here": an in-process kernel has no operation by
 * that id (`ResolutionError` kind `UnknownOperation`), and a server refuses an id it does not serve as unexposed (it
 * reports an unknown operation exactly like an unexposed one, so a caller cannot probe the registry). The plain sentence
 * names neither, so the cause it keeps on `detail` is what a caller can read. Any other failure is reported.
 */
const pluginOff = (failure: CliFailure): boolean => {
  const detail = failure.detail ?? ''
  if (!detail.includes('participants.resolve')) return false
  return failure.code === 'not_found' ? detail.includes('UnknownOperation') : detail.includes('is not exposed by this server')
}

const uniqueIdsOf = (messages: ReadonlyArray<Message>): ReadonlyArray<string> => [...new Set(messages.map(message => message.author.id))]

const chunksOf = (ids: ReadonlyArray<string>): ReadonlyArray<ReadonlyArray<string>> => {
  const chunks: Array<ReadonlyArray<string>> = []
  for (let start = 0; start < ids.length; start += resolveBatch) chunks.push(ids.slice(start, start + resolveBatch))
  return chunks
}

/**
 * The display names of a page's authors, in calls of at most 200 ids. A kernel without the participants plugin answers
 * the empty map, so commands print exactly what they printed before the plugin existed; any other failure is reported.
 */
const authorNames = (caller: CallerShape, messages: ReadonlyArray<Message>): Effect.Effect<AuthorNames, CliFailure> =>
  Effect.gen(function* () {
    const found = new Map<string, string>()
    const ids = uniqueIdsOf(messages)
    if (ids.length === 0) return found
    for (const batch of chunksOf(ids)) {
      const answer = yield* caller.invokeEncoded('participants.resolve', { ids: [...batch] }).pipe(Effect.result)
      if (Result.isFailure(answer)) {
        if (pluginOff(answer.failure)) return new Map()
        return yield* Effect.fail(answer.failure)
      }
      const resolved = yield* decodeNames(answer.success)
      for (const profile of resolved.profiles) found.set(profile.participant, profile.name)
    }
    return found
  })

/** Message rendering shared by the thread commands. */
export const messageText = { authorNames, authorOf, line, partText, timedLine }
