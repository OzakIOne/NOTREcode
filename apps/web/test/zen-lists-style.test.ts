import * as NodeServices from '@effect/platform-node/NodeServices'
import { notrecodePreset } from '@notrecode/design/preset'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import type { StyleObject, StyleValue } from 'yumcss/types/typings'
import { createCssExtractionService } from 'yumcss/vite/css-extract'

/**
 * The measures of the phone's quiet thread head, the Projects list and Overview, read from the recipes that draw them:
 * the 20 px title, the shared 2 px state diamond, the calm Empty drafts row, the semibold project name, the tab text
 * on the 16 px edge with its underline under it, and the review card's title and meta 18 px apart baseline to
 * baseline (a zero-gap heading between them).
 */

type Style = Readonly<Record<string, StyleValue>>

const stylesOf = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const source = yield* fs.readFileString(path.resolve(import.meta.dirname, file))
    const extractor = createCssExtractionService({ preset: notrecodePreset, matchers: ['@notrecode/design/css'] })

    return extractor.extractStyles(source, file, new Set(['css']))
  }).pipe(Effect.provide(NodeServices.layer), Effect.runPromise)

const styleOf = (value: StyleValue | undefined): Style | undefined => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  // SAFETY: a `StyleValue` that is an object and not an array is the recursive style object itself.
  return value as Style
}

const objectsIn = (value: StyleValue | ReadonlyArray<StyleValue> | ReadonlyArray<Style>): ReadonlyArray<Style> => {
  const found: Array<Style> = []
  const walk = (current: StyleValue | ReadonlyArray<StyleValue> | ReadonlyArray<Style>) => {
    if (typeof current !== 'object' || current === null) return
    if (Array.isArray(current)) {
      for (const child of current) walk(child)
      return
    }
    // SAFETY: an object that is not an array in a `StyleValue` is the recursive style object itself.
    const record = current as StyleObject
    found.push(record)
    for (const child of Object.values(record)) walk(child)
  }
  walk(value)
  return found
}

const hasEntry = (styles: ReadonlyArray<Style>, key: string, body: Style) =>
  objectsIn(styles).some(style => {
    const entry = styleOf(style[key])
    return entry !== undefined && Object.entries(body).every(([property, expected]) => JSON.stringify(entry[property]) === JSON.stringify(expected))
  })

describe('the quiet thread head measures', () => {
  it('draws the page title at 20 px', async () => {
    const styles = await stylesOf('../../../plugins/threads/src/ui/thread-list.ts')
    assert.isTrue(
      objectsIn(styles).some(style => style['fontSize'] === '20px' && style['height'] === '52px'),
      'the quiet title is 20 px in its 52 px row',
    )
  })

  it('draws the state diamond with a 2 px stroke, shared with the projects list', async () => {
    const styles = await stylesOf('../../../packages/web-plugin/src/status-glyph.ts')
    assert.isTrue(
      objectsIn(styles).some(
        style => style['width'] === '9px' && style['height'] === '9px' && style['borderWidth'] === '2px' && style['borderColor'] === 'warning',
      ),
      'the shared hollow diamond is a 9 px box with a 2 px amber stroke',
    )
  })

  it('draws Empty drafts as one calm row: normal weight 14 px, count beside the name, chevron at the right edge', async () => {
    const styles = await stylesOf('../../../plugins/threads/src/ui/thread-list.ts')
    const quiet = objectsIn(styles).find(style => style['& [data-extra-group] > div > button:first-child'] !== undefined)
    assert.isDefined(quiet, 'the quiet list recipe styles its extra groups')
    const quietRow = styleOf(quiet?.['& [data-extra-group] > div > button:first-child'])
    assert.strictEqual(quietRow?.['fontSize'], 'base')
    assert.strictEqual(quietRow?.['fontWeight'], 'normal')
    const label = styleOf(quiet?.['& [data-extra-group] > div > button:first-child > span:first-child'])
    assert.strictEqual(label?.['flex'], '0 1 auto')
    const chevron = styleOf(quiet?.['& [data-extra-group] > div > button:first-child > span:last-child'])
    assert.strictEqual(chevron?.['marginInlineStart'], 'auto')
  })
})

describe('the projects page measures', () => {
  it('draws a project row name semibold and shares the heavier state diamond', async () => {
    const styles = await stylesOf('../../../plugins/projects/src/ui/styles.ts')
    assert.isTrue(
      objectsIn(styles).some(style => style['fontSize'] === 'field' && style['fontWeight'] === 'semibold' && style['textOverflow'] === 'ellipsis'),
      'a project row name is semibold',
    )
    const glyph = await stylesOf('../../../packages/web-plugin/src/status-glyph.ts')
    assert.isTrue(
      objectsIn(glyph).some(style => style['width'] === '9px' && style['borderWidth'] === '2px' && style['borderColor'] === 'warning'),
      'the list draws the shared 2 px diamond',
    )
  })

  it('starts the first tab text 16 px from the edge with its underline under the text, and keeps the strip scrolling', async () => {
    const styles = await stylesOf('../../../plugins/projects/src/ui/styles.ts')
    assert.isTrue(
      hasEntry(styles, '& > button[role="tab"]', { paddingInline: 0 }),
      'the tabs take no inner padding, so their text and underline start at 16 px',
    )
    assert.isTrue(hasEntry(styles, '&[role="tablist"]', { gap: 2.5 }), 'two tab names are 20 px apart, since the tabs have no padding of their own')
    const strip = await stylesOf('../../../packages/web-plugin/src/tab-strip.ts')
    assert.isTrue(
      objectsIn(strip).some(style => style['overflowX'] === 'auto' && style['borderBottomWidth'] === '1px'),
      'the tab strip still scrolls sideways under its hairline',
    )
    assert.isTrue(
      objectsIn(strip).some(style => style['borderBottomWidth'] === '2px'),
      'a selected tab keeps its underline',
    )
  })

  it('sets the review card title and the line under it on a zero-gap heading so their baselines sit 18 px apart', async () => {
    const styles = await stylesOf('../../../plugins/projects/src/ui/styles.ts')
    assert.isTrue(
      objectsIn(styles).some(style => style['display'] === 'flex' && style['flexDirection'] === 'column' && style['gap'] === 0),
      'the review heading stacks its title and meta line with no gap: 18 px baseline to baseline',
    )
  })
})
