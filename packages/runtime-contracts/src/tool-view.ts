import type { Schema } from 'effect'
import type { ToolView } from '@maocode/runtime-contracts/ui'

/**
 * Reads a `ToolView`'s templates over one call: `{input.path}`, `exit {output.exitCode}`, `{output.matches.length}
 * matches`. A field that is absent, null or an object leaves its template out, so the first template whose every field
 * is there is the line; none is `''`. Pure, so the web and the TUI read a view the same way.
 */

const field = (value: Schema.Json | undefined, path: ReadonlyArray<string>): string | undefined => {
  let current: unknown = value
  for (const step of path) {
    if (Array.isArray(current) && step === 'length') return String(current.length)
    if (typeof current !== 'object' || current === null || Array.isArray(current)) return undefined
    const own: unknown = Object.getOwnPropertyDescriptor(current, step)?.value
    if (own === undefined) return undefined
    current = own
  }
  if (typeof current === 'string') return current === '' ? undefined : current
  if (typeof current === 'number' || typeof current === 'boolean') return String(current)
  return undefined
}

const fill = (template: string, call: { readonly input: Schema.Json; readonly output?: Schema.Json }): string | undefined => {
  let missing = false
  const line = template.replace(/\{(input|output)((?:\.[A-Za-z0-9_]+)+)\}/gu, (_, root: string, path: string) => {
    const value = field(root === 'input' ? call.input : call.output, path.slice(1).split('.'))
    if (value === undefined) missing = true
    return value ?? ''
  })
  return missing ? undefined : line
}

/** The first template of `templates` that every field fills, or `''`. */
const firstLine = (templates: ReadonlyArray<string> | undefined, call: { readonly input: Schema.Json; readonly output?: Schema.Json }): string => {
  for (const template of templates ?? []) {
    const line = fill(template, call)
    if (line !== undefined) return line
  }
  return ''
}

/** A tool nobody describes, by its operation id: `demo.write` reads as `Demo write`, `fs.read_file` as `Fs read file`. */
const genericLabel = (tool: string): string => {
  const sentence = tool
    .split(/[._-]+/u)
    .join(' ')
    .trim()
  return sentence === '' ? tool : sentence[0]?.toUpperCase() + sentence.slice(1)
}

export const ToolViews = {
  /** The row's label: the declared one (`Run`), else the generic one from the tool's id. */
  label: (view: ToolView | undefined, tool: string) => view?.label ?? genericLabel(tool),
  /** The head's one-line summary of the call. */
  summary: (view: ToolView, call: { readonly input: Schema.Json }) => firstLine(view.summary, call),
  /** The line beside the head about the call's answer; `''` before it answered. */
  result: (view: ToolView, call: { readonly input: Schema.Json; readonly output?: Schema.Json }) =>
    call.output === undefined ? '' : firstLine(view.result, call),
}
