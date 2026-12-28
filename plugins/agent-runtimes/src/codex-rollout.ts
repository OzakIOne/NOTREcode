import type { ExternalEvent } from '@notrecode/agent-runtime-contracts/events'
import { codexProtocolId } from '@notrecode/agent-runtime-contracts/ids'
import { Duration, Effect, FileSystem, Option, Path, Schedule, Schema, Stream } from 'effect'
import { Spend } from '@notrecode/agent-runtime-contracts/spend'

const TokenCount = Schema.Struct({
  type: Schema.Literal('event_msg'),
  payload: Schema.Struct({
    type: Schema.Literal('token_count'),
    info: Schema.Struct({
      total_token_usage: Schema.Struct({
        input_tokens: Schema.Number,
        cached_input_tokens: Schema.Number,
        /** Part of `input_tokens`, like the cached reads; older CLIs leave it out. */
        cache_write_input_tokens: Schema.optionalKey(Schema.Number),
        output_tokens: Schema.Number,
      }),
      /** The latest request alone; its input is the whole prompt, cached reads included. */
      last_token_usage: Schema.optionalKey(Schema.NullOr(Schema.Struct({ input_tokens: Schema.Number }))),
      model_context_window: Schema.optionalKey(Schema.NullOr(Schema.Number)),
    }),
  }),
})
const decodeTokenCount = Schema.decodeUnknownOption(Schema.fromJsonString(TokenCount))

const TurnEdge = Schema.Struct({
  type: Schema.Literal('event_msg'),
  payload: Schema.Struct({
    type: Schema.Literals(['task_started', 'task_complete', 'turn_aborted']),
    turn_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
})
const decodeTurnEdge = Schema.decodeUnknownOption(Schema.fromJsonString(TurnEdge))

/** What the agent said; `phase` tells its answer from what it says along the way. */
const AgentMessage = Schema.Struct({
  type: Schema.Literal('event_msg'),
  payload: Schema.Struct({
    type: Schema.Literal('item_completed'),
    item: Schema.Struct({
      type: Schema.Literal('AgentMessage'),
      phase: Schema.optionalKey(Schema.NullOr(Schema.String)),
      content: Schema.Array(Schema.Struct({ text: Schema.String })),
    }),
  }),
})
const decodeAgentMessage = Schema.decodeUnknownOption(Schema.fromJsonString(AgentMessage))

/** The end of a rollout, read before anything else of it: a long session's file has hundreds of megabytes. */
const tailBytes = 256 * 1024

const newestFirst = (names: ReadonlyArray<string>) => names.toSorted().toReversed()

/** `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<local time>-<session>.jsonl`, searched from the newest day. */
const rolloutOf = Effect.fn('codex rollout file')(function* (input: { readonly codexHome: string; readonly sessionId: string }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const list = (directory: string) =>
    fs.readDirectory(directory).pipe(
      Effect.map(newestFirst),
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
    )
  const suffix = `-${input.sessionId}.jsonl`
  const sessions = path.join(input.codexHome, 'sessions')
  for (const year of yield* list(sessions))
    for (const month of yield* list(path.join(sessions, year)))
      for (const day of yield* list(path.join(sessions, year, month))) {
        const directory = path.join(sessions, year, month, day)
        const found = (yield* list(directory)).find(name => name.startsWith('rollout-') && name.endsWith(suffix))
        if (found !== undefined) return Option.some(path.join(directory, found))
      }

  return Option.none<string>()
})

/** The text of a rollout from `offset` on. */
const textFrom = Effect.fnUntraced(function* (file: string, offset: number) {
  const fs = yield* FileSystem.FileSystem

  return yield* fs.stream(file, { offset }).pipe(Stream.decodeText(), Stream.mkString)
})

/** The newest running total in a piece of a rollout. */
const newestTotal = (text: string) => {
  const lines = text.split('\n')
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const decoded = Option.getOrUndefined(decodeTokenCount(lines[index] ?? ''))
    if (decoded !== undefined) return decoded.payload.info.total_token_usage
  }

  return null
}

/**
 * The session's running total as its rollout last recorded it. `codex exec --json` reports usage only on
 * `turn.completed`: a turn that fails (a usage limit, a dropped stream) or is killed spent tokens its stream never names
 * (recorded, codex-cli 0.179: 23.8M input tokens of a failed turn, absent from usage). Same session ledger as
 * `turn.completed`, so only what grew since the last reading is new.
 *
 * Codex writes a total after every model response, so the end of the file has it; a long answer can push it back several blocks.
 * Stop at the first block that completes a total.
 */
const sessionSpent = Effect.fn('codex rollout spend')(function* (input: { readonly codexHome: string; readonly sessionId: string }) {
  const fs = yield* FileSystem.FileSystem
  const file = yield* rolloutOf(input)
  if (Option.isNone(file)) return Option.none<ExternalEvent>()
  const total = yield* Effect.gen(function* () {
    let end = Number((yield* fs.stat(file.value)).size)
    // Only the line crossing a block boundary needs to follow us into the preceding block.
    const fragments: Array<string> = []
    while (end > 0) {
      const offset = Math.max(0, end - tailBytes)
      const block = yield* fs.stream(file.value, { offset, bytesToRead: end - offset }).pipe(Stream.decodeText(), Stream.mkString)
      end = offset
      const first = offset === 0 ? 0 : block.indexOf('\n') + 1
      if (first === 0 && offset > 0) {
        fragments.push(block)
        continue
      }
      const found = newestTotal(block.slice(first) + fragments.reverse().join(''))
      if (found !== null) return found
      fragments.length = 0
      if (first > 0) fragments.push(block.slice(0, first - 1))
    }

    return null
  }).pipe(Effect.orElseSucceed(() => null))
  if (total === null) return Option.none<ExternalEvent>()

  return Option.some<ExternalEvent>({
    _tag: 'Usage',
    provider: codexProtocolId,
    model: null,
    inputTokens: Math.trunc(total.input_tokens),
    outputTokens: Math.trunc(total.output_tokens),
    cachedTokens: Math.trunc(total.cached_input_tokens),
    ...Spend.cacheWrites(total.cache_write_input_tokens),
    costMicros: 0,
    ledger: 'session',
  })
})

/**
 * The turn the session ended on and its running total then, from the end of its rollout: where `thread/fork` can cut a
 * copy, and what that copy's own total starts at. None when the last turn did not complete, or when its end is longer
 * than what is read.
 */
const lastTurn = Effect.fn('codex rollout last turn')(function* (input: { readonly codexHome: string; readonly sessionId: string }) {
  const fs = yield* FileSystem.FileSystem
  const file = yield* rolloutOf(input)
  if (Option.isNone(file)) return null
  const size = Number((yield* fs.stat(file.value)).size)
  const text = yield* textFrom(file.value, Math.max(0, size - tailBytes))
  let turnId: string | null = null
  for (const line of text.split('\n').toReversed()) {
    if (turnId === null) {
      const edge = Option.getOrUndefined(decodeTurnEdge(line))?.payload
      if (edge === undefined) continue
      if (edge.type !== 'task_complete' || edge.turn_id == null) return null
      turnId = edge.turn_id
      continue
    }
    const total = Option.getOrUndefined(decodeTokenCount(line))?.payload.info.total_token_usage
    if (total === undefined) continue
    return {
      turnId,
      spent: {
        inputTokens: Math.trunc(total.input_tokens),
        outputTokens: Math.trunc(total.output_tokens),
        cachedTokens: Math.trunc(total.cached_input_tokens),
        ...Spend.cacheWrites(total.cache_write_input_tokens),
        costMicros: 0,
      },
    }
  }

  return null
})

/** How long an answer waits for its own size: Codex writes it 1 to 23 ms after the answer (12 sessions, 2026-12-26). */
const answerWait = Duration.millis(500)

/**
 * Reads the size of a session's latest request as its rollout grows: `codex exec --json` never reports one. Each call
 * reads only what was written since the last, never more than the end of the file. `answer` is the text about to be
 * posted: when it is the turn's final answer the call waits for the size Codex writes just after it, `answerWait` at most.
 * An attempt whose size never came does not wait again.
 */
const sizes = (codexHome: string) => {
  let open: { readonly sessionId: string; readonly file: string; offset: number } | null = null
  let size: { readonly tokens: number; readonly window?: number } | null = null
  let said: { readonly text: string; readonly final: boolean; readonly sized: boolean } | null = null
  let waits = true

  const note = (line: string) => {
    const info = Option.getOrUndefined(decodeTokenCount(line))?.payload.info
    if (info?.last_token_usage != null) {
      size = {
        tokens: Math.trunc(info.last_token_usage.input_tokens),
        ...(info.model_context_window == null ? {} : { window: Math.trunc(info.model_context_window) }),
      }
      if (said !== null) said = { ...said, sized: true }
      return
    }
    const item = Option.getOrUndefined(decodeAgentMessage(line))?.payload.item
    if (item !== undefined) said = { text: item.content.map(part => part.text).join(''), final: item.phase === 'final_answer', sized: false }
  }

  const readOn = Effect.fnUntraced(function* (sessionId: string) {
    const fs = yield* FileSystem.FileSystem
    if (open?.sessionId !== sessionId) {
      const file = yield* rolloutOf({ codexHome, sessionId })
      if (Option.isNone(file)) return false
      open = { sessionId, file: file.value, offset: 0 }
      size = null
      said = null
    }
    const from = Math.max(open.offset, Number((yield* fs.stat(open.file)).size) - tailBytes)
    const bytes = yield* Stream.mkUint8Array(fs.stream(open.file, { offset: from }))
    // Up to the last whole line: Codex may be halfway through the next one.
    const end = bytes.lastIndexOf(10) + 1
    open.offset = from + end
    for (const line of new TextDecoder().decode(bytes.subarray(0, end)).split('\n')) note(line)

    return true
  })

  const settled = (answer: string) => said?.text === answer && (!said.final || said.sized)

  return Effect.fn('codex rollout size')(function* (input: { readonly sessionId: string; readonly answer: string | null }) {
    const { sessionId, answer } = input
    const found = yield* readOn(sessionId)
    if (found && answer !== null && waits && !settled(answer))
      waits = yield* readOn(sessionId).pipe(
        Effect.repeat({ schedule: Schedule.spaced('20 millis'), until: () => settled(answer) }),
        Effect.timeoutOption(answerWait),
        Effect.map(Option.isSome),
      )

    return size
  })
}

export const CodexRollout = { sessionSpent, lastTurn, sizes }
