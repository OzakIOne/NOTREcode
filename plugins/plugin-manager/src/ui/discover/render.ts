import type { View } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import type { ViewChild, ViewElement } from './view.ts'

/**
 * The shared catalog view tree (`./view.ts`) drawn as Effect UI: cards, a detail page's sections, a
 * guided-step list and a notice were written DOM-free so the docs site and this panel both read them; the panel maps
 * that same tree here instead of writing a second presentation of the catalog. A string child is always text, so catalog
 * prose never becomes markup (`view.ts` has no markup entry point either).
 */

/** One tree node as an Effect UI input: an element of the same tag, class and attributes, with its children rendered. */
export const render = <Msg>(h: Html.H<Msg>, child: ViewChild): View.Input<Msg> => (typeof child === 'string' ? h.text(child) : renderElement(h, child))

const renderElement = <Msg>(h: Html.H<Msg>, element: ViewElement): View.Input<Msg> => {
  const attributes = Object.entries(element.attributes ?? {}).flatMap(([name, value]) => (value === undefined ? [] : [[name, String(value)] as const]))
  const classNames = (element.className ?? '').split(' ').filter(name => name !== '')
  // `h.el` takes a tag decided at render time: its builder sets attributes and children only, so a class is one attribute.
  const built = attributes.reduce((element, [name, value]) => element.attr(name, value), h.el(element.tag))
  const classed = classNames.length === 0 ? built : built.attr('class', classNames.join(' '))
  return classed.children(...(element.children ?? []).map(child => render(h, child)))
}
