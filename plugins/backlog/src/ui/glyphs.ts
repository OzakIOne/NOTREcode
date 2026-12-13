import { css } from '@notrecode/design/css'
import type { ColumnCategory, Priority } from '../contracts.ts'

/**
 * The board's glyphs, after Linear's set (plugins/backlog/README.md): a status circle per column
 * category and a priority mark per level, 14 px masks filled by `currentColor` like the page's own icons
 * (`@notrecode/web-plugin/icons`). A glyph is decoration: the control or row around it carries the word.
 */
const glyph = {
  display: 'inline-flex',
  flex: 'none',
  width: '14px',
  height: '14px',
  backgroundColor: 'currentColor',
  maskRepeat: 'no-repeat',
  maskPosition: 'center',
  maskSize: 'contain',
} as const

const status = {
  backlog: css.class(glyph, {
    color: 'fg-subtle',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 14 14' fill='none' stroke='black' stroke-width='1.5'%3E%3Ccircle cx='7' cy='7' r='5.75' stroke-dasharray='2.2 2'/%3E%3C/svg%3E")`,
  }),
  todo: css.class(glyph, {
    color: 'fg-subtle',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 14 14' fill='none' stroke='black' stroke-width='1.5'%3E%3Ccircle cx='7' cy='7' r='5.75'/%3E%3C/svg%3E")`,
  }),
  doing: css.class(glyph, {
    color: 'accent',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 14 14'%3E%3Ccircle cx='7' cy='7' r='5.75' fill='none' stroke='black' stroke-width='1.5'/%3E%3Cpath d='M7 3.5a3.5 3.5 0 0 1 0 7z'/%3E%3C/svg%3E")`,
  }),
  review: css.class(glyph, {
    color: 'warning',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 14 14'%3E%3Ccircle cx='7' cy='7' r='5.75' fill='none' stroke='black' stroke-width='1.5'/%3E%3Cpath d='M7 3.5a3.5 3.5 0 1 1-3.5 3.5H7z'/%3E%3C/svg%3E")`,
  }),
  done: css.class(glyph, {
    color: 'success',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 14 14'%3E%3Cdefs%3E%3Cmask id='m'%3E%3Crect width='14' height='14' fill='white'/%3E%3Cpath d='M4.4 7.2l1.8 1.8 3.4-3.6' fill='none' stroke='black' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/mask%3E%3C/defs%3E%3Ccircle cx='7' cy='7' r='6.5' mask='url(%23m)'/%3E%3C/svg%3E")`,
  }),
  dropped: css.class(glyph, {
    color: 'fg-subtle',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 14 14'%3E%3Cdefs%3E%3Cmask id='m'%3E%3Crect width='14' height='14' fill='white'/%3E%3Cpath d='M5 5l4 4M9 5l-4 4' stroke='black' stroke-width='1.6' stroke-linecap='round'/%3E%3C/mask%3E%3C/defs%3E%3Ccircle cx='7' cy='7' r='6.5' mask='url(%23m)'/%3E%3C/svg%3E")`,
  }),
} satisfies Readonly<Record<ColumnCategory, string>>

const priority = {
  none: css.class(glyph, {
    color: 'fg-subtle',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 14 14'%3E%3Crect x='1.5' y='6.25' width='3' height='1.5' rx='.5'/%3E%3Crect x='5.5' y='6.25' width='3' height='1.5' rx='.5'/%3E%3Crect x='9.5' y='6.25' width='3' height='1.5' rx='.5'/%3E%3C/svg%3E")`,
  }),
  urgent: css.class(glyph, {
    color: 'warning',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 14 14'%3E%3Cdefs%3E%3Cmask id='m'%3E%3Crect width='14' height='14' fill='white'/%3E%3Crect x='6.25' y='3.5' width='1.5' height='4.5' rx='.6' fill='black'/%3E%3Crect x='6.25' y='9.2' width='1.5' height='1.5' rx='.6' fill='black'/%3E%3C/mask%3E%3C/defs%3E%3Crect x='1' y='1' width='12' height='12' rx='3' mask='url(%23m)'/%3E%3C/svg%3E")`,
  }),
  high: css.class(glyph, {
    color: 'fg-muted',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 14 14'%3E%3Crect x='1.5' y='8' width='3' height='4.5' rx='.75'/%3E%3Crect x='5.5' y='5' width='3' height='7.5' rx='.75'/%3E%3Crect x='9.5' y='2' width='3' height='10.5' rx='.75'/%3E%3C/svg%3E")`,
  }),
  medium: css.class(glyph, {
    color: 'fg-muted',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 14 14'%3E%3Crect x='1.5' y='8' width='3' height='4.5' rx='.75'/%3E%3Crect x='5.5' y='5' width='3' height='7.5' rx='.75'/%3E%3Crect x='9.5' y='2' width='3' height='10.5' rx='.75' opacity='.3'/%3E%3C/svg%3E")`,
  }),
  low: css.class(glyph, {
    color: 'fg-muted',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 14 14'%3E%3Crect x='1.5' y='8' width='3' height='4.5' rx='.75'/%3E%3Crect x='5.5' y='5' width='3' height='7.5' rx='.75' opacity='.3'/%3E%3Crect x='9.5' y='2' width='3' height='10.5' rx='.75' opacity='.3'/%3E%3C/svg%3E")`,
  }),
} satisfies Readonly<Record<Priority, string>>

/** A parent's progress as a pie in quarters: Linear's sub-issue mark beside `2/5`. */
const progress = [
  css.class(glyph, {
    color: 'fg-subtle',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 14 14'%3E%3Ccircle cx='7' cy='7' r='5.75' fill='none' stroke='black' stroke-width='1.5'/%3E%3C/svg%3E")`,
  }),
  css.class(glyph, {
    color: 'fg-muted',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 14 14'%3E%3Ccircle cx='7' cy='7' r='5.75' fill='none' stroke='black' stroke-width='1.5'/%3E%3Cpath d='M7 3.5a3.5 3.5 0 0 1 3.5 3.5H7z'/%3E%3C/svg%3E")`,
  }),
  css.class(glyph, {
    color: 'fg-muted',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 14 14'%3E%3Ccircle cx='7' cy='7' r='5.75' fill='none' stroke='black' stroke-width='1.5'/%3E%3Cpath d='M7 3.5a3.5 3.5 0 0 1 0 7z'/%3E%3C/svg%3E")`,
  }),
  css.class(glyph, {
    color: 'fg-muted',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 14 14'%3E%3Ccircle cx='7' cy='7' r='5.75' fill='none' stroke='black' stroke-width='1.5'/%3E%3Cpath d='M7 3.5a3.5 3.5 0 1 1-3.5 3.5H7z'/%3E%3C/svg%3E")`,
  }),
  css.class(glyph, {
    color: 'success',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 14 14'%3E%3Ccircle cx='7' cy='7' r='5.75' fill='none' stroke='black' stroke-width='1.5'/%3E%3Ccircle cx='7' cy='7' r='3.5'/%3E%3C/svg%3E")`,
  }),
] as const

/** Small line marks for the chips: due day, estimate, comments, layouts and Display. */
const mark = {
  calendar: css.class(glyph, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='3' y='5' width='18' height='16' rx='2'/%3E%3Cpath d='M16 3v4M8 3v4M3 10h18'/%3E%3C/svg%3E")`,
  }),
  estimate: css.class(glyph, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M12 3l9 16H3z'/%3E%3C/svg%3E")`,
  }),
  comment: css.class(glyph, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'/%3E%3C/svg%3E")`,
  }),
  list: css.class(glyph, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round'%3E%3Cpath d='M4 6h16M4 12h16M4 18h16'/%3E%3C/svg%3E")`,
  }),
  board: css.class(glyph, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linejoin='round'%3E%3Crect x='3' y='4' width='5' height='16' rx='1.5'/%3E%3Crect x='10' y='4' width='5' height='11' rx='1.5'/%3E%3Crect x='17' y='4' width='4' height='7' rx='1.5'/%3E%3C/svg%3E")`,
  }),
  feed: css.class(glyph, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round'%3E%3Cpath d='M4 5h11M4 10h16M4 15h9M4 20h14'/%3E%3C/svg%3E")`,
  }),
  sliders: css.class(glyph, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round'%3E%3Cpath d='M4 7h10M18 7h2M4 17h4M12 17h8'/%3E%3Ccircle cx='16' cy='7' r='2'/%3E%3Ccircle cx='10' cy='17' r='2'/%3E%3C/svg%3E")`,
  }),
  wand: css.class(glyph, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M15 4V2M15 10V8M11 6h2M17 6h2M3 21l12-12'/%3E%3C/svg%3E")`,
  }),
  // Attention (DESIGN.md jobs for colour): the diamond is amber, and the word beside it or in its title says why.
  diamond: css.class(glyph, {
    width: '10px',
    height: '10px',
    color: 'warning',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10'%3E%3Cpath d='M5 .8L9.2 5 5 9.2.8 5z'/%3E%3C/svg%3E")`,
  }),
}

/** The quarter a parent's done share rounds to: empty, ¼, ½, ¾, all done. */
const progressGlyph = (done: number, total: number) => progress[total === 0 ? 0 : done >= total ? 4 : Math.min(3, Math.floor((done / total) * 4))]

export class Glyphs {
  static readonly status = status
  static readonly priority = priority
  static readonly progress = progressGlyph
  static readonly mark = mark
}
