// @vitest-environment happy-dom
import { Select, SelectEvents } from '@effect/ui-kit'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { SelectField, SelectFieldEvents } from '@maocode/web-plugin/select-field'
import { Effect } from 'effect'

/** The page's one select (owner round 3: no native select): ui-kit's Select with its own open state and one event. */
describe('the select field', () => {
  it.effect('names its trigger like the native select it replaces, opens, and reports a pick', () =>
    Effect.gen(function* () {
      const options = [
        { value: 'recent', label: 'Newest' },
        { value: 'title', label: 'Title' },
      ]
      const s = yield* HtmlScene.make(SelectField, { id: 'thread-sort', label: 'Sort threads', value: 'recent', options })
      s.expect(Locator.attr('id', 'thread-sort')).toHaveAttribute('aria-label', 'Sort threads')
      s.expect(Locator.attr('id', 'thread-sort')).toHaveText('Newest')
      s.childEmit(Select, 'select', SelectEvents.RequestedOpen({ reason: 'trigger-press' }))
      s.expect(Locator.attr('data-value', 'title')).toExist()
      s.childEmit(Select, 'select', SelectEvents.Picked({ value: 'title', reason: 'item-press' })).emitted(SelectFieldEvents.Changed({ value: 'title' }))
    }),
  )
})
