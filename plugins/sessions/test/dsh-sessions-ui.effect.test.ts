// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Component } from '@effect/ui'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { dshSessionsComponent, RememberDshSessionsFolded } from '../src/ui/dsh-sessions.ts'

// Owner 2026-12-15: the thread list's DSH sessions group opened again on every reload.
describe('the DSH sessions group remembers its fold on this device', () => {
  it.effect('scene: a folded group stays folded after a reload', () =>
    Effect.gen(function* () {
      globalThis.localStorage.clear()
      const first = yield* HtmlScene.make(dshSessionsComponent, {})
      first.expect(Locator.attr('aria-expanded', 'true')).toExist()
      first.click(Locator.attr('id', 'dsh-sessions-head'))
      const folded = RememberDshSessionsFolded.make({ folded: true })
      first.expectExact(folded).resolve(RememberDshSessionsFolded, Component.noop)
      yield* folded.effect

      const reloaded = yield* HtmlScene.make(dshSessionsComponent, {})
      reloaded.expect(Locator.attr('aria-expanded', 'false')).toExist()
      globalThis.localStorage.clear()
    }).pipe(Effect.scoped),
  )
})

/** A view's source from `at` to the brace that closes the block it opens: one mark's declarations, not its neighbours'.
 * A style object holds no brace inside a string, so counting them finds its end. */
const untilClose = (source: string, at: number): string => {
  const open = source.indexOf('{', at)
  let depth = 0
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1
    else if (source[index] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(at, index + 1)
    }
  }
  return source.slice(at)
}

/** The block a view's source opens at `anchor`: a nested rule such as `&[data-state="working"]`, with its declarations. */
const block = (source: string, anchor: string): string => {
  const at = source.indexOf(anchor)
  assert.isAtLeast(at, 0, `the view still declares ${anchor}`)
  return untilClose(source, at)
}

/** The style object a declaration sits in: from the `css.class(` that opens it to its closing brace. */
const styleOf = (source: string, declaration: string): string => {
  const at = source.indexOf(declaration)
  assert.isAtLeast(at, 0, `the view still declares ${declaration}`)
  const open = source.lastIndexOf('css.class(', at)
  assert.isAtLeast(open, 0, `${declaration} sits in a style object`)
  return untilClose(source, open)
}

/**
 * DESIGN.md "Motion": running state is a still accent dot or a light sweep on its words, and only the streaming caret
 * blinks. Both DSH views pulsed their working mark; each draws the accent still now (`plugins/sessions/test` has no
 * stylesheet compiler, so the recipes are read where the views write them, as `question-large-compare` reads its own).
 */
describe('a working DSH session draws a still mark', () => {
  it.effect('the thread list glyph and the read-only dot carry no animation, the accent alone', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const source = (file: string) => fs.readFileString(path.resolve(import.meta.dirname, file))
      const list = yield* source('../src/ui/dsh-sessions.ts')
      const line = yield* source('../src/ui/dsh-read-only.ts')
      const glyph = block(list, `'&[data-state="working"]'`)
      const dot = styleOf(line, `backgroundColor: 'accent'`)
      const marks = [
        { where: 'the thread list glyph', styles: glyph },
        { where: 'the read-only dot', styles: dot },
      ]
      assert.deepStrictEqual(
        marks.filter(mark => mark.styles.includes('animation')).map(mark => mark.where),
        [],
        'a working DSH mark is still: only the streaming caret loops (DESIGN.md "Motion")',
      )
      // Still the accent, so the mark reads at a glance without motion.
      assert.include(glyph, `color: 'accent'`)
      assert.include(dot, `backgroundColor: 'accent'`)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
