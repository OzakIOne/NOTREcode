import type { Schema } from 'effect'

/**
 * Filling an `ApprovalView`'s answers from a waiting run. Kept apart from `./ui.ts` so the web shell can draw them
 * without its Schemas in the initial chunk (`apps/web/test/bundle-budget.test.ts`).
 */

/** The facts an `ApprovalView` action's input names as `$runId` and `$threadId`: the waiting run and its thread. */
export const approvalFacts: ReadonlyArray<string> = ['runId', 'threadId']

/** The `$name` facts in a JSON value's strings, at any depth. */
export const approvalFactNames = (value: Schema.Json): ReadonlyArray<string> => {
  if (typeof value === 'string') return [...value.matchAll(/\$([A-Za-z]+)/gu)].flatMap(match => (match[1] === undefined ? [] : [match[1]]))
  if (Array.isArray(value)) return value.flatMap(approvalFactNames)
  return value !== null && typeof value === 'object' ? Object.values(value).flatMap(approvalFactNames) : []
}

/** One declared action, as `ApprovalView.actions` holds it. */
interface ApprovalActionFacts {
  readonly label: string
  readonly command: string
  readonly input: Readonly<Record<string, Schema.Json>>
  readonly primary?: boolean
  readonly quiet?: boolean
  readonly cli?: string
  readonly hint?: string
  readonly formLabel?: string
}

/** One declared answer ready to draw on a waiting run: its input and its terminal line filled. */
export interface ApprovalButton {
  readonly label: string
  readonly command: string
  readonly input: Readonly<Record<string, Schema.Json>>
  readonly primary: boolean
  readonly quiet: boolean
  readonly cli: string | undefined
  readonly hint: string | undefined
  readonly formLabel: string | undefined
}

/** One declared view, as far as filling it needs. */
interface ApprovalViewFacts {
  readonly tool: string
  readonly question?: boolean
  readonly actions: ReadonlyArray<ApprovalActionFacts>
}

const isJsonList = (value: Schema.JsonArray | Schema.JsonObject): value is Schema.JsonArray => Array.isArray(value)

const fillApprovalFacts = (value: Schema.Json, facts: Readonly<Record<string, string>>): Schema.Json | undefined => {
  if (typeof value === 'string') {
    const names = approvalFactNames(value)
    if (names.some(name => (facts[name] ?? '') === '')) return undefined
    return value.replace(/\$([A-Za-z]+)/gu, (_, name: string) => facts[name] ?? '')
  }
  if (value === null || typeof value !== 'object') return value
  if (isJsonList(value)) {
    const items = value.map(item => fillApprovalFacts(item, facts))
    return items.some(item => item === undefined) ? undefined : items.flatMap(item => (item === undefined ? [] : [item]))
  }
  return fillApprovalInput(value, facts)
}

/** An action's input with its facts filled, or undefined when it names one that is empty here. */
const fillApprovalInput = (
  input: Readonly<Record<string, Schema.Json>>,
  facts: Readonly<Record<string, string>>,
): Readonly<Record<string, Schema.Json>> | undefined => {
  const filled: Record<string, Schema.Json> = {}
  for (const [key, item] of Object.entries(input)) {
    const next = fillApprovalFacts(item, facts)
    if (next === undefined) return undefined
    filled[key] = next
  }
  return filled
}

/**
 * The answers the view declared for `tool` offers on the run waiting on it, filled from `runId` and `threadId`; an
 * action naming a fact that is empty here (a run with no thread) is left out. `undefined`: nobody declared the tool, so
 * the surface keeps its approval buttons.
 */
export const approvalButtons = (options: {
  readonly views: ReadonlyArray<ApprovalViewFacts>
  readonly tool: string | undefined
  readonly runId: string
  readonly threadId: string
}): ReadonlyArray<ApprovalButton> | undefined => {
  const view = options.tool === undefined ? undefined : options.views.find(candidate => candidate.tool === options.tool)
  if (view === undefined) return undefined
  const facts = { runId: options.runId, threadId: options.threadId }
  return view.actions.flatMap(action => {
    const input = fillApprovalInput(action.input, facts)
    const cli = action.cli === undefined ? undefined : fillApprovalFacts(action.cli, facts)
    if (input === undefined) return []
    return [
      {
        label: action.label,
        command: action.command,
        input,
        primary: action.primary === true,
        quiet: action.quiet === true,
        cli: typeof cli === 'string' ? cli : undefined,
        hint: action.hint,
        formLabel: action.formLabel,
      },
    ]
  })
}

/** A wait on a question the run asked (`ApprovalView.question`), as every surface reads it. */
export class ApprovalQuestions {
  /** Whether the run waiting on `tool` waits on a question it asked: "Needs your answer", never "Needs approval". */
  static readonly asks = (options: { readonly views: ReadonlyArray<ApprovalViewFacts>; readonly tool: string | undefined }): boolean =>
    options.tool !== undefined && options.views.some(view => view.tool === options.tool && view.question === true)

  /**
   * A question a CLI asked, as a person reads it beside "codex asked you": the asker's own `<agent> asks: ` prefix (how
   * the question is stored, so the Questions panel and the terminal still say who asked) comes off.
   */
  static readonly text = (options: { readonly text: string; readonly agent: string | null | undefined }): string => {
    const prefix = options.agent === null || options.agent === undefined || options.agent === '' ? '' : `${options.agent} asks: `
    return prefix !== '' && options.text.startsWith(prefix) ? options.text.slice(prefix.length) : options.text
  }
}
