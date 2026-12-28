import { Mount, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Effect, Queue, Schema, Stream } from 'effect'
import { css } from '@notrecode/design/css'
import { classes } from '@notrecode/web-plugin/design'
import type { makeLayoutView } from '@notrecode/docklayout/ui/view'
import { RailFolderIcons } from './rail-folder-icons.ts'
import { LayoutMessage, LayoutModel } from './shell-model.ts'
import type { ShellBodyRequirements } from './shell-layout.ts'
import { searchChips } from '../views/search-chips.ts'

/**
 * Search's grid of views (`web.searchOpensIn: 'screen'`), shown while its field is empty: docklayout's own tiles in one
 * scrolling list, with category chips that follow the scroll and scroll their group to the top when pressed. The phone's
 * Search screen and a wide page's palette both hand it to the palette body as its `tiles` slot; the chips stand over the
 * list on a wide page and under it, by the field and the thumb, on a phone (`chipsBelow`).
 */

const Badge = Schema.Struct({ count: Schema.Int, tone: Schema.Literals(['accent', 'danger', 'success']) })

export const SearchTilesProps = Schema.Struct({
  /** The layout's model: the tiles, the panel titles and the open tile sheet it carries. */
  panels: LayoutModel,
  /** The rail's tile groups (`railTileCategories`), in their one declared order. */
  categories: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String })),
  pluginsLoaded: Schema.Boolean,
  registryHeld: Schema.Boolean,
  focusedThreadId: Schema.String,
  newTab: Schema.Boolean,
  /** Each kind's count pill, for the tiles that show one. */
  badges: Schema.Record(Schema.String, Badge),
  /** Each panel's live title, for the tiles that show one. */
  titles: Schema.Record(Schema.String, Schema.String),
  chipsBelow: Schema.optionalKey(Schema.Boolean),
})

/** A tile's own sheet is open: Escape is that sheet's first. */
export const tileSheetOpenIn = (panels: LayoutModel) => panels.menu?.startsWith('tile:') === true

const SearchTilesModel = Schema.Struct({
  /** The group in view, whose chip is current (`aria-current="true"`). */
  current: Schema.String,
  /** The tile groups the layout drew, in their order: only these get a chip. */
  groups: Schema.Array(Schema.String),
  /** The group a tapped chip asked to scroll to, with the tap's count so tapping it twice scrolls twice. */
  scrollTo: Schema.String,
  tick: Schema.Number,
})

const SearchTilesMessage = UiSchema.TaggedEnum({
  CategoryTapped: { category: Schema.String },
  Scrolled: { current: Schema.String, groups: Schema.Array(Schema.String) },
  Pressed: { message: LayoutMessage },
  Closed: {},
})

const SearchTilesEvents = UiSchema.TaggedEnum({
  Layout: { message: LayoutMessage },
  Closed: {},
})

interface ScrollReport {
  readonly current: string
  readonly groups: ReadonlyArray<string>
}

/**
 * Follows the tile list's scroll: reports the groups drawn and the one in view, and scrolls the group a tapped chip
 * names to the top. A scroll listener plus a mutation observer, never a timer; a reduced-motion preference jumps.
 */
const SearchScroll = Mount.makeStream('SearchScroll', { args: { scrollTo: Schema.String, tick: Schema.Number } }, (node: HTMLElement, _args, changes) =>
  Stream.mergeEffect(
    Stream.callback<ScrollReport>(queue =>
      Effect.gen(function* () {
        while (!node.isConnected) yield* Effect.yieldNow
        const groupsOf = () => [...node.querySelectorAll<HTMLElement>('[data-wb-tile-group]')]
        const read = () => {
          const elements = groupsOf()
          const groups = elements.flatMap(group => {
            const id = group.getAttribute('data-wb-tile-group')
            return id === null || id === '' ? [] : [id]
          })
          const line = node.scrollTop + 4
          let current = groups[0] ?? ''
          let matchedTop = Number.NEGATIVE_INFINITY
          for (const group of elements) {
            const id = group.getAttribute('data-wb-tile-group')
            if (id === null || id === '') continue
            if (group.offsetTop <= line && (matchedTop === Number.NEGATIVE_INFINITY || group.offsetTop > matchedTop)) {
              current = id
              matchedTop = group.offsetTop
            }
          }
          const maxTop = node.scrollHeight - node.clientHeight
          if (maxTop > 0 && node.scrollTop >= maxTop - 2) {
            const last = elements.at(-1)?.getAttribute('data-wb-tile-group')
            if (last !== null && last !== undefined && last !== '') current = last
          }
          Queue.offerUnsafe(queue, { current, groups })
        }
        const observer = new MutationObserver(read)
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            node.addEventListener('scroll', read, { passive: true })
            observer.observe(node, { childList: true, subtree: true })
            read()
          }),
          () =>
            Effect.sync(() => {
              node.removeEventListener('scroll', read)
              observer.disconnect()
            }),
        )
        return yield* Effect.never
      }),
    ),
    Stream.runForEach(changes, ({ scrollTo }) =>
      Effect.sync(() => {
        if (scrollTo === '') return
        const target = [...node.querySelectorAll<HTMLElement>('[data-wb-tile-group]')].find(group => group.getAttribute('data-wb-tile-group') === scrollTo)
        if (target === undefined) return
        const reduce = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
        const behavior: ScrollBehavior = reduce ? 'auto' : 'smooth'
        const top = target.offsetTop
        if (typeof node.scrollTo === 'function') node.scrollTo({ top, behavior })
        else node.scrollTop = top
      }),
    ),
  ),
)

const styles = {
  tilesSlot: css.class({ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, minWidth: 0 }),
  tileScroll: css.class({
    position: 'relative',
    flex: 1,
    minHeight: 0,
    minWidth: 0,
    overflowY: 'auto',
    overflowX: 'hidden',
    overscrollBehavior: 'contain',
    paddingBottom: 2,
    // The last row fades over 16 px into the ground above the search field instead of being cut.
    maskImage: 'linear-gradient(to bottom, black calc(100% - 16px), transparent)',
  }),
}

const sameGroups = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) =>
  left.length === right.length && left.every((group, index) => group === right[index])

const SearchTilesDef = Html.component({
  name: 'SearchTiles',
  props: SearchTilesProps,
  model: SearchTilesModel,
  message: SearchTilesMessage,
  events: SearchTilesEvents,
})

/** The grid over the shell's own layout view: the same kinds, titles and counts the phone's More sheet uses. */
export const makeSearchTiles = (inputs: { readonly layoutView: ReturnType<typeof makeLayoutView<ShellBodyRequirements>> }) =>
  SearchTilesDef.make({
    init: () => ({ current: '', groups: [], scrollTo: '', tick: 0 }),
    update: {
      CategoryTapped: ($, { category }) => $.evolve({ scrollTo: category, tick: $.model.tick + 1 }),
      Scrolled: ($, { current, groups }) => (current === $.model.current && sameGroups(groups, $.model.groups) ? $ : $.evolve({ current, groups })),
      Pressed: ($, { message }) => $.emit(SearchTilesEvents.Layout({ message })),
      Closed: $ => $.emit(SearchTilesEvents.Closed()),
    },
    view: (h, model) => {
      const props = h.props
      const tileSheetOpen = tileSheetOpenIn(props.panels)
      const chips = props.categories.filter(entry => model.groups.includes(entry.id))
      const below = props.chipsBelow === true
      const chipRow =
        chips.length > 0 &&
        h.div
          .class(classes(searchChips.row, below ? searchChips.rowBelow : searchChips.rowAbove))
          .attr('role', 'group')
          .attr('aria-label', 'Categories')
          .children(
            ...chips.map(entry =>
              h.button
                .key(entry.id)
                .attr('type', 'button')
                .attr('data-search-category', entry.id)
                .attr('aria-current', model.current === entry.id ? 'true' : undefined)
                .class(classes(searchChips.chip, below ? searchChips.chipBelow : searchChips.chipAbove))
                .on('click', SearchTilesMessage.CategoryTapped({ category: entry.id }))
                .children(entry.label),
            ),
          )
      const tileList = h.div
        .class(styles.tileScroll)
        .attr('data-search-tiles-scroll', '')
        .onMount(
          SearchScroll({ scrollTo: model.scrollTo, tick: model.tick }).pipe(
            Mount.map(report => SearchTilesMessage.Scrolled({ current: report.current, groups: [...report.groups] })),
          ),
        )
        .children(
          inputs.layoutView(h, props.panels, {
            part: 'phone-more',
            wrap: message => SearchTilesMessage.Pressed({ message }),
            tiles: { search: false },
            registryReady: props.pluginsLoaded,
            registryHeld: props.registryHeld,
            panelTitle: panel => props.titles[panel.id],
            badge: panel => props.badges[panel.kind],
            folderIcons: RailFolderIcons.all,
            newTab: props.newTab,
            focusedThreadId: props.focusedThreadId,
          }),
        )
      return (
        h.div
          .class(styles.tilesSlot)
          .attr('data-search-tiles', '')
          // The tile's own sheet answers Escape first; anywhere else on the tiles, Escape closes the screen.
          .on(
            'keydown',
            ({ key }) =>
              key !== 'Escape'
                ? undefined
                : tileSheetOpen
                  ? SearchTilesMessage.Pressed({ message: LayoutMessage.ToggledMenu({ menu: null }) })
                  : SearchTilesMessage.Closed(),
            {
              preventDefault: true,
            },
          )
          .children(...(below ? [tileList, chipRow] : [chipRow, tileList]))
      )
    },
  })
