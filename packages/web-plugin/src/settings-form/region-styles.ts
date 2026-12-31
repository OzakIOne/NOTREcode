import { css } from '@notrecode/design/css'

/**
 * Settings › General › Page regions drawn as cards (r85 forms round): one card per region, the region's own name as the
 * title and its technical id as a caption, the items split into Shown (in the order the region draws them) and
 * Available, each under the name its plugin declared. Borrowed from the operating systems' quick-settings editor
 * (iOS Control Center's Included / More Controls, Android's available tiles) and VS Code's status bar menu: names and
 * a toggle or +/- instead of token lists of ids, drag for a mouse and a button for a finger or a keyboard.
 */

export const styles = {
  cards: css.class({ display: 'flex', flexDirection: 'column', gap: 1.25, margin: 0, padding: 0, borderWidth: '0' }),
  card: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.75,
    paddingBlock: 1,
    paddingInline: 1.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    listStyle: 'none',
  }),
  cardHead: css.class({ display: 'flex', alignItems: 'baseline', gap: 1.5, flexWrap: 'wrap' }),
  title: css.class({ margin: 0, fontSize: 'md', fontWeight: 'medium' }),
  caption: css.class({ color: 'fg-subtle', fontSize: 'xs', fontFamily: 'mono' }),
  zone: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25 }),
  zoneLabel: css.class({ margin: 0, color: 'fg-muted', fontSize: 'xs' }),
  list: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, margin: 0, padding: 0, listStyle: 'none' }),
  row: css.class({
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr) auto',
    alignItems: 'center',
    columnGap: 1,
    minHeight: 'control-md',
    paddingBlock: 0.25,
    paddingInline: 0.5,
    borderRadius: 'sm',
    fontVariantNumeric: 'tabular-nums',
    phone: { minHeight: 'tap' },
  }),
  icon: css.class({ display: 'inline-flex', width: '16px', height: '16px', color: 'fg-muted' }),
  places: css.class({ display: 'block', whiteSpace: 'normal', color: 'fg-subtle', fontSize: 'xs' }),
  name: css.class({ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 'sm' }),
  /** The plugin that made the item, or the raw id while it is how the item is known: quiet, after the name. */
  plugin: css.class({ color: 'fg-subtle', fontSize: 'xs', marginInlineStart: '6px' }),
  grip: css.class({
    color: 'fg-subtle',
    cursor: 'grab',
    userSelect: 'none',
    border: 0,
    padding: 0,
    backgroundColor: 'transparent',
    fontSize: 'sm',
    phone: { minHeight: 'tap' },
  }),
  action: css.class({
    border: 0,
    minHeight: 'control-sm',
    paddingBlock: 0.25,
    paddingInline: 0.75,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'accent-ink',
    font: 'inherit',
    fontSize: 'sm',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    phone: { minHeight: 'tap', paddingInline: 1 },
  }),
  missing: css.class({ color: 'fg-subtle', fontSize: 'xs' }),
}
