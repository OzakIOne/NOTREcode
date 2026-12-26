/* oxlint-disable antislop/no-export-bag -- Zen annotations state, storage and composer view helpers */

import type { Html } from '@effect/ui/html'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { Option, Schema } from 'effect'
import { zenStyles } from './zen-styles.ts'

export const ZenAnnotation = Schema.Struct({
  id: Schema.String,
  quote: Schema.String,
  note: Schema.String,
  file: Schema.NullOr(Schema.String),
  line: Schema.NullOr(Schema.Int),
  messageId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  sent: Schema.Boolean,
  createdAt: Schema.Int,
})
export type ZenAnnotationValue = typeof ZenAnnotation.Type

const decodeAnnotations = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(ZenAnnotation)))

const annotationsStorageKey = (threadId: string): string => `notrecode.zen.annotations.${threadId}`

export const readThreadAnnotations = (threadId: string): ReadonlyArray<ZenAnnotationValue> => {
  if (threadId === '') return []
  try {
    const raw = globalThis.localStorage?.getItem(annotationsStorageKey(threadId)) ?? ''
    if (raw === '') return []
    return Option.getOrElse(decodeAnnotations(raw), (): ReadonlyArray<ZenAnnotationValue> => [])
  } catch {
    return []
  }
}

export const writeThreadAnnotations = (threadId: string, items: ReadonlyArray<ZenAnnotationValue>): void => {
  if (threadId === '') return
  try {
    globalThis.localStorage?.setItem(annotationsStorageKey(threadId), JSON.stringify(items))
  } catch {
    return
  }
}

const annotationSource = (annotation: ZenAnnotationValue): string => {
  if (annotation.file !== null && annotation.file !== '') {
    return annotation.line === null ? annotation.file : `${annotation.file}:${String(annotation.line)}`
  }
  return annotation.quote.trim().replace(/\s+/gu, ' ')
}

export const formatAnnotationsForPrompt = (draftAnnotations: ReadonlyArray<ZenAnnotationValue>, draftText: string): string => {
  const blocks = draftAnnotations
    .filter(annotation => !annotation.sent)
    .map(annotation => {
      const source = annotationSource(annotation)
      const note = annotation.note.trim()
      return `> ${source === '' ? 'annotation' : source}\n${note}`
    })
    .filter(block => block.trim() !== '>')
  if (blocks.length === 0) return draftText
  const prefix = blocks.join('\n\n')
  if (draftText.trim() === '') return prefix
  return `${prefix}\n\n${draftText}`
}

export interface AnnotationsBarOptions<Msg> {
  readonly annotations: ReadonlyArray<ZenAnnotationValue>
  readonly expanded?: boolean
  readonly onToggle?: () => Msg
  readonly onEdit?: (id: string) => Msg
  readonly onSend?: () => Msg
  readonly onDelete: (id: string) => Msg
  readonly onDeleteAll: () => Msg
}

export const renderAnnotationsBar = <Msg>(h: Html.H<Msg>, options: AnnotationsBarOptions<Msg>) => {
  const draft = options.annotations.filter(annotation => !annotation.sent)
  if (draft.length === 0) return h.span.attr('hidden', '')
  const expanded = options.expanded ?? false
  const countText = `${String(draft.length)} ${draft.length === 1 ? 'annotation' : 'annotations'}`
  const toggleBase = h.button
    .attr('type', 'button')
    .attr('id', 'zen-annotations-toggle')
    .attr('aria-expanded', expanded ? 'true' : 'false')
    .class(zenStyles.chip)
  const toggle = options.onToggle === undefined ? toggleBase : toggleBase.on('click', options.onToggle)

  const annotationRow = (annotation: ZenAnnotationValue) => {
    const source = annotationSource(annotation)
    const hasFile = annotation.file !== null && annotation.file !== ''
    const note = annotation.note.trim()
    const quote = annotation.quote.trim()
    const title = hasFile ? (source === '' ? 'annotation' : source) : quote === '' ? note : quote
    const meta = hasFile ? (note === '' ? quote : note) : quote === '' ? '' : note
    const onEdit = options.onEdit
    return h.div
      .key(annotation.id)
      .class(zenStyles.row)
      .children(
        h.span
          .class(zenStyles.rowBody)
          .children(h.span.class(zenStyles.rowTitle).children(title), meta !== '' && h.span.class(zenStyles.rowMeta).children(meta)),
        ...(onEdit === undefined
          ? []
          : [
              h.button
                .attr('type', 'button')
                .attr('data-zen-annotation-edit', annotation.id)
                .attr('aria-label', 'Edit annotation')
                .class(zenStyles.ghostControl)
                .on('click', () => onEdit(annotation.id))
                .children('Edit'),
            ]),
        h.button
          .attr('type', 'button')
          .attr('data-zen-annotation-del', annotation.id)
          .attr('aria-label', 'Delete annotation')
          .class(zenStyles.actionDangerGhost)
          .on('click', () => options.onDelete(annotation.id))
          .children('Delete'),
      )
  }

  return h.div
    .attr('data-zen-annotations', '')
    .class(zenStyles.section)
    .children(
      h.div.class(zenStyles.inlineChipRow).children(toggle.children(h.span.attr('aria-hidden', 'true').class(iconMasks.chat), countText)),
      expanded &&
        h.div
          .class(zenStyles.detailSection)
          .children(
            ...draft.map(annotationRow),
            h.div
              .class(zenStyles.approvalActions)
              .children(
                ...(options.onSend === undefined
                  ? []
                  : [
                      h.button
                        .attr('type', 'button')
                        .attr('data-zen-annotation-send', '')
                        .class(zenStyles.actionPrimary)
                        .on('click', options.onSend)
                        .children('Send'),
                    ]),
                h.button
                  .attr('type', 'button')
                  .attr('data-zen-annotation-delete-all', '')
                  .class(zenStyles.actionDangerGhost)
                  .on('click', options.onDeleteAll)
                  .children('Delete all'),
              ),
          ),
    )
}

export interface AnnotationSheetOptions<Msg> {
  readonly annotation: ZenAnnotationValue
  readonly indexLabel: string
  readonly sentLabel: string
  readonly answerText: string | null
  readonly onClose: () => Msg
  readonly onEdit: () => Msg
  readonly onDelete: () => Msg
  readonly onAnnotateAgain: () => Msg
}

export const renderAnnotationSheet = <Msg>(h: Html.H<Msg>, options: AnnotationSheetOptions<Msg>) => {
  const { annotation } = options
  const source = annotationSource(annotation)
  return h.section
    .attr('id', 'zen-annotation-detail')
    .attr('aria-label', 'Your annotation')
    .class(zenStyles.detailSection)
    .children(
      h.div
        .class(zenStyles.sectionHeadRow)
        .children(
          h.span.class(zenStyles.detailLabel).children(annotation.sent ? `Your annotation · ${options.sentLabel}` : 'Your annotation'),
          h.button
            .attr('type', 'button')
            .attr('id', 'zen-annotation-detail-close')
            .attr('aria-label', 'Close annotation')
            .class(zenStyles.iconButton)
            .on('click', options.onClose)
            .children(h.span.attr('aria-hidden', 'true').class(iconMasks.close)),
        ),
      h.p.class(zenStyles.detailHint).children(source === '' ? 'Annotation' : source),
      annotation.note.trim() !== '' && h.p.class(zenStyles.detailText).children(annotation.note),
      annotation.sent &&
        options.answerText !== null &&
        options.answerText.trim() !== '' &&
        h.div
          .attr('data-zen-annotation-answer', '')
          .class(zenStyles.section)
          .children(h.span.class(zenStyles.detailLabel).children('Answer'), h.p.class(zenStyles.detailHint).children(options.answerText.slice(0, 200))),
      h.span.class(zenStyles.detailMeta).children(annotation.sent ? 'Already sent' : `Goes with your next message · ${options.indexLabel}`),
      h.div
        .class(zenStyles.approvalActions)
        .children(
          ...(annotation.sent
            ? [
                h.button
                  .attr('type', 'button')
                  .attr('id', 'zen-annotation-again')
                  .class(zenStyles.actionPrimary)
                  .on('click', options.onAnnotateAgain)
                  .children('Annotate again'),
              ]
            : [
                h.button.attr('type', 'button').attr('id', 'zen-annotation-edit').class(zenStyles.actionSecondary).on('click', options.onEdit).children('Edit'),
                h.button
                  .attr('type', 'button')
                  .attr('id', 'zen-annotation-delete')
                  .class(zenStyles.actionDangerGhost)
                  .on('click', options.onDelete)
                  .children('Delete'),
              ]),
        ),
    )
}

export interface AnnotateComposerOptions<Msg> {
  readonly quote?: string
  readonly file?: string | null
  readonly line?: number | null
  readonly draft?: string
  readonly onInput: (value: string) => Msg
  readonly onCancel: () => Msg
  readonly onAdd: () => Msg
}

export const renderAnnotateComposer = <Msg>(h: Html.H<Msg>, options: AnnotateComposerOptions<Msg>) => {
  const file = options.file ?? null
  const line = options.line ?? null
  const quote = (options.quote ?? '').trim()
  const hasFile = file !== null && file !== ''
  const source = hasFile ? (line === null ? file : `${file}:${String(line)}`) : quote === '' ? 'Selected text' : quote
  return h.div
    .attr('id', 'zen-annotate-sheet')
    .class(zenStyles.detailSection)
    .children(
      h.div
        .class(zenStyles.detailTitleWrap)
        .children(
          h.span.class(zenStyles.detailLabel).children('Annotation'),
          h.span.class(zenStyles.detailText).children(source),
          hasFile && quote !== '' && h.span.class(zenStyles.detailHint).children(quote),
        ),
      h.div.class(zenStyles.searchWrap).children(
        h.input
          .attr('id', 'zen-annotate-input')
          .attr('type', 'text')
          .attr('aria-label', 'Annotation note')
          .attr('placeholder', 'Say what you think...')
          .class(zenStyles.searchInput)
          .value(options.draft ?? '')
          .on('input', ({ value }) => options.onInput(value)),
      ),
      h.div
        .class(zenStyles.approvalActions)
        .children(
          h.button
            .attr('type', 'button')
            .attr('data-zen-annotate-cancel', '')
            .class(zenStyles.actionSecondary)
            .on('click', options.onCancel)
            .children('Cancel'),
          h.button.attr('type', 'button').attr('data-zen-annotate-add', '').class(zenStyles.actionPrimary).on('click', options.onAdd).children('Add note'),
        ),
    )
}
