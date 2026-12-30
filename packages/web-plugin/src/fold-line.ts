import type { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { classes } from './design.ts'
import { iconMasks } from './icons.ts'

/**
 * The line that folds a block (a "3 more files" list, a check's output): a chevron and a label in one row a person
 * presses. The chevron turns a quarter when its `details` opens. A 44 px target on a phone and a touch screen; the
 * browser's own triangle is hidden so the chevron is the only mark. Pair it with a `details` element, so the browser
 * keeps the open state and the keyboard.
 */
const styles = {
  summary: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 0.75,
    minHeight: 'control-sm',
    paddingBlock: 0.25,
    paddingInline: 0.5,
    fontSize: 'sm',
    color: 'fg-muted',
    cursor: 'pointer',
    listStyle: 'none',
    '&::-webkit-details-marker': { display: 'none' },
    _hover: { color: 'fg' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '2px' },
    phone: { minHeight: 'tap' },
    touch: { minHeight: 'tap' },
  }),
  chevron: css.class({
    width: '12px',
    height: '12px',
    flex: 'none',
    color: 'fg-subtle',
    transitionProperty: 'transform',
    transitionDuration: 'fast',
    '[open] > summary > &': { transform: 'rotate(90deg)' },
  }),
}

/** The `summary` of a `details` element: `foldLine(h, '3 more files')` inside `h.details.children(...)`. */
export const foldLine = <Msg>(h: Html.H<Msg>, label: string) =>
  h.summary.class(styles.summary).children(h.span.attr('aria-hidden', 'true').class(classes(iconMasks.chevron, styles.chevron)), h.span.children(label))
