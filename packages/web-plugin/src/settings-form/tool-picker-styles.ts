import { css } from '@notrecode/design/css'

/**
 * The tool surface's picks (`mcp.surface.core`, `flatClients`), as Linear's and GitHub's label pickers do it: the words
 * a list already holds as chips in their order, then every word the installation knows, one click away, each with the
 * line that says what it is. A word nobody knows is typed once, offered as its own row (r85 forms round).
 */
export const styles = {
  wrap: css.class({ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }),
  chips: css.class({ display: 'flex', flexWrap: 'wrap', gap: 0.5, margin: 0, padding: 0, listStyle: 'none' }),
  chip: css.class({
    display: 'flex',
    width: '100%',
    alignItems: 'center',
    gap: 0.5,
    paddingBlock: 0.25,
    paddingInline: 0.75,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
    backgroundColor: 'bg-raised',
    fontSize: 'sm',
    // Two parts that are never broken inside: the name takes the room left and wraps there; the id is one token (a
    // phone wrapped `messages.send` over three lines when the whole chip wrapped as one string).
    flexWrap: 'wrap',
    minWidth: 0,
  }),
  chipName: css.class({ flex: '1 1 auto', minWidth: 0, overflowWrap: 'break-word' }),
  current: css.class({ color: 'fg', flexShrink: 0 }),
  /** `tools.*`: a pattern rather than one tool, said quietly after the word. */
  pattern: css.class({ color: 'fg-subtle', fontSize: 'xs' }),
  remove: css.class({
    border: 0,
    padding: 0,
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    cursor: 'pointer',
    _hover: { color: 'fg' },
    phone: { minWidth: 'tap', minHeight: 'tap' },
  }),
  /** The unpicked choices, folded to their counted line until a person opens them (a registry is hundreds of rows). */
  choices: css.class({ minWidth: 0 }),
  choicesSummary: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    minHeight: 'control-md',
    paddingInline: 0.5,
    borderRadius: 'sm',
    color: 'accent',
    fontSize: 'sm',
    cursor: 'pointer',
    _hover: { textDecoration: 'underline' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
    phone: { minHeight: 'tap' },
  }),
  /** The choices not picked yet: one row each, its id and what it is, added on click. */
  rest: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, margin: 0, padding: 0, listStyle: 'none' }),
  pick: css.class({
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr) auto',
    alignItems: 'baseline',
    columnGap: 1,
    width: '100%',
    paddingBlock: 0.25,
    paddingInline: 0.5,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    phone: { minHeight: 'tap' },
  }),
  pickId: css.class({ fontFamily: 'mono', fontSize: 'xs', color: 'fg-muted', overflowWrap: 'break-word' }),
  /** A narrow screen (a phone, a compact pane) puts the id under the name instead of beside it, where it has room whole. */
  pickStacked: css.class({
    wide: { paneCompact: { gridTemplateColumns: 'minmax(0, 1fr)' } },
    phone: { gridTemplateColumns: 'minmax(0, 1fr)', minHeight: 'tap' },
  }),
  custom: css.class({ color: 'accent-ink' }),
  empty: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
  add: css.class({
    boxSizing: 'border-box',
    width: '100%',
    minHeight: 'control-md',
    paddingBlock: 0.5,
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'inherit',
    fontSize: 'md',
    _focus: { borderColor: 'border-strong' },
    phone: { minHeight: 'tap' },
  }),
  summary: css.class({ margin: 0, fontSize: 'sm', color: 'fg-muted' }),
  count: css.class({ fontVariantNumeric: 'tabular-nums' }),
}
