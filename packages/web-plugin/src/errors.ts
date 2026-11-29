import { PlainError, type ErrorView } from '@maocode/kernel'
import { Option, Schema } from 'effect'

/**
 * A tag whose server hint names a CLI step the page cannot run: the remedy the page itself offers replaces it. A first
 * turn with no model used to print a config command nobody reading the thread can run.
 */
const webRemedies = new Map([['AgentModelMissing', 'no model is connected yet — connect one in Settings › Accounts, or run `mao setup` on the host']])

const Tagged = Schema.Struct({ _tag: Schema.String })

/**
 * One plain sentence and one next step for a failed operation, shared with the CLI, the TUI and MCP: no tag, no
 * operation id, no stack. The cause stays on `errorView(error).detail`, which a caller logs instead of showing.
 */
export const errorDescription = (error: unknown): ErrorView => {
  const view = PlainError.view(error)
  const tag = Option.getOrUndefined(Schema.decodeUnknownOption(Tagged)(error))?._tag
  const remedy = tag === undefined ? undefined : webRemedies.get(tag)
  return remedy === undefined ? view : { ...view, next: remedy }
}

export const describeError = (error: unknown): string => {
  const view = errorDescription(error)
  return `${view.message} ${view.next}`
}
