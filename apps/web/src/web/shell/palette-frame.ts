import type { SearchPin } from '@notrecode/runtime-contracts/search-pin'
import type { View } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import { Match } from 'effect'
import { classes } from '@notrecode/web-plugin/design'
import { css } from '@notrecode/design/css'
import { HintActions } from '@notrecode/web-plugin/hint-actions'
import { overlayStyles } from '../views/overlay-styles.ts'
import type { PaletteCommand } from '@notrecode/web-plugin/palette-command'
import type { PaletteContext, PaletteState } from '../views/palette.ts'
import { PaletteChild } from './children.ts'

/**
 * The palette's frame (`views/palette.ts`'s `paletteView`, translated): the backdrop, the dialog, the body and the
 * plugin slot under it. The body (`palette-component.ts`) is a child keyed by the shell's revision, so a command that
 * reseeds an open palette (a typed query, a tool's form, a refusal to show) mounts it afresh with that seed.
 */

const styles = {
  panel: css.class({
    position: 'absolute',
    top: '11dvh',
    left: '50%',
    display: 'flex',
    flexDirection: 'column',
    boxSizing: 'border-box',
    // Linear's 640 at a laptop's 1280 (Raycast 750, VS Code 600), half the window up to 720 on a wide screen.
    width: 'min(clamp(560px, 50vw, 720px), calc(100vw - 32px))',
    maxHeight: 'min(480px, calc(100dvh - 120px))',
    overflow: 'hidden',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'palette',
    transform: 'translateX(-50%)',
    phone: { top: '8px', right: '8px', left: '8px', width: 'auto', maxHeight: '82dvh', transform: 'none' },
  }),
  /**
   * A phone's palette is a sheet from the bottom edge (council 2026-12-14): the keyboard takes the top half, so an open
   * at the top would sit under it. A row's actions use the same sheet, one level up.
   */
  sheet: css.class({ phone: { top: 'auto', bottom: '8px' } }),
  /** With the views' grid the dialog is wider and taller: eight tiles a row, three groups in view on a laptop. */
  grid: css.class({ width: 'min(clamp(640px, 58vw, 840px), calc(100vw - 32px))', height: 'min(680px, calc(100dvh - 120px))', maxHeight: 'none' }),
  /** The body's host passes the panel's column on, so the rows scroll inside the dialog. */
  host: css.class({ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }),
  /**
   * The body's own chunk is loading (the first ⌘K on a cold page): a strip and bars in the rows' shape, so the dialog is
   * never an empty box while its code arrives. `palette-component.ts` draws the same shapes once it is here.
   */
  fallback: css.class({ display: 'flex', flexDirection: 'column', gap: 1, padding: 0.75 }),
  fallbackStrip: css.class({ flex: 'none', height: '2px', backgroundColor: 'accent' }),
  failure: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, margin: 0, padding: 1.5, color: 'fg-muted', fontSize: 'sm' }),
  fallbackBar: css.class({ flex: 'none', height: '40px', borderRadius: 'md', backgroundColor: 'bg-muted' }),
}

export interface PaletteFrameInputs<M, R> {
  readonly palette: PaletteState
  readonly context: PaletteContext
  /** A phone draws a row's actions as a bottom sheet. */
  readonly phone: boolean
  /** A newer server refused this page the read the plugins' commands come from: only a reload brings them. */
  readonly needsReload: boolean
  /** The views' grid an empty field shows on a wide page, or null for the plain list. */
  readonly grid: { readonly tiles: View.Content<M, R>; readonly tileSheetOpen: boolean } | null
  readonly onClose: M
  readonly onRan: (command: PaletteCommand) => M
  /**
   * The highlight moved onto a row that previews what it would run, or off it (the theme quick pick): the shell paints it
   * or puts the page back (`ShellAction.preview`).
   */
  readonly onPreview: (event: { readonly _tag: 'Previewed' | 'Unpreviewed'; readonly command: PaletteCommand }) => M
  /** Plugin controls (`palette.actions`), drawn under the rows; omitted when nothing is contributed. */
  readonly pluginActions: View.Content<M, R> | null
  /** A row's Pin or Unpin. */
  readonly onRowPinned: (event: { readonly pin: SearchPin; readonly pinned: boolean }) => M
  /** A first-result card's Pin or Unpin on a view row (the Search screen draws the card). */
  readonly onPinned: (event: { readonly kind: string; readonly pinned: boolean }) => M
}

export const paletteFrame = <M, R>(h: Html.H<M>, inputs: PaletteFrameInputs<M, R>) => {
  const key = `palette:${String(inputs.palette.open)}:${inputs.palette.revision}`
  if (!inputs.palette.open) return h.div.key(key).attr('hidden', '')
  return h.div
    .key(key)
    .attr('id', 'palette-layer')
    .class(overlayStyles.layer)
    .children(
      h.div.class(overlayStyles.dimmedBackdrop).attr('aria-hidden', 'true').on('click', inputs.onClose),
      h.div
        .attr('id', 'palette')
        .class(classes(styles.panel, inputs.phone && styles.sheet, inputs.grid !== null && styles.grid))
        .attr('role', 'dialog')
        .attr('aria-label', inputs.palette.objectOnly ? 'Row actions' : 'Commands')
        .attr('data-object', inputs.palette.object === null ? undefined : inputs.palette.object.kind)
        .children(
          h.div
            .attr('id', 'palette-island')
            .class(styles.host)
            .children(
              PaletteChild(h, {
                key,
                props: {
                  query: inputs.palette.query,
                  tool: inputs.palette.tool,
                  error: inputs.palette.error,
                  context: inputs.context,
                  object: inputs.palette.object,
                  objectOnly: inputs.palette.objectOnly,
                  sheet: inputs.phone,
                  capture: inputs.palette.capture,
                  needsReload: inputs.needsReload,
                  grid: inputs.grid !== null,
                  tileSheetOpen: inputs.grid?.tileSheetOpen === true,
                },
                slots: { tiles: inputs.grid?.tiles ?? null },
                onEmit: event =>
                  Match.typeTags<typeof event, M>()({
                    Closed: () => inputs.onClose,
                    Ran: event => inputs.onRan(event.command),
                    Pinned: event => inputs.onPinned(event),
                    RowPinned: event => inputs.onRowPinned(event),
                    Previewed: event => inputs.onPreview(event),
                    Unpreviewed: event => inputs.onPreview(event),
                  })(event),
                // While the body's chunk loads: the shapes its read draws, never a blank dialog.
                fallback: result => {
                  if (result._tag === 'Failure')
                    return h.p.attr('role', 'status').class(styles.failure).children('The palette could not load. ', HintActions.retry(h))
                  return h.div
                    .attr('id', 'palette-body-loading')
                    .class(styles.fallback)
                    .attr('aria-busy', 'true')
                    .attr('aria-label', 'Loading the palette')
                    .children(
                      h.div.class(styles.fallbackStrip),
                      ...Array.from({ length: 3 }, (_, index) => h.div.key(`loading:${index}`).class(styles.fallbackBar)),
                    )
                },
              }),
            ),
          inputs.pluginActions,
        ),
    )
}
