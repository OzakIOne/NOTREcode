import type { View } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import { css } from '@maocode/design/css'
import { gripGlyph } from './grip.ts'

/**
 * One look for every panel (owner round 9, after DSH's AI accounts, Agent toolkit and Settings): a page inset from the
 * pane, a header (title, an optional count, one line under it, the panel's actions at the end), a toolbar of search and
 * segmented filters, the content as a bordered list of rows or as cards, and the four states (DESIGN.md, "Four
 * states"). Class strings, as `buttonClasses` are, so the shell's islands and every plugin's view draw the same parts.
 *
 * The attributes a view sets beside them (`data-panel-page`, `data-panel-header`) are what the shell and the tests find
 * a panel's parts by; the Settings dialog drops the page inset and the title (it draws its own) through them.
 */

const touchTarget = { minHeight: '44px', minWidth: '44px' } as const

/** The page's 16 px mask glyph, in the text role of where it sits. */
const maskBase = {
  display: 'inline-flex',
  flex: 'none',
  width: '16px',
  height: '16px',
  backgroundColor: 'currentColor',
  maskRepeat: 'no-repeat',
  maskPosition: 'center',
  maskSize: 'contain',
} as const

/** The empty state's glyphs: what kind of thing is missing, never decoration. */
export const panelIcons = {
  inbox: css.class(maskBase, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M22 12h-6l-2 3h-4l-2-3H2'/%3E%3Cpath d='M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z'/%3E%3C/svg%3E")`,
  }),
  list: css.class(maskBase, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M8 6h13'/%3E%3Cpath d='M8 12h13'/%3E%3Cpath d='M8 18h13'/%3E%3Cpath d='M3 6h.01'/%3E%3Cpath d='M3 12h.01'/%3E%3Cpath d='M3 18h.01'/%3E%3C/svg%3E")`,
  }),
  clock: css.class(maskBase, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='12' cy='12' r='9'/%3E%3Cpath d='M12 7v5l3 2'/%3E%3C/svg%3E")`,
  }),
  users: css.class(maskBase, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2'/%3E%3Ccircle cx='9' cy='7' r='4'/%3E%3Cpath d='M22 21v-2a4 4 0 0 0-3-3.87'/%3E%3Cpath d='M16 3.13a4 4 0 0 1 0 7.75'/%3E%3C/svg%3E")`,
  }),
  check: css.class(maskBase, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='12' cy='12' r='9'/%3E%3Cpath d='m8.5 12.5 2.5 2.5 5-5'/%3E%3C/svg%3E")`,
  }),
  search: css.class(maskBase, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='11' cy='11' r='7'/%3E%3Cpath d='m20 20-3.5-3.5'/%3E%3C/svg%3E")`,
  }),
  branch: css.class(maskBase, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='6' cy='6' r='2'/%3E%3Ccircle cx='6' cy='18' r='2'/%3E%3Ccircle cx='18' cy='8' r='2'/%3E%3Cpath d='M6 8v8'/%3E%3Cpath d='M18 10c0 4-6 3-11 6.5'/%3E%3C/svg%3E")`,
  }),
  bolt: css.class(maskBase, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M13 2 4 14h7l-1 8 9-12h-7z'/%3E%3C/svg%3E")`,
  }),
  box: css.class(maskBase, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M21 8 12 3 3 8v8l9 5 9-5z'/%3E%3Cpath d='m3 8 9 5 9-5'/%3E%3Cpath d='M12 13v8'/%3E%3C/svg%3E")`,
  }),
}

const segment = css.class({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 0.5,
  boxSizing: 'border-box',
  minHeight: '28px',
  paddingInline: 1.25,
  border: 0,
  borderRadius: 'md',
  backgroundColor: 'transparent',
  color: 'fg-muted',
  font: 'inherit',
  fontSize: 'sm',
  fontWeight: 'medium',
  whiteSpace: 'nowrap',
  cursor: 'pointer',
  transitionProperty: 'background-color, color',
  transitionDuration: 'fast',
  transitionTimingFunction: 'hover',
  _hover: { backgroundColor: 'bg-hover', color: 'fg' },
  '&[aria-pressed="true"], &[aria-selected="true"], &[aria-checked="true"], &[aria-current="true"]': { backgroundColor: 'bg-active', color: 'fg' },
  _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '-2px' },
  phone: { ...touchTarget, paddingInline: 1.5 },
  touch: touchTarget,
})

const badgeBase = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 0.5,
  boxSizing: 'border-box',
  maxWidth: '100%',
  height: '20px',
  paddingInline: 0.75,
  borderRadius: 'sm',
  fontSize: 'xs',
  fontWeight: 'medium',
  lineHeight: 'none',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  fontVariantNumeric: 'tabular-nums',
} as const

const pageBase = {
  boxSizing: 'border-box',
  display: 'flex',
  flexDirection: 'column',
  gap: 2.5,
  width: '100%',
  maxWidth: '1200px',
  minWidth: 0,
  marginInline: 'auto',
  paddingTop: 2,
  paddingBottom: 3,
  paddingInline: 3,
  color: 'fg',
  paneNarrow: { paddingTop: 1, paddingBottom: 2, paddingInline: 1.5, gap: 2 },
  phone: { paddingTop: 1, paddingBottom: 2, paddingInline: 1.5, gap: 2 },
} as const

export const panelClasses = {
  /** The page: the pane's inset (24, 12 narrow), the content centred past 1200 px, groups 20 apart. */
  page: css.class(pageBase),
  /** The page of a list of rows: the 880 px lane, so a status never sits a screen away from its name. */
  pageLane: css.class(pageBase, { maxWidth: '880px' }),
  /** Title block at the start, the panel's actions at the end; on a phone the actions wrap under the title. */
  // It stays at the pane's top while the content scrolls under it (owner round 13 item 10): part of the page's inset
  // above it is its own padding, so a stuck title keeps a gap to the pane's edge.
  header: css.class({
    position: 'sticky',
    top: 0,
    zIndex: 1,
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 2,
    flexWrap: 'wrap',
    minWidth: 0,
    paddingTop: 1,
    paddingBottom: 1,
    backgroundColor: 'bg',
    // A side dock paints the sidebar's surface, so a header stuck there wears it too.
    '[data-wb-dock] &': { backgroundColor: 'bg-sidebar' },
    // The drag grip shows under the pointer or the keyboard (PP1).
    _hover: { '& [data-grip]': { opacity: 1 } },
    '&:focus-within [data-grip]': { opacity: 1 },
  }),
  // The panel's drag handle (owner round 14, PP1; the shared icon since round 21): a 6-dot grip in the header's inset, out of the row's flow so the
  // title never moves. A pointer press on it starts the layout's tab drag; there is no drag-only action (the tab menu and
  // the page commands stay the keyboard path), so it is decoration and not focusable.
  grip: css.class({
    position: 'absolute',
    left: '-20px',
    top: '4px',
    display: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    width: '16px',
    height: '16px',
    color: 'fg-subtle',
    cursor: 'grab',
    _active: { cursor: 'grabbing' },
    userSelect: 'none',
    touchAction: 'none',
    opacity: 0,
    transitionProperty: 'opacity',
    transitionDuration: 'fast',
    transitionTimingFunction: 'hover',
    '[data-wb-body] &': { display: 'inline-flex' },
    paneNarrow: { left: '-10px' },
    // `!important`: the body selector above is more specific than the phone condition, and a phone draws no grip.
    phone: { display: 'none !important' },
  }),
  heading: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, minWidth: 0, flex: '1 1 320px' }),
  titleRow: css.class({ display: 'flex', alignItems: 'baseline', gap: 1, minWidth: 0 }),
  title: css.class({ margin: 0, fontSize: 'xl', fontWeight: 'semibold', lineHeight: 'snug', letterSpacing: 'display', color: 'fg', overflowWrap: 'anywhere' }),
  count: css.class({ color: 'fg-subtle', fontSize: 'sm', fontVariantNumeric: 'tabular-nums' }),
  subtitle: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', lineHeight: 'tight', maxWidth: '72ch' }),
  actions: css.class({ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, flex: 'none' }),
  /** Search and filters above the content, one row that wraps. */
  toolbar: css.class({ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, minWidth: 0 }),
  /** A labelled filter in the toolbar: a muted word, then its segmented control. */
  filter: css.class({ display: 'inline-flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.75, minWidth: 0 }),
  filterLabel: css.class({ color: 'fg-subtle', fontSize: 'sm' }),
  /** DSH's segmented control: a muted track, the picked segment raised in it. */
  segmented: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 0.25,
    padding: 0.25,
    borderRadius: 'md',
    backgroundColor: 'bg-muted',
  }),
  segment,
  search: css.class({
    boxSizing: 'border-box',
    flex: '1 1 240px',
    minWidth: 0,
    maxWidth: '420px',
    height: '32px',
    paddingInline: 1.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    _placeholder: { color: 'fg-subtle' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '0', borderColor: 'accent' },
    phone: { height: '44px', maxWidth: 'none', fontSize: 'base' },
  }),
  /** A labelled field of a form: the muted label above its control. */
  field: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, minWidth: 0, fontSize: 'sm', color: 'fg-muted' }),
  /** A one-line text field, the search's box without its width rules. */
  input: css.class({
    boxSizing: 'border-box',
    width: '100%',
    minWidth: 0,
    height: '32px',
    paddingInline: 1.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    _placeholder: { color: 'fg-subtle' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '0', borderColor: 'accent' },
    phone: { height: '44px', fontSize: 'base' },
  }),
  /** One part of the page: its own small heading and a line, then its content. */
  section: css.class({ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }),
  sectionHead: css.class({ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1 }),
  sectionTitle: css.class({ margin: 0, fontSize: 'md', fontWeight: 'medium', color: 'fg' }),
  sectionNote: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', maxWidth: '72ch' }),
  /** Muted prose under a title or beside a control. */
  note: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', overflowWrap: 'anywhere' }),
  /** A status line a write leaves (`role="status"`). */
  notice: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
  /** Rows in one bordered box, a hairline between two rows. */
  list: css.class({
    margin: 0,
    padding: 0,
    listStyle: 'none',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    overflow: 'hidden',
  }),
  row: css.class({
    boxSizing: 'border-box',
    display: 'flex',
    alignItems: 'center',
    gap: 1.5,
    minWidth: 0,
    minHeight: '52px',
    paddingBlock: 1.25,
    paddingInline: 2,
    transitionProperty: 'background-color',
    transitionDuration: 'fast',
    transitionTimingFunction: 'hover',
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
    _hover: { backgroundColor: 'bg-hover' },
    phone: { paddingInline: 1.5, flexWrap: 'wrap' },
  }),
  /** A row whose content stacks: a head line, then what it carries. */
  rowStack: css.class({ flexDirection: 'column', alignItems: 'stretch', gap: 1 }),
  rowHead: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1.5, minWidth: 0, flexWrap: 'wrap' }),
  rowMain: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, minWidth: 0, flex: '1 1 0' }),
  rowTitle: css.class({ margin: 0, fontSize: 'md', fontWeight: 'medium', color: 'fg', overflowWrap: 'anywhere' }),
  rowMeta: css.class({ margin: 0, fontSize: 'sm', color: 'fg-muted', overflowWrap: 'anywhere' }),
  /** The row's right side: a status, a time, a count. */
  rowAside: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 1,
    flex: 'none',
    color: 'fg-subtle',
    fontSize: 'xs',
    fontVariantNumeric: 'tabular-nums',
  }),
  rowActions: css.class({ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.75, flex: 'none' }),
  /** Ids, times, counts: mono, tabular. */
  mono: css.class({ fontFamily: 'mono', fontSize: 'xs', fontVariantNumeric: 'tabular-nums', color: 'fg-subtle' }),
  /** A grid of cards that fills the lane, one column on a phone. */
  cards: css.class({
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(min(280px, 100%), 1fr))',
    gap: 1.5,
    margin: 0,
    padding: 0,
    listStyle: 'none',
    phone: { gridTemplateColumns: '1fr' },
  }),
  card: css.class({
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    minWidth: 0,
    padding: 2,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    phone: { padding: 1.5 },
  }),
  /** Chips: 20 px, `xs`, one tone each; a long id truncates inside its chip. */
  chips: css.class({ display: 'flex', flexWrap: 'wrap', gap: 0.5, minWidth: 0 }),
  chip: css.class(badgeBase, { backgroundColor: 'bg-muted', color: 'fg-muted' }),
  chipAccent: css.class(badgeBase, { backgroundColor: 'accent-subtle', color: 'accent-ink' }),
  chipSuccess: css.class(badgeBase, { backgroundColor: 'success-subtle', color: 'success-ink' }),
  chipWarning: css.class(badgeBase, { backgroundColor: 'warning-subtle', color: 'warning-ink' }),
  chipDanger: css.class(badgeBase, { backgroundColor: 'danger-subtle', color: 'danger-ink' }),
  /** The empty state: a glyph in a soft square, one line, one action — centred in a dashed box. */
  empty: css.class({
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: 1,
    paddingBlock: 5,
    paddingInline: 3,
    borderWidth: '1px',
    borderStyle: 'dashed',
    borderColor: 'border-strong',
    borderRadius: 'lg',
    textAlign: 'center',
    phone: { paddingBlock: 4, paddingInline: 2 },
    // A side dock is 240 px of page: its sentence keeps about 20 ch between two 24 px insets, so the box's own padding
    // gives the words their room back (dock-fit, PP9).
    paneTight: { paddingInline: 2 },
  }),
  emptyIcon: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '36px',
    height: '36px',
    borderRadius: 'md',
    backgroundColor: 'bg-muted',
    color: 'fg-muted',
  }),
  emptyTitle: css.class({ margin: 0, fontSize: 'md', fontWeight: 'medium', color: 'fg' }),
  // Bounded by the box too: a command to copy (`code`) then scrolls on its own line instead of leaving the dashed box.
  emptyText: css.class({ margin: 0, fontSize: 'sm', color: 'fg-muted', maxWidth: 'min(56ch, 100%)', overflowWrap: 'anywhere' }),
  /** A failed read: `danger-subtle`, what failed, then how to recover. */
  error: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.5,
    margin: 0,
    paddingBlock: 1.25,
    paddingInline: 1.5,
    borderRadius: 'md',
    backgroundColor: 'danger-subtle',
    color: 'danger-ink',
    fontSize: 'sm',
    overflowWrap: 'anywhere',
  }),
  errorRecovery: css.class({ margin: 0, color: 'fg' }),
  /** Not read yet: the word and its quiet mark, never a blank or a `0`. */
  unknown: css.class({ display: 'inline-flex', alignItems: 'center', gap: 1, color: 'fg-subtle', fontSize: 'sm' }),
  unknownDot: css.class({ display: 'inline-block', flex: 'none', width: '8px', height: '8px', borderRadius: 'round', backgroundColor: 'fg-subtle' }),
  /** Loading: the shape of the rows that are coming, not a spinner. */
  skeleton: css.class({ display: 'flex', flexDirection: 'column', gap: 1.25, paddingBlock: 1 }),
  skeletonBar: css.class({ height: '12px', borderRadius: 'xs', backgroundColor: 'bg-muted', animation: 'pulse 1.6s ease-in-out infinite' }),
  /** A command to copy: mono, scrolls on its own line. */
  code: css.class({
    display: 'inline-block',
    maxWidth: '100%',
    paddingInline: 0.5,
    borderRadius: 'xs',
    backgroundColor: 'bg-muted',
    fontFamily: 'mono',
    fontSize: 'xs',
    whiteSpace: 'nowrap',
    overflowX: 'auto',
    verticalAlign: 'bottom',
  }),
}

const skeletonWidths = [css.class({ width: '72%' }), css.class({ width: '54%' }), css.class({ width: '63%' })]

/** The empty state's one action: a secondary button, so the page's primary stays the header's. */
const segmentAction = css.class({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  boxSizing: 'border-box',
  minHeight: '28px',
  marginTop: 0.5,
  paddingInline: 1.25,
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border-strong',
  borderRadius: 'md',
  backgroundColor: 'bg-raised',
  color: 'fg',
  font: 'inherit',
  fontSize: 'sm',
  fontWeight: 'medium',
  cursor: 'pointer',
  boxShadow: 'control',
  _hover: { backgroundColor: 'bg-hover' },
  _active: { transform: 'scale(0.98)' },
  phone: touchTarget,
  touch: touchTarget,
})

interface HeaderOptions<C extends View.Children<unknown>> {
  readonly title: string
  /** How many the panel lists; omitted while unknown, so a first read never claims a `0`. */
  readonly count?: number | undefined
  readonly subtitle?: string | undefined
  /** The panel's actions, at the end: at most one primary. */
  readonly actions?: C
  /** `h1` in a panel; `h2` where the panel is drawn under a page's own title. */
  readonly level?: 1 | 2
}

interface EmptyOptions<M> {
  readonly icon?: string
  readonly title: string
  readonly text?: string | undefined
  /** The one action, as its label and the message it sends. */
  readonly action?: { readonly label: string; readonly onPress: M } | undefined
  /** The attribute tests and the shell find this empty state by. */
  readonly marker?: string
}

interface ErrorOptions<M> {
  readonly message: string
  readonly id?: string
  /** What to change or do next, in the person's words. */
  readonly recovery?: string | undefined
  /** The one action that recovers (Retry), as its label and the message it sends. */
  readonly action?: { readonly label: string; readonly onPress: M } | undefined
}

interface SegmentedOptions<M> {
  readonly label: string
  readonly value: string
  readonly options: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly onPick: (value: string) => M
  /** The attribute each segment carries its value in (`data-activity-since`), for tests and the URL readers. */
  readonly marker?: string
}

/**
 * The shared parts as view functions any component's `h` draws (`Html.H<Msg>`): the header, the segmented filter, the
 * empty, failed and loading states. Each is the classes above in one fixed shape, so two panels never differ in it.
 */
export class PanelParts {
  static readonly header = <M, C extends View.Children<M>>(h: Html.H<M>, options: HeaderOptions<C>) =>
    h.header
      .attr('data-panel-header', '')
      .class(panelClasses.header)
      .children(
        h.span.class(panelClasses.grip).attr('data-grip', 'tab').attr('aria-hidden', 'true').children(h.span.class(gripGlyph).attr('data-grip-glyph', '')),
        h.div
          .class(panelClasses.heading)
          .children(
            h.div
              .class(panelClasses.titleRow)
              .children(
                (options.level === 2 ? h.h2 : h.h1).attr('data-panel-title', '').class(panelClasses.title).children(options.title),
                options.count === undefined
                  ? null
                  : h.span.attr('data-panel-count', String(options.count)).class(panelClasses.count).children(String(options.count)),
              ),
            options.subtitle === undefined || options.subtitle === '' ? null : h.p.class(panelClasses.subtitle).children(options.subtitle),
          ),
        options.actions === undefined || options.actions.length === 0 ? null : h.div.class(panelClasses.actions).children(options.actions),
      )

  static readonly empty = <M>(h: Html.H<M>, options: EmptyOptions<M>) =>
    h.div
      .attr(options.marker ?? 'data-panel-empty', '')
      .class(panelClasses.empty)
      .children(
        h.span
          .attr('aria-hidden', 'true')
          .class(panelClasses.emptyIcon)
          .children(h.span.class(options.icon ?? panelIcons.inbox)),
        h.p.class(panelClasses.emptyTitle).children(options.title),
        options.text === undefined || options.text === '' ? null : h.p.class(panelClasses.emptyText).children(options.text),
        options.action === undefined
          ? null
          : h.button.attr('type', 'button').class(segmentAction).on('click', options.action.onPress).children(options.action.label),
      )

  /**
   * A failed read: what failed and, given one, how to recover and the one action that does (DESIGN.md, "Four states").
   * Without a recovery it is the one line.
   */
  static readonly error = <M>(h: Html.H<M>, options: ErrorOptions<M>) =>
    options.recovery === undefined
      ? h.p.attr('role', 'alert').attr('id', options.id).class(panelClasses.error).children(options.message)
      : h.div
          .attr('role', 'alert')
          .attr('id', options.id)
          .class(panelClasses.error)
          .children(
            h.p.attr('data-panel-error-message', '').class(panelClasses.emptyTitle).children(options.message),
            h.p.attr('data-panel-error-recovery', '').class(panelClasses.errorRecovery).children(options.recovery),
            options.action === undefined
              ? null
              : h.button.attr('type', 'button').class(segmentAction).on('click', options.action.onPress).children(options.action.label),
          )

  /** Not read yet (DESIGN.md, "Four states"): the word, its quiet mark and a Retry, so a first read never claims "none". */
  static readonly unknown = <M>(h: Html.H<M>, options: { readonly retry: M; readonly label?: string }) =>
    h.div
      .attr('data-panel-unknown', '')
      .class(panelClasses.unknown)
      .children(
        h.span.attr('aria-hidden', 'true').class(panelClasses.unknownDot),
        h.span.children(options.label ?? 'Unknown'),
        h.button.attr('type', 'button').class(segmentAction).on('click', options.retry).children('Retry'),
      )

  static readonly loading = <M>(h: Html.H<M>, options: { readonly label: string; readonly rows?: number; readonly marker?: string }) =>
    h.div
      .attr('aria-busy', 'true')
      .attr('aria-label', options.label)
      .attr('role', 'status')
      .attr(options.marker ?? 'data-panel-loading', '')
      .class(panelClasses.skeleton)
      .children(
        Array.from({ length: options.rows ?? 3 }, (_, index) =>
          h.span.key(String(index)).class(`${panelClasses.skeletonBar} ${skeletonWidths[index % skeletonWidths.length] ?? ''}`),
        ),
      )

  static readonly segmented = <M>(h: Html.H<M>, options: SegmentedOptions<M>) =>
    h.div
      .attr('role', 'group')
      .attr('aria-label', options.label)
      .class(panelClasses.segmented)
      .children(
        options.options.map(option =>
          h.button
            .key(option.value === '' ? '(all)' : option.value)
            .attr('type', 'button')
            .attr('aria-pressed', String(option.value === options.value))
            .attr(options.marker ?? 'data-segment', option.value)
            .class(panelClasses.segment)
            .on('click', options.onPick(option.value))
            .children(option.label),
        ),
      )
}
