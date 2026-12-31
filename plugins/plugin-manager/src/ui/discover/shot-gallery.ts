import { Mount } from '@effect/ui'
import { GalleryKeys } from '@notrecode/web-plugin/gallery-keys'
import type { Html } from '@effect/ui/html'
import { type AlertDialogParts, Dialog } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { classes, phoneTargets, srOnly } from '@notrecode/web-plugin/design'
import { closeGlyph } from '@notrecode/web-plugin/dialog-chrome'
import { iconMasks } from '@notrecode/web-plugin/icons'

/** One screenshot the gallery walks: its catalog path, its name, and its data URL (`''` while it is being read). */
interface GalleryShot {
  readonly file: string
  readonly name: string
  readonly src: string
}

const side = css.class({
  position: 'absolute',
  top: '50%',
  transform: 'translateY(-50%)',
  display: 'grid',
  placeItems: 'center',
  width: '40px',
  height: '40px',
  border: 0,
  borderRadius: 'full',
  backgroundColor: 'bg-raised',
  color: 'fg',
  cursor: 'pointer',
  boxShadow: 'raised',
  _hover: { backgroundColor: 'bg-hover' },
  _disabled: { opacity: 0.4, cursor: 'default' },
})

const styles = {
  backdrop: css.class({ position: 'fixed', inset: 0, backgroundColor: 'backdrop' }),
  viewport: css.class({ position: 'fixed', inset: 0, display: 'grid', placeItems: 'center' }),
  popup: css.class({ position: 'relative', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1, maxWidth: '92vw', maxHeight: '92vh' }),
  image: css.class({ display: 'block', maxWidth: '88vw', maxHeight: '80vh', objectFit: 'contain', borderRadius: 'lg', backgroundColor: 'bg' }),
  pending: css.class({
    display: 'grid',
    placeItems: 'center',
    width: 'min(480px, 80vw)',
    height: '300px',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    color: 'fg-muted',
    fontSize: 'sm',
  }),
  caption: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1.5,
    paddingBlock: 0.5,
    paddingLeft: 1.5,
    paddingRight: 0.5,
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg-muted',
    fontSize: 'sm',
  }),
  close: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    flex: 'none',
    width: '32px',
    height: '32px',
    padding: 0,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
  }),
  flipped: css.class({ transform: 'scaleX(-1)' }),
  previous: classes(side, css.class({ left: '-56px', phone: { left: '4px' } })),
  next: classes(side, css.class({ right: '-56px', phone: { right: '4px' } })),
}

/**
 * A plugin's screenshots full screen (the App Store's and Steam's media viewer): one at a time, ← → or the side buttons
 * walk them, Escape, a press outside or Close shuts it. The page's model owns which one is open, so this only draws and
 * reports a step or a close.
 */
export const shotGallery = <Msg>(
  h: Html.H<Msg>,
  options: { readonly shots: ReadonlyArray<GalleryShot>; readonly index: number; readonly step: (delta: number) => Msg; readonly close: Msg },
) => {
  const current = options.shots[options.index]
  const many = options.shots.length > 1
  return Dialog(h, {
    props: { open: current !== undefined, id: 'image-gallery' },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => options.close,
      Settled: () => undefined,
    },
    view: (dialog: AlertDialogParts) =>
      h.div
        .attr('data-part', 'image-gallery')
        .onMount(GalleryKeys({}).pipe(Mount.map(({ delta }) => options.step(delta))))
        .children(
          dialog.portal(h.dialog)?.children(
            dialog.backdrop(h.div.class(styles.backdrop)),
            dialog.viewport(h.div.class(styles.viewport)).children(
              dialog.popup(h.div.class(styles.popup)).children(
                dialog.title(h.h2.class(srOnly)).children(current?.name ?? 'Screenshot'),
                current === undefined
                  ? []
                  : current.src === ''
                    ? h.div.class(styles.pending).attr('aria-busy', 'true').attr('data-gallery-image', current.file).children('Reading the screenshot…')
                    : h.img.class(styles.image).attr('src', current.src).attr('alt', current.name).attr('data-gallery-image', current.file),
                ...(many
                  ? [
                      h.button
                        .attr('type', 'button')
                        .class(classes(styles.previous, phoneTargets))
                        .attr('aria-label', 'Previous screenshot')
                        .attr('disabled', options.index === 0 ? '' : undefined)
                        .on('click', options.step(-1))
                        .children(h.span.class(classes(iconMasks.chevron, styles.flipped)).attr('aria-hidden', 'true')),
                      h.button
                        .attr('type', 'button')
                        .class(classes(styles.next, phoneTargets))
                        .attr('aria-label', 'Next screenshot')
                        .attr('disabled', options.index === options.shots.length - 1 ? '' : undefined)
                        .on('click', options.step(1))
                        .children(h.span.class(iconMasks.chevron).attr('aria-hidden', 'true')),
                    ]
                  : []),
                h.div
                  .class(styles.caption)
                  .children(
                    h.span
                      .attr('data-part', 'gallery-count')
                      .children(current === undefined ? '' : many ? `${options.index + 1} of ${options.shots.length} · ${current.name}` : current.name),
                    dialog
                      .initialFocus(h.button)
                      .attr('type', 'button')
                      .class(classes(styles.close, phoneTargets))
                      .attr('id', 'image-gallery-close')
                      .attr('aria-label', 'Close')
                      .on('click', options.close)
                      .children(closeGlyph(h)),
                  ),
              ),
            ),
          ),
        ),
  })
}
