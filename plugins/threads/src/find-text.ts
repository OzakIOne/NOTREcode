import type { Message as ThreadMessage } from './contracts.ts'

/**
 * The counting rules of find in thread, kept pure so the web bar and the server count the same way: both use this
 * class, so a count found on the server is the count the bar draws. No server modules here.
 */
export class FindText {
  /** Where every occurrence of `needle` starts in `haystack`, 0-based, non-overlapping, case-insensitive. */
  static readonly occurrences = (haystack: string, needle: string): ReadonlyArray<number> => {
    const found: Array<number> = []
    const lower = haystack.toLowerCase()
    let from = lower.indexOf(needle)
    while (from !== -1) {
      found.push(from)
      from = lower.indexOf(needle, from + needle.length)
    }
    return found
  }

  /** The text of a message's `Text` parts, joined as the timeline draws them. */
  static readonly ofMessage = (message: ThreadMessage): string => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])).join('\n')

  /** The content a tool call or its result holds, as text: its name, its input and its output (JSON, as stored). */
  static readonly ofTool = (part: Extract<ThreadMessage['parts'][number], { readonly _tag: 'ToolCall' | 'ToolResult' }>): string =>
    part._tag === 'ToolCall' ? `${part.tool} ${JSON.stringify(part.input)}` : JSON.stringify(part.output)
}
