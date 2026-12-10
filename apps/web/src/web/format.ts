import { ToolViews } from '@maocode/runtime-contracts/tool-view'
import type { Json } from 'effect/Schema'

const scalar = (value: Json): string => {
  if (typeof value === 'string') return value
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value)
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/**
 * `line` up to `max - 1` UTF-16 units, ending on a whole grapheme cluster so an astral emoji or a base letter with its
 * combining accent never arrives half cut, then the ellipsis that takes the last unit.
 */
const cutWhole = (line: string, max: number): string => {
  let end = 0
  for (const part of segmenter.segment(line)) {
    const next = end + part.segment.length
    if (next > max - 1) break
    end = next
  }
  return `${line.slice(0, end)}…`
}

const clip = (text: string, max: number): string => {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > max ? cutWhole(line, max) : line
}

/** One line for a tool's arguments: a lone field's value, else `key value` pairs, cut at `max` characters. */
const summarizeInput = (input: Json, max = 80): string => {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return clip(scalar(input), max)
  const entries = Object.entries(input)
  if (entries.length === 1) return clip(scalar(entries[0]?.[1] ?? null), max)
  return clip(entries.map(([key, value]) => `${key} ${scalar(value)}`).join(' · '), max)
}

const prettyJson = (value: Json): string => (typeof value === 'string' ? value : JSON.stringify(value, null, 2))

/** How the UI words kernel values: ages, tool names, argument summaries and JSON. */
export class Format {
  /** A tool nobody describes: `demo.write` reads as `Demo write`, the rule every surface's generic row shares. */
  static readonly toolLabel = (operationId: string): string => ToolViews.label(undefined, operationId)
  static readonly summarizeInput = summarizeInput
  static readonly prettyJson = prettyJson
}
