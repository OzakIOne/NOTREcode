import { Component, type View } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import { documentColumnFallback, pageColumnOf, type PageColumn } from '@maocode/web-plugin/document-column'
import { panelClasses } from '@maocode/web-plugin/panel'
import { css } from '../design/css.ts'

/**
 * A panel's page as the shell draws it (golden rule 16): the kind declares how wide its page is (`PanelKind.pageColumn`,
 * `page` unless it says otherwise), and the shell wraps the view in that column and draws the one width handle beside it.
 * A view that brings a page of its own (its root carries `documentColumnClass`) keeps it — the handle paints that
 * column first — and a kind that declares `false` fills its pane: no column, no handle (a terminal, a browser).
 */
const DocumentColumnChild = Component.lazy('DocumentColumn', () => import('../views/column-handle-component.ts').then(module => module.DocumentColumn))

/** What the shell reads off a panel kind to draw its page: `PanelKind.pageColumn`. */
interface PageKind {
  readonly pageColumn?: PageColumn | false | undefined
}

const fallbackClass = (column: PageColumn) => (column === 'lane' ? panelClasses.columnLane : panelClasses.column)

/** The pane's height passes through the page's wrappers, so a view that fills its pane (`height: 100%`) still can. */
const paneHeight = css.class({ height: '100%' })

const PageColumnView = <M, R>(h: Html.H<M>, options: PagePanelOptions<M, R>) => {
  const column = pageColumnOf(options.kind ?? {})
  if (column === null) return h.div.class(paneHeight).children(...options.children)
  return h.div
    .class(`${fallbackClass(column)} ${paneHeight}`)
    .attr(documentColumnFallback, '')
    .children(...options.children)
}

interface PagePanelOptions<M, R> {
  /** The panel instance (its layout id): the handle keys this panel's own width by it (plugin rule 7). */
  readonly panel: string
  /** The panel kind's id, which `web.documentWidth` and the address bar name. */
  readonly kindId: string
  readonly kind: PageKind | undefined
  readonly children: ReadonlyArray<View.Content<M, R> | string | null>
}

export const PanelPage = <M, R>(h: Html.H<M>, options: PagePanelOptions<M, R>) => {
  if (pageColumnOf(options.kind ?? {}) === null) return h.div.class(paneHeight).children(...options.children)
  return h.div
    .class(paneHeight)
    .children(
      PageColumnView(h, options),
      DocumentColumnChild(h, { key: `document-column:${options.panel}`, props: { panel: options.panel, kind: options.kindId } }),
    )
}
