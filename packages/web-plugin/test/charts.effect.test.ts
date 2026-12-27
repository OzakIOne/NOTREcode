import { UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { DotMatrix, DotPlot, DotStrip } from '../src/charts.ts'

const Charts = Html.component({ name: 'ChartSample', model: Schema.Null, message: UiSchema.TaggedEnum({ Started: {} }) }).make({
  init: $ => $.set(null),
  update: { Started: $ => $ },
  view: h =>
    h.section.children(
      DotMatrix(h, { title: 'Complete', value: 1001, total: 1001 }),
      DotMatrix(h, { title: 'Empty', value: 2, total: 0 }),
      DotStrip(h, { title: 'Days', unit: 'day', states: ['failed', ...Array.from({ length: 39 }, () => 'passed' as const), 'pending'] }),
      DotPlot(h, { title: 'Rates', values: Array.from({ length: 30 }, (_, i) => ({ label: String(i), value: i - 4 })) }),
    ),
})
describe('Shared dot charts', () => {
  it.effect('bounds marks, includes the final partial unit and omits the oldest day', () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(Charts, {})
      scene.expect(Locator.attr('aria-label')).toHaveCount(4)
      scene.expect(Locator.attr('aria-hidden', 'true')).toHaveCount(4)
      scene.expect(Locator.attr('aria-label', 'Empty — No observations')).toExist()
      scene.expect(Locator.tag('circle')).toHaveCount(91 + 40 + 8)
      scene.expect(Locator.attr('fill', 'none')).toHaveCount(1)
      scene.expect(Locator.attr('aria-label', 'Days — Last 40 days · one dot per day · 39 passed, 0 failed, 1 pending')).toExist()
      scene.expect(Locator.tag('section')).toHaveText(/scale -4 to 3 · showing 8 of 30/u)
    }),
  )
})
