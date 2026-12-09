import { css } from '@maocode/design/css'
import { Identity } from '@maocode/web-plugin/design'
import { iconMasks } from '@maocode/web-plugin/icons'

/**
 * The marks an agent can wear and the directory's own controls: 24-unit stroked outlines (after Lucide, ISC) as CSS masks
 * filled by the element's background colour, because `@effect/ui/html` has no SVG tags. Decoration only: the name beside
 * a mark is its label. The data URIs are written out because YumCSS folds each `css.class` call at build time.
 */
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

/** One per `AgentGlyph` name (`contracts.ts`): the page's own icons (`@maocode/web-plugin/icons`), so a glyph reads the same in the `@` menu. */
export const glyphMasks = {
  bot: iconMasks.bot,
  search: iconMasks.search,
  compass: iconMasks.compass,
  wrench: iconMasks.wrench,
  pen: iconMasks.pen,
  flask: iconMasks.flask,
  ruler: iconMasks.ruler,
  shield: iconMasks.shield,
  book: iconMasks.book,
  bolt: iconMasks.bolt,
}

export const chromeMasks = {
  lock: css.class(maskBase, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='4' y='11' width='16' height='10' rx='2'/%3E%3Cpath d='M8 11V7a4 4 0 0 1 8 0v4'/%3E%3C/svg%3E")`,
  }),
  dots: css.class(maskBase, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='5' cy='12' r='1'/%3E%3Ccircle cx='12' cy='12' r='1'/%3E%3Ccircle cx='19' cy='12' r='1'/%3E%3C/svg%3E")`,
  }),
  plus: css.class(maskBase, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M12 5v14M5 12h14'/%3E%3C/svg%3E")`,
  }),
  start: css.class(maskBase, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M22 2 11 13'/%3E%3Cpath d='m22 2-7 20-4-9-9-4z'/%3E%3C/svg%3E")`,
  }),
  back: css.class(maskBase, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m15 6-6 6 6 6'/%3E%3C/svg%3E")`,
  }),
  up: css.class(maskBase, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 15 6-6 6 6'/%3E%3C/svg%3E")`,
  }),
  down: css.class(maskBase, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E")`,
  }),
  close: css.class(maskBase, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M18 6 6 18M6 6l12 12'/%3E%3C/svg%3E")`,
  }),
}

/** An agent's identity colour, wherever it is drawn: the directory's tile and a mention chip paint the same slot. */
export class AgentTones {
  /** The slot an agent with no chosen colour paints with: a stable hash of its handle, so it keeps one colour everywhere. */
  static readonly of = (agent: { readonly handle: string; readonly tone: number | null }): number => agent.tone ?? Identity.tone(agent.handle)
  static readonly tiles: ReadonlyArray<string> = Identity.tints
}
