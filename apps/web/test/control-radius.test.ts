import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'

/**
 * No pill-everything look (owner round 40: "this border radius on buttons / select etc looks horribly cheap"; AGENTS.md
 * Writing plugins 9; DESIGN.md "Radius and elevation"): a corner is a radius token, a raw radius is 6 px at most (owner,
 * 2026-12-11: "that border radius really looks cheap"), and a full round is for a circle (a square box), a dot, a track
 * or a badge no taller than 24 px, never a chip or a button that holds words. This reads every view the web app draws,
 * its plugins' islands and modules and the shared kit.
 */

/** Where views live, from the repository root: the web app, plugin islands and modules, the kit and the dock. */
const viewRoots = ['apps/web/src/web', 'packages/web-plugin/src', 'packages/docklayout/src/ui']

/** A round that is DSH's own and drawn on purpose: the composer card's controls, as DSH draws them. */
const exempt: ReadonlyArray<{ readonly file: string; readonly reason: string }> = []

const tokenRadii = new Set(['none', 'px', 'xs', 'sm', 'md', 'lg', 'xl', '0'])
const roundValues = /^(?:full|round|50%|9{3,}px|var\(--notre-radius-full[^)]*\))$/u

/** The properties of the object literal around `offset`, nested objects left out. */
const ownProperties = (text: string, offset: number) => {
  let depth = 0
  let start = offset
  for (; start > 0; start -= 1) {
    const char = text[start]
    if (char === '}') depth += 1
    if (char === '{') {
      if (depth === 0) break
      depth -= 1
    }
  }
  let own = ''
  depth = 0
  for (let index = start + 1; index < text.length; index += 1) {
    const char = text[index]
    if (char === '{') depth += 1
    if (char === '}') {
      if (depth === 0) break
      depth -= 1
    }
    if (depth === 0) own += char
  }
  return own
}

const pixels = (own: string, property: string) => {
  const found = new RegExp(`(?:^|[\\s,{])${property}:\\s*'(\\d+(?:\\.\\d+)?)px'`, 'u').exec(own)
  return found === null ? undefined : Number(found[1])
}

/**
 * Whether a round corner on this object is no pill. A box that holds words (side padding) is a pill unless it is a count
 * badge (20 px tall or narrower); a box without words is a circle, a dot, a track or its fill unless it is wider than tall
 * past 24 px.
 */
const roundIsFine = (own: string) => {
  const width = pixels(own, 'width') ?? pixels(own, 'inlineSize')
  const height = pixels(own, 'height') ?? pixels(own, 'blockSize')
  const minWidth = pixels(own, 'minWidth')
  if (/(?:^|[\s,{])padding(?:Inline|Left|Right)?:(?!\s*(?:0|'0')[,\s}])/u.test(own))
    return (height !== undefined && height <= 20) || (minWidth !== undefined && minWidth <= 20)
  return height === undefined || height <= 24 || width === height
}

const offendersIn = (file: string, text: string): Array<string> => {
  const found: Array<string> = []
  const line = (offset: number) => text.slice(0, offset).split('\n').length
  for (const match of text.matchAll(/borderRadius:\s*'([^']+)'/gu)) {
    const value = match[1] ?? ''
    const offset = match.index ?? 0
    if (tokenRadii.has(value)) continue
    const raw = /^(?:var\(--notre-radius-[a-z]+,\s*)?(\d+(?:\.\d+)?)px\)?$/u.exec(value)
    if (raw !== null && !roundValues.test(value) && Number(raw[1]) <= 6) continue
    if (roundValues.test(value) && roundIsFine(ownProperties(text, offset))) continue
    found.push(`${file}:${line(offset)}: borderRadius '${value}'`)
  }
  for (const match of text.matchAll(/border-radius:\s*(\d+(?:\.\d+)?)px/gu)) {
    if (Number(match[1]) > 6) found.push(`${file}:${line(match.index ?? 0)}: border-radius ${match[1]}px`)
  }
  return found
}

describe('control radius', () => {
  it.layer(NodeServices.layer)(it =>
    it.effect('a view rounds a control 6 px at most, and a full round only for circles, dots, tracks and small badges', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = path.resolve(import.meta.dirname, '../../..')
        const plugins = yield* fs.readDirectory(path.join(root, 'plugins'))
        const roots = [...viewRoots, ...plugins.flatMap(plugin => [`plugins/${plugin}/src/ui`, `plugins/${plugin}/ui`])]
        const files: Array<string> = []
        for (const dir of roots) {
          const absolute = path.join(root, dir)
          if (!(yield* fs.exists(absolute))) continue
          for (const file of yield* fs.readDirectory(absolute, { recursive: true }))
            if (/\.(?:ts|js|css)$/u.test(file) && !file.includes('node_modules') && !file.endsWith('.d.ts')) files.push(path.join(dir, file))
        }
        assert.isAbove(files.length, 100, 'the scan reached the views')
        const reasons = new Map(exempt.map(entry => [entry.file, entry.reason]))
        const offenders: Array<string> = []
        for (const file of files)
          offenders.push(...offendersIn(file, yield* fs.readFileString(path.join(root, file))).filter(row => !reasons.has(row.split(':')[0] ?? '')))
        assert.deepStrictEqual(
          offenders,
          [],
          'round corners belong to circles, dots and small badges: give a control `sm` or `md` (DESIGN.md "Radius and elevation")',
        )
      }),
    ),
  )
})
