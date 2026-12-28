/* oxlint-disable antislop/no-export-bag -- one wire: the helper's five answers, the window's one and the bytes it signed are read together, and a caller needs the pattern and the signer's line from the same place. */
import { Base64 } from 'effect/encoding'
import { Option, Result, Schema } from 'effect'

/**
 * The one JSON line per message the helper speaks (`native/README.md`, "The talk"), the answer the approval window gives
 * back, and the bytes the helper signed. Written here by hand on purpose: the Go helper owns the wire, and every field
 * name and its exact key set is checked instead of trusted.
 */

/** One line is at most 64 KiB; a longer one ends the exchange instead of being read. */
export const maxLineBytes = 64 * 1024

/** The helper's answers. Any other key set is a message this plugin does not understand. */
const HelperReply = Schema.Union([
  Schema.Struct({ op: Schema.Literal('pending'), request: Schema.String, helperSignature: Schema.String, reason: Schema.String }),
  Schema.Struct({ op: Schema.Literal('started') }),
  Schema.Struct({ op: Schema.Literal('output'), text: Schema.String }),
  Schema.Struct({ op: Schema.Literal('exit'), code: Schema.Int }),
  Schema.Struct({ op: Schema.Literal('refused'), code: Schema.String, message: Schema.String }),
])
export type HelperReply = typeof HelperReply.Type

const decodeReply = Schema.decodeUnknownOption(Schema.fromJsonString(HelperReply), { onExcessProperty: 'error' })

/** One line from the helper, or none when it is not JSON, not one of the five answers, or carries an unknown field. */
export const helperReplyOf = (line: string): Option.Option<HelperReply> => decodeReply(line)

const WindowAnswer = Schema.Union([
  Schema.Struct({ op: Schema.Literal('approve'), signature: Schema.NonEmptyString }),
  Schema.Struct({ op: Schema.Literal('refuse') }),
])
export type WindowAnswer = typeof WindowAnswer.Type

const decodeAnswer = Schema.decodeUnknownOption(Schema.fromJsonString(WindowAnswer), { onExcessProperty: 'error' })

/** The approval window's one answer line, unchanged: `approve` with a signature, or `refuse`. */
export const windowAnswerOf = (line: string): Option.Option<WindowAnswer> => decodeAnswer(line)

/** What this plugin writes when it refuses on its own (a phone asked, or the helper's offer expired here). */
export const refuseLine = '{"op":"refuse"}'

/**
 * The request line, in the helper's order of keys: one request for one listed service, with the agent's reason. The
 * helper refuses any other key, a kind it does not know and a version but 1.
 */
export const requestLine = (input: { readonly service: string; readonly reason: string }) =>
  JSON.stringify({ v: 1, op: 'request', kind: 'systemctl-restart', unit: input.service, reason: input.reason })

/** The request as the helper wrote it into the signed bytes: its machine, its 120 seconds and the exact arguments. */
export interface SignedRequest {
  readonly machine: string
  /** The 32 random bytes the helper made up for this one request, in hex: what its id is cut from. */
  readonly number: string
  readonly seconds: number
  /** Every `argument:` line, in the order the helper signs them. */
  readonly arguments: ReadonlyArray<string>
}

const headerLine = 'notrecode-approved-command 1'
const numberPattern = /^[0-9a-f]{64}$/u
/** Every line name the helper writes into the bytes it signs; any other name is not a request this plugin reads. */
const signedLineNames = new Set(['machine', 'machine-key', 'run-as', 'folder', 'argument', 'asked-by-uid', 'number', 'seconds'])

/**
 * The bytes the helper signed, decoded: the header, then `name: value` lines. A line this plugin does not know, a
 * missing machine, a different run-as, a number that is not 32 random bytes in hex: none is guessed at, the caller gets
 * none and says why.
 */
export const signedRequestOf = (base64: string): Option.Option<SignedRequest> =>
  Option.flatMap(Result.getSuccess(Base64.decodeString(base64)), text => {
    const lines = text.split('\n')
    if (lines.at(-1) === '') lines.pop()
    if (lines[0] !== headerLine) return Option.none()
    const fields = new Map<string, Array<string>>()
    for (const line of lines.slice(1)) {
      const cut = line.indexOf(': ')
      if (cut < 0) return Option.none()
      const name = line.slice(0, cut)
      if (!signedLineNames.has(name)) return Option.none()
      const value = line.slice(cut + 2)
      fields.set(name, [...(fields.get(name) ?? []), value])
    }
    const one = (name: string) => {
      const values = fields.get(name)
      return values !== undefined && values.length === 1 ? values[0] : undefined
    }
    const machine = one('machine')
    const seconds = one('seconds')
    const number = one('number')
    const runAs = one('run-as')
    const arguments_ = fields.get('argument') ?? []
    if (machine === undefined || seconds === undefined || number === undefined || runAs !== 'root') return Option.none()
    if (!numberPattern.test(number) || !/^\d{1,4}$/u.test(seconds) || arguments_.length === 0) return Option.none()
    return Option.some({ machine, number, seconds: Number(seconds), arguments: arguments_ })
  })

/**
 * The lines one program writes, split on their newlines. Bytes are kept until their newline arrives, so a line is
 * measured as the helper measures it and a multi-byte character split across two chunks is decoded whole.
 */
export interface LinePump {
  /** The complete lines in this chunk; the rest waits for the next one. */
  readonly push: (chunk: Uint8Array) => ReadonlyArray<string>
  /** A line grew past 64 KiB: from here on nothing more is read from this program. */
  readonly tooLong: () => boolean
}

export const makeLinePump = (): LinePump => {
  const decoder = new TextDecoder()
  let waiting: Uint8Array = new Uint8Array(0)
  let tooLong = false

  const join = (left: Uint8Array, right: Uint8Array) => {
    if (left.length === 0) return right
    const joined = new Uint8Array(left.length + right.length)
    joined.set(left)
    joined.set(right, left.length)
    return joined
  }

  return {
    push: chunk => {
      const bytes = join(waiting, chunk)
      const lines: Array<string> = []
      let start = 0
      for (let index = 0; index < bytes.length; index++) {
        if (bytes[index] !== 0x0a) continue
        const line = bytes.subarray(start, index)
        if (line.length > maxLineBytes) tooLong = true
        else lines.push(decoder.decode(line))
        start = index + 1
      }
      waiting = bytes.slice(start)
      if (waiting.length > maxLineBytes) tooLong = true
      return lines
    },
    tooLong: () => tooLong,
  }
}
