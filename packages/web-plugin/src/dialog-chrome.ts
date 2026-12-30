import type { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { buttonClasses } from './button-classes.ts'
import { iconMasks } from './icons.ts'

/**
 * One frame for every dialog and sheet a view draws itself (owner round 40: "Close button should be a ghost icon
 * button"): the layer, its backdrop, the card, the title row with a ghost × in its corner, and the footer of actions.
 * Linear's and Raycast's dialogs, at DSH's scale: 8 px corners, 20 px inside (16 on a phone, where the card is a bottom
 * sheet), a 14 px title, the palette's elevation. The page dialog (`@notrecode/ui-control/dialog`) and Settings keep their
 * own hosts and take the close button from here.
 */
export const dialogClasses = {
  /** The fixed layer: centres the card, a bottom sheet on a phone. */
  layer: css.class({
    position: 'fixed',
    inset: 0,
    zIndex: 40,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 2,
    phone: { padding: 0, alignItems: 'flex-end' },
  }),
  backdrop: css.class({ position: 'absolute', inset: 0, backgroundColor: 'backdrop' }),
  /** The card: 480 px at most, its own scroll when the form is taller than the window. */
  sheet: css.class({
    position: 'relative',
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    width: '100%',
    maxWidth: '480px',
    maxHeight: 'min(90dvh, 720px)',
    overflowY: 'auto',
    // Its own scroll stays its own: the wheel and the keys at the card's end must not move the page behind it.
    overscrollBehavior: 'contain',
    padding: 2.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'palette',
    color: 'fg',
    textAlign: 'left',
    phone: {
      maxHeight: '88dvh',
      padding: 2,
      $raw: { paddingBottom: 'calc(16px + env(safe-area-inset-bottom, 0px))' },
      borderBottomLeftRadius: 0,
      borderBottomRightRadius: 0,
      borderBottomWidth: 'none',
    },
  }),
  /** The title row: the title, then the close button pulled into the card's corner. */
  head: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, minHeight: 'control-sm' }),
  title: css.class({ margin: 0, fontSize: 'base', fontWeight: 'semibold', lineHeight: 'snug', color: 'fg' }),
  /** The footer: actions at the end, the primary last. */
  actions: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: 1 }),
  /** The ghost square the × sits in: 28 px under a pointer, 44 px where a finger presses it. */
  close: buttonClasses.iconSm,
}

/** The × glyph alone, for a close control another host draws (ui-kit Dialog's `close`, a lightbox's first focus). */
export const closeGlyph = <M>(h: Html.H<M>) => h.span.class(iconMasks.close).attr('aria-hidden', 'true')

/** The ghost icon button that closes a dialog, a sheet or a popover; its accessible name is `label`. */
export const closeButton = <M>(h: Html.H<M>, input: { readonly onPress: M; readonly label?: string }) =>
  h.button
    .attr('type', 'button')
    .attr('aria-label', input.label ?? 'Close')
    .class(dialogClasses.close)
    .on('click', input.onPress)
    .children(closeGlyph(h))
