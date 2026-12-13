/* oxlint-disable antislop/no-export-bag -- one words module: the chip and the Clients panel draw a session with these same counts, ages and refusals, and a namespace class would only add a level between each view and its words. */
import { describeError } from '@notrecode/web-plugin/errors'
import { Predicate } from 'effect'
import type { InFlightCall } from '../contracts.ts'

/** The words the chip and the Clients panel share for a session: counts, ages, and what its calls do in threads. */

export const plural = (options: { readonly count: number; readonly one: string; readonly many: string }) =>
  `${options.count} ${options.count === 1 ? options.one : options.many}`

/** `95_000` → `1m`: the coarse age a device list shows. */
export const age = (millis: number) => {
  const seconds = Math.max(0, Math.round(millis / 1000))
  if (seconds < 60) return `${seconds}s`
  if (seconds < 3_600) return `${Math.floor(seconds / 60)}m`
  if (seconds < 86_400) return `${Math.floor(seconds / 3_600)}h`
  return `${Math.floor(seconds / 86_400)}d`
}

/** `6d23cd3a-9ff9-…` → `6d23cd3a`: a thread named the way the CLI names it. */
const shortId = (id: string) => id.slice(0, 8)

export interface HeldThread {
  readonly id: string
  readonly title: string
  readonly running: boolean
}

/**
 * What a set of in-flight calls does: each thread they hold, by title (a thread this caller may not read keeps its short
 * id), running a turn while one of its calls is `agent.run`, else watched; other live updates are counted, not listed.
 */
export const threadsOf = (options: { readonly calls: ReadonlyArray<InFlightCall>; readonly titles: Readonly<Record<string, string>> }) => {
  const ids = [...new Set(options.calls.flatMap(call => (call.thread === null ? [] : [call.thread])))]
  const threads: ReadonlyArray<HeldThread> = ids.map(id => ({
    id,
    title: options.titles[id] || shortId(id),
    running: options.calls.some(call => call.thread === id && call.operation === 'agent.run'),
  }))
  return { threads, others: options.calls.filter(call => call.thread === null).length }
}

/** A refused action in the server's words with its hint (`ClientActionRefused`), else the page's words for the failure. */
export const refusalOf = (error: unknown) =>
  Predicate.isTagged(error, 'ClientActionRefused') && Predicate.hasProperty(error, 'message') && Predicate.hasProperty(error, 'hint')
    ? `${String(error.message)}. ${String(error.hint)}`
    : describeError(error)
