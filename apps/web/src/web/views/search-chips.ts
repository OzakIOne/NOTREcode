import { css } from '@notrecode/design/css'

/**
 * The one row of filter chips of Search: the categories over its tiles and the scopes of its typed results. `Above` is a
 * wide page's row over the list; `Below` is the phone's, between the list and the field, where the thumb is: its
 * hairline and the current chip's mark move to the edge that touches the list.
 */
export const searchChips = {
  row: css.class({
    display: 'flex',
    flex: 'none',
    alignItems: 'stretch',
    gap: 2.5,
    boxSizing: 'border-box',
    width: '100%',
    maxWidth: '100%',
    paddingInline: 2,
    overflowX: 'auto',
    overflowY: 'hidden',
    overscrollBehaviorX: 'contain',
  }),
  rowAbove: css.class({ borderBottomWidth: '1px', borderBottomStyle: 'solid', borderBottomColor: 'border' }),
  rowBelow: css.class({ borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' }),
  chip: css.class({
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: '44px',
    minHeight: '44px',
    padding: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'base',
    fontWeight: 'medium',
    whiteSpace: 'nowrap',
    cursor: 'pointer',
    touchAction: 'manipulation',
    '&:is([aria-current="true"], [aria-pressed="true"])': { color: 'fg' },
    _hover: { color: 'fg' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '-2px' },
  }),
  chipAbove: css.class({
    borderBottomWidth: '2px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'transparent',
    '&[aria-current="true"]': { borderBottomColor: 'fg' },
  }),
  chipBelow: css.class({
    borderTopWidth: '2px',
    borderTopStyle: 'solid',
    borderTopColor: 'transparent',
    '&:is([aria-current="true"], [aria-pressed="true"])': { borderTopColor: 'fg' },
  }),
}
