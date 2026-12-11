import { Kernel } from '@maocode/kernel'
import { type Message, messagesList, Quotes } from '@maocode/threads/contracts'
import { Effect, Schema } from 'effect'
import { ExternalSpent, sessionMarkerKind, sessionSpentKind } from '@maocode/agent-runtime-contracts'

const Page = 500
const participantIdOf = (agent: string) => `agent:${agent}`

/**
 * `account` is the ai-accounts account the session was created under (a session lives in that account's CLI profile);
 * `model` is the model the session was opened with, which a CLI that refuses `--model` on a resume keeps running.
 */
const SessionData = Schema.Struct({
  agent: Schema.String,
  sessionId: Schema.String,
  account: Schema.optionalKey(Schema.NullOr(Schema.String)),
  model: Schema.optionalKey(Schema.NullOr(Schema.String)),
})
const decodeSession = Schema.decodeUnknownOption(SessionData)

const SpentData = Schema.Struct({ agent: Schema.String, sessionId: Schema.String, spent: ExternalSpent })
const decodeSpent = Schema.decodeUnknownOption(SpentData)

/** The last seq a message's turn read: the agent loop's step stamp (`agent.step`). */
const StepRead = Schema.Struct({ promptThrough: Schema.Number })
const decodeStepRead = Schema.decodeUnknownOption(StepRead)

/**
 * The extension a steer written into a live warm session carries (`plugin.ts`): the running turn read that message on
 * its stdin, past the prompt it started with, so it is answered input and never sent again.
 */
export const steeredPartKind = 'agent.steered'

const isSteered = (message: Message) => message.parts.some(part => part._tag === 'Extension' && part.kind === steeredPartKind)

/**
 * How far a message of the agent answered the thread: the prompt its turn read (its step stamp), else its own seq. A
 * person's message posted while a turn ran is past that prompt and stays pending, even under the turn's later answers
 * (owner 2026-12-11: one joined a finishing turn, another arrived while a wake run posted, and both were skipped).
 */
const answeredThrough = (message: Message): number => {
  for (const part of message.parts) {
    if (part._tag !== 'Extension' || part.kind !== 'agent.step') continue
    const stamp = decodeStepRead(part.data)
    if (stamp._tag === 'Some') return Math.min(message.seq, stamp.value.promptThrough)
  }
  return message.seq
}

const sizeLabel = (size: number) => (size < 1024 ? `${size} B` : size < 1024 * 1024 ? `${Math.round(size / 1024)} KB` : `${(size / 1024 / 1024).toFixed(1)} MB`)

type Attachment = Extract<Message['parts'][number], { readonly _tag: 'AttachmentRef' }>

const isImage = (part: Attachment) => part.mediaType.startsWith('image/')

/** A picture the artifact store holds: the only kind a turn can read back and hand to a CLI. */
const isStoredImage = (part: Attachment) => isImage(part) && part.uri.startsWith('artifact:')

/**
 * What the CLI is told about one attachment. A picture this turn hands the CLI is only named; one it cannot take is
 * named with `vision_look` (the `vision.look` operation as a tool), which describes it for a text-only reader; any other
 * file says it was not passed.
 */
const attachmentLine = (part: Attachment, images: boolean) => {
  const reference = part.imageRef === undefined ? '' : `${part.imageRef}: `
  const label = `${reference}${part.name ?? part.uri} (${part.mediaType}${part.size === undefined ? '' : `, ${sizeLabel(part.size)}`})`
  if (isStoredImage(part) && images) return `[image ${label}: attached to this message]`
  const instead = isImage(part)
    ? `if your tools include maocode's vision_look, call it with image "${part.uri}" and your question to have a model with vision describe it; otherwise ask the person to describe it`
    : 'ask the person to describe it or to switch the thread to a maocode model that reads files'
  return `[attachment ${label}, ${part.uri}: this runtime reads text only, so the file is not passed to this runtime; ${instead}]`
}

/**
 * A message as the CLI reads it. Its text, and one line per attachment, so a file is named with what to do instead of
 * vanishing, and a message of screenshots alone is still input the CLI answers. `images` is whether this turn hands the
 * CLI the pictures themselves.
 */
const promptLine = (message: Message, images = false) => {
  const lines = message.parts.flatMap(part => {
    if (part._tag === 'AttachmentRef') return [attachmentLine(part, images)]
    if (part._tag !== 'Text') return []
    if (message.author.kind === 'agent') return [`[${message.author.id}] ${part.text}`]
    return [part.text]
  })
  // A person answering a question by quoting it says most of the answer in the comments (owner 2026-12-11: "resume"
  // carried two answered questions the CLI never read).
  const quotes = Quotes.of(message.parts)
  return quotes.length === 0 ? lines : [...lines, Quotes.prompt(quotes)]
}

/**
 * A message the agent wrote only to record its CLI session. It says which session a later turn resumes; it is not an
 * answer to the thread, so it neither consumes the prompt before it nor marks where this runtime's own writing began.
 */
const isSessionMarkerOnly = (message: Message): boolean =>
  message.parts.length > 0 && message.parts.every(part => part._tag === 'Extension' && (part.kind === sessionMarkerKind || part.kind === sessionSpentKind))

/**
 * The thread as the external runtime reads it: the CLI's own session marker, the seq its last turn answered, the
 * pending prompt and the highest seq this turn may read. Separated from the run body so both the start path (which
 * decides whether there is anything to run) and the journaled body apply the same rules.
 */
export class ExternalThreadHistory {
  static readonly messages = (threadId: string) =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      const all: Array<Message> = []
      let cursor: number | undefined
      while (true) {
        const page = yield* kernel.invoke(messagesList, cursor === undefined ? { thread: threadId, limit: Page } : { thread: threadId, limit: Page, cursor })
        all.push(...page.messages)
        if (page.next === null) return all
        cursor = page.next
      }
    })

  /**
   * Highest seq the agent answered: everything after it is input this turn has not answered. A turn that failed on its
   * CLI's report alone posts the session marker and no answer, so a marker-only message leaves the frontier where it was
   * and the prompt it never answered stays pending; an answer counts only as far as its turn's prompt read.
   */
  static readonly lastOwnSeq = (messages: ReadonlyArray<Message>, agent: string): number =>
    messages.reduce((highest, message) => {
      if (message.author.kind !== 'agent' || message.author.id !== participantIdOf(agent)) return highest
      if (isSessionMarkerOnly(message)) return highest
      return Math.max(highest, answeredThrough(message))
    }, 0)

  /**
   * The CLI session stored by an earlier turn of the same agent: the account it ran as, and the model it was opened with
   * (null when that turn selected none); or null.
   */
  static readonly session = (
    messages: ReadonlyArray<Message>,
    agent: string,
  ): { readonly sessionId: string; readonly account: string | null; readonly model: string | null } | null => {
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index]
      if (message === undefined || message.author.kind !== 'agent' || message.author.id !== participantIdOf(agent)) continue
      for (const part of message.parts) {
        if (part._tag !== 'Extension' || part.kind !== sessionMarkerKind) continue
        const decoded = decodeSession(part.data)
        if (decoded._tag === 'Some' && decoded.value.agent === agent)
          return { sessionId: decoded.value.sessionId, account: decoded.value.account ?? null, model: decoded.value.model ?? null }
      }
    }
    return null
  }

  /** What a CLI session had spent when the agent's latest turn on it ended (`sessionSpentKind`), or null. */
  static readonly spent = (messages: ReadonlyArray<Message>, agent: string, sessionId: string): ExternalSpent | null => {
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index]
      if (message === undefined || message.author.kind !== 'agent' || message.author.id !== participantIdOf(agent)) continue
      for (const part of message.parts) {
        if (part._tag !== 'Extension' || part.kind !== sessionSpentKind) continue
        const decoded = decodeSpent(part.data)
        if (decoded._tag === 'Some' && decoded.value.agent === agent && decoded.value.sessionId === sessionId) return decoded.value.spent
      }
    }
    return null
  }

  /** Highest seq of pending text, or null when nothing waits. */
  static readonly pendingThrough = (messages: ReadonlyArray<Message>, input: { readonly after: number; readonly agent: string }): number | null => {
    let highest: number | null = null
    for (const message of messages) {
      if (message.seq <= input.after || message.author.id === participantIdOf(input.agent) || isSteered(message) || promptLine(message).length === 0) continue
      highest = highest === null ? message.seq : Math.max(highest, message.seq)
    }
    return highest
  }

  /**
   * The range of the latest input, answered or not: from the agent's last writing before it, through the last message
   * with prompt text. What a fresh session sends again when nothing is pending (a turn that failed after it answered
   * part of it, or whose delivery is uncertain), or null on a thread with no input at all.
   */
  static readonly lastInput = (messages: ReadonlyArray<Message>, agent: string): { readonly after: number; readonly through: number } | null => {
    const through = ExternalThreadHistory.pendingThrough(messages, { after: 0, agent })
    if (through === null) return null
    const before = messages.filter(message => message.seq < through)
    return { after: ExternalThreadHistory.lastOwnSeq(before, agent), through }
  }

  /** The user input this turn sends: messages after `after` and up to `through`, never the agent's own writing. */
  static readonly pending = (messages: ReadonlyArray<Message>, input: { readonly after: number; readonly through: number; readonly agent: string }) =>
    messages.filter(
      message => message.seq > input.after && message.seq <= input.through && message.author.id !== participantIdOf(input.agent) && !isSteered(message),
    )

  /** The prompt text; `images` is whether the CLI receives the pending pictures themselves (`imagesOf`). */
  static readonly promptOf = (
    messages: ReadonlyArray<Message>,
    input: { readonly after: number; readonly through: number; readonly agent: string; readonly images?: boolean },
  ) =>
    ExternalThreadHistory.pending(messages, input)
      .flatMap(message => promptLine(message, input.images))
      .join('\n\n')

  /**
   * The pending messages one by one, each with its id: a warm session takes each as its own stream-json line named by
   * that id, so its result says which messages it answered and a resumed session skips one it already had.
   */
  static readonly linesOf = (messages: ReadonlyArray<Message>, input: { readonly after: number; readonly through: number; readonly agent: string }) =>
    ExternalThreadHistory.pending(messages, input).flatMap(message => {
      const text = promptLine(message, true).join('\n\n')
      return text === '' ? [] : [{ uuid: message.id, text }]
    })

  /** The pictures the pending messages carry, in order: what a CLI that takes images receives beside the prompt. */
  static readonly imagesOf = (messages: ReadonlyArray<Message>, input: { readonly after: number; readonly through: number; readonly agent: string }) =>
    ExternalThreadHistory.pending(messages, input).flatMap(message =>
      message.parts.filter((part): part is Attachment => part._tag === 'AttachmentRef' && isStoredImage(part)),
    )
}
