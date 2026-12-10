import { Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Schema, Stream } from 'effect'
import { classes } from '../design/common.ts'
import { css } from '../design/css.ts'
import { iconMasks } from '@maocode/web-plugin/icons'
import { Attachments, type Pending } from './attachments.ts'
import { ComposerFacts, composerChannels } from './composer-facts.ts'

/**
 * The composer's files as DSH draws a file card: a 64 px card with the preview (an image opens the gallery), the name over
 * its size and a ×, the cards wrapping onto the next line. The core item (`core:files`) of the composer card's attachment row (`thread.composer.attachments`),
 * so a plugin's own attachment (the annotations' chip) sits beside the images in the same row. It reads the files the
 * thread view keeps (`composer-facts.ts`) and asks it to open or drop one.
 */

const TrayProps = Schema.Struct({
  /** The layout's panel id: the channel the thread view publishes this tab's facts on. */
  panel: Schema.String,
})

export const ComposerTrayMessage = UiSchema.TaggedEnum({
  Received: { facts: ComposerFacts },
  RemovedFile: { index: Schema.Number },
  OpenedPending: { index: Schema.Number },
})

export const ComposerTrayEvents = UiSchema.TaggedEnum({
  RemovedFile: { index: Schema.Number },
  /** A pending image's tile: the gallery opens on it (`pending:<index>`). */
  OpenedPending: { index: Schema.Number },
})

const styles = {
  // One item of the attachment row: it takes the row's room left beside a plugin's chip.
  tray: css.class({ flex: '1 1 0px', minWidth: 0, paddingTop: 1.5 }),
  // DSH's rail, wrapping instead of scrolling: every card stays visible and reachable by Tab.
  list: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1, margin: 0, padding: 0, listStyle: 'none' }),
  // DSH's FileCard geometry (a 64 px card, name over meta, × at the end), with the image's preview where its icon was.
  card: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    width: '232px',
    maxWidth: '100%',
    height: '64px',
    paddingInline: 0.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
  }),
  preview: css.class({
    display: 'grid',
    placeItems: 'center',
    flex: 'none',
    width: '56px',
    height: '56px',
    padding: 0,
    overflow: 'hidden',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
    backgroundColor: 'bg-muted',
    color: 'fg-muted',
  }),
  open: css.class({ cursor: 'zoom-in', '&:focus-visible': { outlineOffset: '1px' } }),
  image: css.class({ display: 'block', width: '100%', height: '100%', objectFit: 'cover' }),
  body: css.class({ display: 'flex', flexDirection: 'column', flex: '1 1 0px', minWidth: 0, lineHeight: 'tight' }),
  name: css.class({ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'fg', fontSize: 'md' }),
  meta: css.class({
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    color: 'fg-muted',
    fontSize: 'xs',
    fontVariantNumeric: 'tabular-nums',
  }),
  remove: css.class({
    display: 'grid',
    placeItems: 'center',
    flex: 'none',
    width: '28px',
    height: '28px',
    padding: 0,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'base',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-muted', color: 'fg' },
    touch: { width: '44px', height: '44px' },
    phone: { width: '44px', height: '44px' },
  }),
}

const TrayModel = Schema.Struct({ facts: ComposerFacts })

const TrayDef = Html.component({ name: 'ComposerTray', props: TrayProps, model: TrayModel, message: ComposerTrayMessage, events: ComposerTrayEvents })

export const ComposerTray = TrayDef.make({
  init: $ => $.set({ facts: composerChannels.of($.props.panel).current() }),
  subscriptions: $ => [
    Subscription.make('facts', composerChannels.of($.props.panel).changes.pipe(Stream.map(facts => ComposerTrayMessage.Received({ facts })))),
  ],
  update: {
    Received: ($, { facts }) => $.evolve({ facts }),
    RemovedFile: ($, { index }) => $.emit(ComposerTrayEvents.RemovedFile({ index })),
    OpenedPending: ($, { index }) => $.emit(ComposerTrayEvents.OpenedPending({ index })),
  },
  view: (h, model) => {
    const facts = model.facts
    const id = (base: string) => (facts.scope === '' ? base : `${base}--${facts.scope}`)
    const card = (file: Pending, index: number) => {
      const number =
        file.imageRef === undefined
          ? Attachments.isImage(file.mediaType)
            ? facts.pending.slice(0, index + 1).filter(each => Attachments.isImage(each.mediaType)).length
            : 0
          : Number(file.imageRef.slice('@Image'.length))
      const size = Attachments.sizeLabel(file.size)
      const preview =
        number > 0
          ? h.button
              .attr('type', 'button')
              .class(classes(styles.preview, styles.open))
              .attr('aria-label', `Open Image ${number}, ${file.name}`)
              .on('click', ComposerTrayMessage.OpenedPending({ index }))
              .children(h.img.class(styles.image).attr('src', file.dataUrl).attr('alt', ''))
          : h.span.class(styles.preview).attr('aria-hidden', 'true').children(h.span.class(iconMasks.attach))
      return h.li
        .key(`${index}:${file.name}`)
        .class(styles.card)
        .attr('data-part', 'pending-file')
        .attr('data-tip', `${file.name} · ${size}`)
        .attr('data-image-number', number > 0 ? String(number) : undefined)
        .children(
          preview,
          h.span.class(styles.body).children(
            h.span.class(styles.name).attr('data-part', 'file-name').children(file.name),
            h.span
              .class(styles.meta)
              .attr('data-part', 'file-meta')
              .children(number > 0 ? `Image ${number} · ${size}` : size),
          ),
          h.button
            .attr('type', 'button')
            .class(styles.remove)
            .attr('data-part', 'tray-remove')
            .attr('aria-label', `Remove ${file.name}`)
            .on('click', ComposerTrayMessage.RemovedFile({ index }))
            .children('×'),
        )
    }
    if (facts.pending.length === 0) return h.div.attr('id', id('attachment-tray')).attr('hidden', '')
    return h.div
      .attr('id', id('attachment-tray'))
      .class(styles.tray)
      .children(
        h.ul
          .class(styles.list)
          .attr('aria-label', 'Attachments')
          .children(...facts.pending.map(card)),
      )
  },
})
