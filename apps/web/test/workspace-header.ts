import type { Page } from '@playwright/test'
import { assert } from '@effect/vitest'

/**
 * The Workspaces board's project header, measured as a browser lays it out (owner, 27 Dec, on the pictures of the spare
 * workspaces: "the chevron sits lower than the project name, the name is indented away from it, and there are large gaps
 * between name, counts and switch"). Three things the reviewed header had, and this one keeps:
 *
 * 1. one centre line: the chevron and the name sit on the same line, their centres within a pixel;
 * 2. no height bought for a finger: a phone reaches 44 px through an overlay that grows out of a small control's own box,
 *    so the chevron and the name keep the size of what they draw, and the counts start directly under the name's line;
 * 3. no taller than before: the reviewed header held the chevron, the name and the counts in one block of at least 44 px,
 *    a phone row gap (4 px) between its lines, then the header's 8 px to the controls. The same content may now take at
 *    most that height, counted from the parts this page draws.
 *
 * The other side of the pair is the picture the owner reviewed, measured from its pixels with the same rule (the name's
 * first ink to the controls' last); `.tmp/spares/2026-12-27/quiet/` holds both frames.
 */

/** A part of the header as the browser lays it out: its box, and the centre line a person reads it on. */
interface Box {
  readonly top: number
  readonly bottom: number
  readonly width: number
  readonly height: number
  readonly centre: number
}

/** What one project's header measures: its lines, its controls, and where a finger's overlay reaches. */
export interface Measured {
  readonly head: Box
  readonly line: Box
  readonly chevron: Box
  readonly name: Box
  readonly counts: Box
  readonly actions: Box
  readonly chevronFinger: { readonly position: string; readonly top: string; readonly bottom: string }
  readonly nameFinger: { readonly position: string; readonly top: string; readonly bottom: string }
  /** The name draws less than it holds, so its tip and a press have something to show. */
  readonly nameCut: boolean
}

/** What one project's header measures, read in the page as a person sees it. */
export const headerOf = (page: Page, project: string) =>
  page.evaluate((path): Measured => {
    const section = document.querySelector(`[data-project="${path}"]`)
    if (section === null) throw new Error(`the board draws no project ${path}`)
    const find = (selector: string) => {
      const found = section.querySelector(selector)
      if (found === null) throw new Error(`the header of ${path} draws no ${selector}`)
      return found
    }
    const box = (element: Element): Box => {
      const rect = element.getBoundingClientRect()
      return { top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height, centre: rect.top + rect.height / 2 }
    }
    const finger = (element: Element) => {
      const after = getComputedStyle(element, '::after')
      return { position: after.position, top: after.top, bottom: after.bottom }
    }
    const name = find('h2')
    return {
      head: box(section.querySelector(':scope > div') ?? section),
      line: box(find(':scope > div > div')),
      chevron: box(find('[data-action="toggle-project"]')),
      name: box(name),
      counts: box(find('[data-project-counts]')),
      actions: box(find('[data-action="auto-land"]').parentElement ?? find('[data-action="auto-land"]')),
      chevronFinger: finger(find('[data-action="toggle-project"]')),
      nameFinger: finger(name),
      nameCut: name.scrollWidth > name.clientWidth + 1,
    }
  }, project)

/** A finger's reach of `part`: its own height plus what its overlay adds above and below. */
const reach = (part: Box, finger: Measured['chevronFinger']) => part.height + 2 * Math.abs(Number.parseFloat(finger.top))

/** The row gap a phone puts between the name's line and the counts: `rowGap: 0.5`, the design's 4 px. */
const phoneRowGap = 4

/** The gap from those counts to the project's controls: the header's own `gap: 1`, the design's 8 px. */
const headerGap = 8

/** A header no taller than the reviewed one, on the same content: the reviewed block held the chevron, the name and the
 * counts a phone row gap apart, was at least 44 px tall, and stood the header's gap above the controls. */
const reviewedHeight = (measured: Measured) => Math.max(44, measured.line.height + phoneRowGap + measured.counts.height) + headerGap + measured.actions.height

/** The three promises above, on one measured header: a mismatch names the project it read. */
export const assertHeader = (where: string, measured: Measured) => {
  assert.isBelow(Math.abs(measured.chevron.centre - measured.name.centre), 1.001, `${where}: the chevron and the name share one centre line`)
  for (const [part, box, finger] of [
    ['chevron', measured.chevron, measured.chevronFinger],
    ['name', measured.name, measured.nameFinger],
  ] as const) {
    assert.isAtMost(box.height, 24.01, `${where}: the ${part} is as tall as what it draws, not 44 px of layout`)
    assert.strictEqual(finger.position, 'absolute', `${where}: the ${part} reaches a finger through an overlay`)
    // The browser hands a computed inset back rounded to whole pixels, so a 44 px reach reads a hair under: 0.1 px of slack.
    assert.isAtLeast(reach(box, finger), 43.9, `${where}: the ${part}'s overlay is a finger's 44 px tall`)
  }
  assert.isAtMost(measured.counts.top - measured.line.bottom, phoneRowGap + 0.01, `${where}: the counts sit directly under the name's line`)
  assert.isAtMost(measured.head.height, reviewedHeight(measured) + 0.01, `${where}: the header is no taller than the reviewed one`)
}
