/* oxlint-disable antislop/no-export-bag -- the four state glyphs are one vocabulary shared by the projects and threads views. */
import type { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { classes } from './design.ts'
import { iconMasks } from './icons.ts'

/** The 16 px box a row's state glyph sits in, centred, with no room taken from what follows. */
const box = { display: 'inline-grid', placeItems: 'center', width: '16px', height: '16px', flex: 'none' } as const

const styles = {
  glyph: css.class(box),
  glyphSuccess: css.class({ color: 'success-ink' }),
  glyphDanger: css.class({ color: 'danger-ink' }),
  /** A hollow diamond in the attention colour: something waits on the person. */
  diamond: css.class({
    display: 'inline-block',
    width: '9px',
    height: '9px',
    borderWidth: '2px',
    borderStyle: 'solid',
    borderColor: 'warning',
    borderRadius: 'xs',
    transform: 'rotate(45deg)',
  }),
  /** A filled 8 px dot in the accent: a turn works. */
  dot: css.class({ display: 'inline-block', width: '8px', height: '8px', borderRadius: 'round', backgroundColor: 'accent' }),
}

/** A finished or done thread: a check in the success ink, in the 16 px box. */
export const tickGlyph = <M>(h: Html.H<M>) =>
  h.span.class(classes(styles.glyph, styles.glyphSuccess)).attr('aria-hidden', 'true').children(h.span.class(iconMasks.check))

/** A stopped or failed thread: a cross in the danger ink. */
export const crossGlyph = <M>(h: Html.H<M>) =>
  h.span.class(classes(styles.glyph, styles.glyphDanger)).attr('aria-hidden', 'true').children(h.span.class(iconMasks.close))

/** A thread waiting for the person: a hollow diamond in the attention colour. */
export const diamondGlyph = <M>(h: Html.H<M>) => h.span.class(styles.glyph).attr('aria-hidden', 'true').children(h.span.class(styles.diamond))

/** A working thread: a filled 8 px dot in the accent. */
export const dotGlyph = <M>(h: Html.H<M>) => h.span.class(styles.glyph).attr('aria-hidden', 'true').children(h.span.class(styles.dot))
