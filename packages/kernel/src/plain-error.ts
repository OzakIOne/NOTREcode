import { Option, Schema } from 'effect'
import { OperationFailed, WireError } from './errors.ts'

/**
 * The stable code a surface reports for a failure. It is deliberately coarser than the kernel's error tags: a reader
 * and a script care whether the thing is missing, refused, waiting, mistyped or unapplied, not which tag carried it.
 */
export const plainErrorCodes = ['not_found', 'refused', 'needs_approval', 'invalid_input', 'config_invalid', 'not_applied', 'failed'] as const
export type PlainErrorCode = (typeof plainErrorCodes)[number]

/**
 * The one decoded shape every surface renders (CLI, TUI, web, MCP). `message` and `next` are what a person reads: one
 * sentence, then exactly one next step. `detail` is the cause as it arrived — a tag, its fields, a stack — kept for
 * `--verbose`, the `--json` envelope and logs, so decoding never loses what a maintainer needs.
 */
export interface ErrorView {
  readonly code: PlainErrorCode
  readonly message: string
  readonly next: string
  readonly detail: string
}

export interface PlainErrorOptions {
  /** The command a person types for one operation (`threads.get` → `mao threads show`), so a next step never spells the id. */
  readonly commandFor?: (operationId: string) => string
}

const kebab = (segment: string) => segment.replace(/([a-z0-9])([A-Z])/gu, '$1-$2').toLowerCase()

/** The command the CLI generates for an operation id, used when the caller knows no hand-written command. */
const generatedCommand = (operationId: string): string => `mao ${operationId.split('.').map(kebab).join(' ')}`

const commandOf = (operationId: string, options: PlainErrorOptions): string => (options.commandFor ?? generatedCommand)(operationId)

/** The fields a failure names itself with: what a surface reads, whatever schema the error came from. */
const Fields = Schema.Struct({
  _tag: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
  hint: Schema.optionalKey(Schema.String),
  operationId: Schema.optionalKey(Schema.String),
  command: Schema.optionalKey(Schema.String),
  stderr: Schema.optionalKey(Schema.String),
})
type Fields = typeof Fields.Type

/**
 * A tagged error's own fields. `message` is not enumerable on an `Error`, so it is read beside the decoded fields rather
 * than through them: a `Schema.TaggedError` sets its fields as own properties and keeps `message` on the prototype.
 */
const fieldsOf = (value: unknown): Fields => {
  const decoded = Option.getOrElse(Schema.decodeUnknownOption(Fields)(value), (): Fields => ({}))
  if (!(value instanceof Error) || value.message.length === 0 || decoded.message !== undefined) return decoded
  return { ...decoded, message: value.message }
}

/** The cause as it arrived, for `--verbose`, the JSON envelope and logs: never shown to a plain reader. */
const errorDetail = (error: unknown): string => {
  if (error instanceof Error) {
    const own = Object.fromEntries(Object.entries(error).filter(([name]) => name !== 'stack' && name !== 'cause'))
    if (Object.keys(own).length === 0) return `${error.name}: ${error.message}`
    return JSON.stringify({ _tag: fieldsOf(error)._tag ?? error.name, message: error.message, ...own })
  }
  if (Schema.is(Schema.String)(error)) return error
  return JSON.stringify(error) ?? String(error)
}

const firstLine = (text: string) => text.split('\n')[0]?.trim() ?? ''

/**
 * An operation's own message, as a sentence: its `message` often carries the tag it came from and the hint it wrote,
 * spliced with ` — `. A reader gets the sentence alone; `detail` keeps the rest.
 */
const plainSentence = (message: string): string => {
  const line = firstLine(message.split(' — ')[0] ?? message)
  const withoutTag = line.replace(/^[A-Z][A-Za-z0-9]*Error:\s*/u, '').replace(/^[A-Z][A-Za-z0-9]*:\s*/u, '')
  const body = (withoutTag.length > 0 ? withoutTag : line).replace(/\s+/gu, ' ').trim()
  if (body.length === 0) return ''
  return /[.!?]$/u.test(body) ? body : `${body}.`
}

/** An internal name a reader must never see: an operation id, an error tag, a source path, a Schema path. */
const internalName =
  /\b[a-z][a-zA-Z0-9]*(?:\.[a-zA-Z0-9]+)+\b|\b[A-Z][A-Za-z0-9]*(?:Error|NotFound|Conflict|Drift|Rejected|Denied|Required|Failed|Invalid)\b|node_modules|\bat\s+\[|\bat\s+(?:file|\/)/u

/**
 * A reason an operation wrote, split at the ` — ` it splices onto the end: the sentence a reader reads, and the recovery
 * the operation itself wrote. That recovery is a candidate next step, never something to rewrite as prose.
 */
const splitReason = (reason: string) => {
  const [sentence = '', ...rest] = reason.split(' — ')
  return { sentence, hint: rest.join(' — ').trim() }
}

/** An operation id in prose, replaced by what the reader understands; a command in backticks keeps its own words. */
const maskOperationIds = (text: string): string =>
  text
    .split(/(`[^`]+`)/u)
    .map((part, index) => (index % 2 === 1 ? part : part.replace(/\b[a-z][a-zA-Z0-9]*(?:\.[a-zA-Z0-9]+)+\b/gu, 'that step')))
    .join('')

/** The reason as prose, with any operation id it names replaced by what the reader understands. */
const plainReason = (reason: string): string => plainSentence(maskOperationIds(reason))

/**
 * A hint earns its place when it names a command or a setting in backticks, or reads as an instruction the reader can
 * follow. The kernel's own placeholders ("Fix the input or the environment the operation needs, then retry.") say
 * nothing a reader can do, so they lose to the fallback that names a real command.
 */
/** The kernel's own placeholder: it names nothing a reader can do, so it loses to this module's fallback. */
const kernelPlaceholder = /^(?:Fix the input or the environment the operation needs|Fix each resolution error above|Retry it; if it fails again)/u
/**
 * A hint earns its place unless it is the kernel's own placeholder: an operation or a transport wrote it for this
 * failure, so its words are kept as written. This layer decides whether a next step exists, not how a plugin phrases the
 * one it wrote.
 */
/** `Fix the input, then retry.` names no command and no setting: the operation wrote nothing a reader can follow. */
const namesNoCommand = (hint: string) => /^Fix\b/u.test(hint) && !hint.includes('`')

const isActionable = (hint: string | undefined): hint is string =>
  hint !== undefined && hint.trim().length > 0 && !kernelPlaceholder.test(hint.trim()) && !namesNoCommand(hint.trim())

/**
 * A command a reader pastes is addressed by what it takes: an operation id or a setting key inside backticks is the
 * address, not a name leaked into prose. A hint this module renders itself must pass this; only text outside a command
 * may not name an internal thing.
 */
const outsideCommand = (hint: string): string => hint.replace(/`[^`]+`/gu, '')

const isPlainActionable = (hint: string | undefined): hint is string => isActionable(hint) && !internalName.test(outsideCommand(hint))

/**
 * The tags whose own name says what a person looked for or tried. The words after the suffix name the thing, so a reader
 * gets a sentence they can repeat back instead of a tag and its fields.
 */
interface TagSentence {
  readonly suffix: string
  readonly code: PlainErrorCode
  readonly say: (entity: string) => string
}

const tagSentences: ReadonlyArray<TagSentence> = [
  { suffix: 'NotFound', code: 'not_found', say: entity => `There is no such ${entity}.` },
  { suffix: 'Missing', code: 'not_found', say: entity => `There is no such ${entity}.` },
  { suffix: 'Exists', code: 'failed', say: entity => `That ${entity} already exists.` },
  { suffix: 'Closed', code: 'failed', say: entity => `That ${entity} is already closed.` },
  { suffix: 'Unavailable', code: 'failed', say: entity => `That ${entity} is not available.` },
]

/** The entity a tag names, in words: `AgentModelMissing` reads as "agent model", not "agentModel". */
const entityWords = (name: string): string | undefined => {
  if (name.length === 0) return undefined
  return `${name.charAt(0).toLowerCase()}${name.slice(1)}`.replace(/([a-z0-9])([A-Z])/gu, '$1 $2').toLowerCase()
}

/** The sentence a tag names, when its own words say what happened. */
const sentenceOf = (tag: string): { readonly code: PlainErrorCode; readonly message: string } | undefined => {
  const rule = tagSentences.find(candidate => tag.endsWith(candidate.suffix))
  if (rule === undefined) return undefined
  const entity = entityWords(tag.slice(0, -rule.suffix.length))
  return entity === undefined ? undefined : { code: rule.code, message: rule.say(entity) }
}

const missingProgram = (cause: unknown): string | undefined => {
  const fields = fieldsOf(cause)
  const text = [fields.stderr, fields.message, fields.hint, Schema.is(Schema.String)(cause) ? cause : undefined]
    .filter(part => typeof part === 'string')
    .join('\n')
  if (!/ENOENT|command not found|no such file or directory/iu.test(text)) return undefined
  const command = typeof fields.command === 'string' ? fields.command.split(/\s+/u)[0] : /spawn (\S+)/u.exec(text)?.[1]
  return command
}

/** A message that says nothing a reader can use. A tagged error carrying one has no sentence of its own. */
const placeholder = /^\s*(?:failed|error|failure|null|undefined|unknown|boom|n\/?a)\s*\.?\s*$/iu

const codeOfFailedTag = (tag: string | undefined): PlainErrorCode => {
  if (tag === undefined) return 'failed'
  const named = sentenceOf(tag)
  if (named !== undefined) return named.code
  if (tag === 'InvalidConfig' || tag === 'PluginConfigInvalid') return 'config_invalid'
  if (tag === 'GenerationRejected') return 'not_applied'
  return 'failed'
}

/** The sentence and one next step for a failure that names itself, when the cause carries no message of its own. */
const fromTag = (tag: string, options: PlainErrorOptions, operationId: string | undefined, hint: string | undefined): ErrorView | undefined => {
  const named = sentenceOf(tag)
  if (named === undefined) return undefined
  const next =
    operationId === undefined
      ? 'Run `mao --help` to see the commands, and `mao doctor` to check the installation.'
      : `Run \`${commandOf(operationId, options)} --help\` to see how to name it.`
  return { code: named.code, message: named.message, next: isActionable(hint) ? hint : next, detail: '' }
}

const failedView = (error: OperationFailed, options: PlainErrorOptions): ErrorView => {
  const cause = error.error
  const fields = fieldsOf(cause)
  const tags = fields._tag
  const tag = typeof tags === 'string' ? tags : undefined
  const plainMessage = typeof fields.message === 'string' && !placeholder.test(fields.message) ? plainSentence(fields.message) : ''
  const operationHint = typeof fields.hint === 'string' ? fields.hint : error.hint
  const program = missingProgram(cause)
  if (program !== undefined)
    return {
      code: 'failed',
      message: `The \`${program}\` program this step needs is not installed or not on PATH.`,
      next: `Install \`${program}\` (\`${program} --version\` checks it), then run the command again.`,
      detail: errorDetail(error),
    }
  if (plainMessage.length > 0)
    return {
      code: codeOfFailedTag(tag),
      message: plainMessage,
      next: isActionable(operationHint) ? operationHint : 'Retry it; if it fails again, `mao doctor` checks the installation.',
      detail: errorDetail(error),
    }
  if (tag !== undefined) {
    const named = fromTag(tag, options, error.operationId, operationHint)
    if (named !== undefined) return { ...named, detail: errorDetail(error) }
  }
  return {
    code: codeOfFailedTag(tag),
    message: 'Something failed while running that step.',
    next: isActionable(operationHint) ? operationHint : 'Retry it; if it fails again, `mao doctor` checks the installation.',
    detail: errorDetail(error),
  }
}

const denyView = (error: WireError, options: PlainErrorOptions): ErrorView | undefined => {
  switch (error._tag) {
    case 'OperationDenied': {
      const reason = splitReason(error.reason)
      return {
        code: 'refused',
        message: `That action was refused: ${plainReason(reason.sentence)}`,
        next: isPlainActionable(error.hint)
          ? error.hint
          : isPlainActionable(reason.hint)
            ? reason.hint
            : 'Ask a person to allow it, or change the approval mode with `mao approvals set-mode auto-edit`.',
        detail: errorDetail(error),
      }
    }
    case 'ApprovalRequired': {
      const reason = splitReason(error.reason)
      return {
        code: 'needs_approval',
        message: `That step needs a person's approval: ${plainReason(reason.sentence)}`,
        next: isPlainActionable(error.hint)
          ? error.hint
          : isPlainActionable(reason.hint)
            ? reason.hint
            : 'Approve the parked run with `mao runs approve <id>` (`mao runs list` shows it), or change the approval mode with `mao approvals set-mode auto-edit`.',
        detail: errorDetail(error),
      }
    }
    case 'ResolutionError':
      return error.kind === 'UnknownOperation'
        ? {
            code: 'not_found',
            message: 'That command is not available in this installation.',
            // The kernel's resolution hints spell operation ids and contribution names for a maintainer, so a reader gets
            // the surface's own next step instead (the CLI names the plugin and the two commands that bring it back).
            next: isPlainActionable(error.hint) ? error.hint : 'Run `mao plugins list` to see which plugins are on, then `mao plugins enable <name>`.',
            detail: errorDetail(error),
          }
        : {
            code: 'failed',
            message: 'The plugin that provides that step could not be set up.',
            next: isPlainActionable(error.hint)
              ? error.hint
              : 'Run `mao plugins list` to see which plugins are on, or `mao plugins history` to see what a plugin file did.',
            detail: errorDetail(error),
          }
    case 'InvalidInput':
      return {
        code: 'invalid_input',
        message: 'That value does not match what this command accepts.',
        next: isPlainActionable(error.hint) ? error.hint : `Run \`${commandOf(error.operationId, options)} --help\` for the flags and values it takes.`,
        detail: errorDetail(error),
      }
    case 'PlanDrift':
      return {
        code: 'not_applied',
        message: 'The plugins changed since this run started, so it cannot continue as pinned.',
        next: isPlainActionable(error.hint) ? error.hint : 'Retry it on the current plugins with `mao runs resume <id> --re-pin`.',
        detail: errorDetail(error),
      }
    case 'OperationFailed':
      return undefined
  }
}

/**
 * Decodes any failure into the one shape every surface renders. A wire error is decoded with the kernel Schemas first,
 * so a peer's error is not read by guessing; whatever else escaped still gets one sentence and one next step.
 */
const errorView = (error: unknown, options: PlainErrorOptions = {}): ErrorView => {
  // Decoding rather than `Schema.is` reads a peer's plain JSON error and this process's instances the same way.
  const wire = Option.getOrUndefined(Schema.decodeUnknownOption(WireError)(error))
  if (wire !== undefined) {
    if (wire._tag === 'OperationFailed') return failedView(wire, options)
    const denied = denyView(wire, options)
    if (denied !== undefined) return denied
  }
  const cause = fieldsOf(error)
  const tag = typeof cause._tag === 'string' ? cause._tag : undefined
  const bareHint = typeof cause.hint === 'string' ? cause.hint : undefined
  // The operation's own sentence wins over the one its tag spells: `${project} is not a directory` says more than
  // "that project is not available". Only a tagged error's message is trusted: an unexpected `Error` carries whatever a
  // library wrote, which belongs on `detail` rather than in a reader's sentence.
  const rawMessage = typeof cause.message === 'string' ? cause.message : ''
  const bareMessage = tag !== undefined && !placeholder.test(rawMessage) ? plainSentence(rawMessage) : ''
  if (bareMessage.length > 0)
    return {
      code: codeOfFailedTag(tag),
      message: bareMessage,
      next: isActionable(bareHint) ? bareHint : 'Retry it; if it fails again, `mao doctor` checks the installation.',
      detail: errorDetail(error),
    }
  if (tag !== undefined) {
    const named = fromTag(tag, options, typeof cause.operationId === 'string' ? cause.operationId : undefined, bareHint)
    if (named !== undefined) return { ...named, detail: errorDetail(error) }
  }
  return {
    code: codeOfFailedTag(tag),
    message: 'Something failed while running that step.',
    next: 'Retry it; if it fails again, `mao doctor` checks the installation.',
    detail: errorDetail(error),
  }
}

/** The text a terminal shows: the sentence, one next step, and the cause only when a reader asked for it. */
const plainErrorText = (view: ErrorView, options: { readonly verbose?: boolean } = {}): string =>
  [`error: ${view.message}`, `hint: ${view.next}`, ...(options.verbose === true ? [`cause: ${view.detail}`] : [])].join('\n')

/**
 * The one surface every channel reads: CLI, TUI, web and MCP all ask this class, so a failure reads the same everywhere.
 * The helpers stay module-local; a class keeps the module from becoming a bag of exported functions.
 */
export class PlainError {
  static readonly view = errorView
  static readonly text = plainErrorText
  static readonly detail = errorDetail
  static readonly sentence = plainSentence
}
