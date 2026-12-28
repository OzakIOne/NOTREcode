import { SearchPin } from '@notrecode/runtime-contracts/search-pin'
import { UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Dialog } from '@effect/ui-kit'
import { Match, Schema } from 'effect'
import { css } from '@notrecode/design/css'
import { HintActions } from '@notrecode/web-plugin/hint-actions'
import { PaletteCommand } from '@notrecode/web-plugin/palette-command'
import type { makeLayoutView } from '@notrecode/docklayout/ui/view'
import { Rails } from '@notrecode/runtime-contracts/layout'
import { PaletteContext, PaletteState } from '../views/palette.ts'
import { PaletteChild } from './children.ts'
import { makeSearchTiles, SearchTilesProps, tileSheetOpenIn } from './search-tiles.ts'
import { LayoutMessage } from './shell-model.ts'
import type { ShellBodyRequirements } from './shell-layout.ts'

/**
 * The phone's Search screen (`web.searchOpensIn: 'screen'`): one screen in the work area above the phone's bar, as
 * Slack's and Linear's search screens put the field under the thumb and leave the bar reachable. With an empty field it
 * shows the rail's views as tiles, drawn by docklayout's own `phone-more` part, in one scrolling list, with
 * category chips by the field that follow the scroll and scroll their group to the top when tapped; a typed field hands
 * over to the existing palette body (`screen: true`), which replaces the tiles with its results. For one hand, those
 * grow up from the field: the best one is a large card right over the scope chips. Its own chunk, loaded on the first
 * open like the palette body.
 */

const SearchScreenProps = Schema.Struct({
  tiles: SearchTilesProps,
  /** The palette's seed: opening the screen reseeds its body as the palette sheet does. */
  palette: PaletteState,
  context: PaletteContext,
  needsReload: Schema.Boolean,
})
type SearchScreenProps = typeof SearchScreenProps.Type

const SearchScreenMessage = UiSchema.TaggedEnum({
  Closed: {},
  PaletteRan: { command: PaletteCommand },
  PalettePreviewed: { command: PaletteCommand },
  PaletteUnpreviewed: { command: PaletteCommand },
  PaletteRowPinned: { pin: SearchPin, pinned: Schema.Boolean },
  PalettePinned: { kind: Schema.String, pinned: Schema.Boolean },
  LayoutMessage: { message: LayoutMessage },
})
type SearchScreenMessage = typeof SearchScreenMessage.Type

const SearchScreenEvents = UiSchema.TaggedEnum({
  Ran: { command: PaletteCommand },
  Closed: {},
  Previewed: { command: PaletteCommand },
  Unpreviewed: { command: PaletteCommand },
  RowPinned: { pin: SearchPin, pinned: Schema.Boolean },
  Layout: { message: LayoutMessage },
})

const styles = {
  // The screen lies over the work area's grid row, out of the flow: in it, the work area would move to a row of its own.
  // Its box is that grid area, so the phone's bar keeps its row and stays pressable. The kit draws an in-place dialog
  // with `position: static` on the element, so the box is this one and the dialog fills it.
  host: css.class({
    position: 'absolute',
    inset: 0,
    gridRow: '1 / 2',
    gridColumn: '1 / 2',
    display: 'flex',
    flexDirection: 'column',
    // Over a page's own sticky parts (a list's search, a composer), under the corner button's fan.
    zIndex: 10,
    // Over an open thread the folding bar draws 24 px above its own row (`phone-nav.ts`, `data-phone-bar-over`): the
    // screen ends where the open bar starts, and takes the room back while the bar is folded or aside for the keyboard.
    'body:has(#phone-nav[data-phone-bar-over]:not([data-hidden])):not(:has(#search-screen :is(textarea, input:not([type="checkbox"], [type="radio"]), [contenteditable]:not([contenteditable="false"])):focus)) &':
      { bottom: '24px' },
  }),
  frame: css.class({
    flex: 1,
    display: 'flex',
    flexDirection: 'column',
    minWidth: 0,
    minHeight: 0,
  }),
  screen: css.class({
    display: 'flex',
    flexDirection: 'column',
    flex: 1,
    width: '100%',
    height: '100%',
    minWidth: 0,
    minHeight: 0,
    overflow: 'hidden',
    backgroundColor: 'bg',
    color: 'fg',
  }),
  inner: css.class({ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, minWidth: 0 }),
  loading: css.class({ margin: 0, padding: 2, color: 'fg-muted', fontSize: 'sm' }),
}

const SearchScreenDef = Html.component({
  name: 'SearchScreen',
  props: SearchScreenProps,
  model: Schema.Null,
  message: SearchScreenMessage,
  events: SearchScreenEvents,
})

/**
 * Builds the lazy Search screen over the shell's own layout view: the tiles are docklayout's `phone-more` part, drawn
 * with the same kinds and titles the phone's More sheet uses, and the palette body is the palette's own child.
 */
export const makeSearchScreen = (inputs: { readonly layoutView: ReturnType<typeof makeLayoutView<ShellBodyRequirements>> }) => {
  const SearchTiles = makeSearchTiles(inputs)
  return SearchScreenDef.make({
    init: () => null,
    update: {
      Closed: $ => $.emit(SearchScreenEvents.Closed()),
      PaletteRan: ($, { command }) => $.emit(SearchScreenEvents.Ran({ command })),
      PalettePreviewed: ($, { command }) => $.emit(SearchScreenEvents.Previewed({ command })),
      PaletteUnpreviewed: ($, { command }) => $.emit(SearchScreenEvents.Unpreviewed({ command })),
      PaletteRowPinned: ($, { pin, pinned }) => $.emit(SearchScreenEvents.RowPinned({ pin, pinned })),
      PalettePinned: ($, { kind, pinned }) => $.emit(SearchScreenEvents.Layout({ message: LayoutMessage.PinnedView({ kind, pinned }) })),
      LayoutMessage: ($, { message }) =>
        message._tag === 'OpenedPanel' || message._tag === 'ActivatedTab'
          ? $.emit(SearchScreenEvents.Layout({ message })).emit(SearchScreenEvents.Closed())
          : $.emit(SearchScreenEvents.Layout({ message })),
    },
    view: h => {
      const props = h.props
      const pinnedKinds = [...new Set(Object.values(props.tiles.panels.layout.panels).map(panel => panel.kind))].filter(
        kind => Rails.pinnedPanel(props.tiles.panels.layout, kind) !== undefined,
      )
      const tileSheetOpen = tileSheetOpenIn(props.tiles.panels)
      const tiles = SearchTiles(h, {
        key: 'search-tiles',
        props: { ...props.tiles, chipsBelow: true },
        onEmit: event =>
          Match.valueTags(event, {
            Layout: event => SearchScreenMessage.LayoutMessage({ message: event.message }),
            Closed: () => SearchScreenMessage.Closed(),
          }),
      })
      return Dialog(h, {
        key: 'search-screen-dialog',
        props: {
          open: true,
          id: 'search-screen-frame',
          triggerId: 'phone-nav-search',
          modal: false,
          topLayer: false,
          disablePointerDismissal: true,
        },
        onEmit: {
          RequestedOpen: () => undefined,
          RequestedClose: () => SearchScreenMessage.Closed(),
          Settled: () => undefined,
        },
        view: dialog =>
          h.div
            .class(styles.host)
            .attr('data-search-screen', '')
            .children(
              dialog.portal(h.dialog.class(styles.frame).attr('role', 'presentation'))?.children(
                dialog
                  .popup(h.div.class(styles.screen).attr('role', 'dialog').attr('aria-label', 'Search').attr('tabindex', '-1').attr('autofocus', ''))
                  .children(
                    h.div
                      .class(styles.inner)
                      .attr('id', 'search-screen')
                      .children(
                        PaletteChild(h, {
                          key: `search-screen:${props.palette.revision}`,
                          props: {
                            query: props.palette.query,
                            tool: props.palette.tool,
                            error: props.palette.error,
                            context: props.context,
                            object: props.palette.object,
                            objectOnly: props.palette.objectOnly,
                            sheet: false,
                            screen: true,
                            needsReload: props.needsReload,
                            capture: props.palette.capture,
                            pinnedKinds,
                            tileSheetOpen,
                          },
                          slots: { tiles },
                          onEmit: event =>
                            Match.valueTags(event, {
                              Ran: event => SearchScreenMessage.PaletteRan({ command: event.command }),
                              Closed: () => SearchScreenMessage.Closed(),
                              Previewed: event => SearchScreenMessage.PalettePreviewed({ command: event.command }),
                              Unpreviewed: event => SearchScreenMessage.PaletteUnpreviewed({ command: event.command }),
                              RowPinned: event => SearchScreenMessage.PaletteRowPinned({ pin: event.pin, pinned: event.pinned }),
                              Pinned: event => SearchScreenMessage.PalettePinned({ kind: event.kind, pinned: event.pinned }),
                            }),
                          fallback: result =>
                            result._tag === 'Failure'
                              ? h.p.attr('role', 'status').class(styles.loading).children('The search screen could not load. ', HintActions.retry(h))
                              : h.div
                                  .attr('id', 'palette-body-loading')
                                  .attr('aria-busy', 'true')
                                  .attr('aria-label', 'Loading the search')
                                  .class(styles.loading)
                                  .children('Loading…'),
                        }),
                      ),
                  ),
              ),
            ),
      })
    },
  })
}
