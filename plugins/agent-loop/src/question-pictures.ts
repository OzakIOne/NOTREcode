import type { Question } from './question-contracts.ts'

/**
 * The pictures a question carries in its own HTML (`data:` images in a preview, the question's or a choice's), in the
 * order they are met: `questions.ask` answers with their sizes, and the views open them in the gallery. A page that draws
 * itself (a chart, a mockup in markup) holds none: it stays a page.
 */

const inlinePicture = /data:image\/[\w.+-]+;base64,([\w+/]+=*)/gu
/** What a press on the page may be meant for, so nothing may lie over it. */
const pressable = /<(?:script|button|input|select|textarea|details|summary|a|iframe|video|audio)\b|\son\w+=/iu
/** What a page says or draws beside its pictures; styles and comments do not count. */
const unseen = /<!--[\s\S]*?-->|<(style|title)\b[\s\S]*?<\/\1>|<[^>]+>|&nbsp;/giu
const drawn = /<(?:svg|canvas|table)\b/iu

export interface QuestionPicture {
  /** What it stands under: the question's header, or a choice's label. */
  readonly name: string
  readonly src: string
  readonly base64: string
}

type Asked = Pick<Question, 'question' | 'header' | 'preview' | 'options'>

// oxlint-disable-next-line notrecode/no-module-state -- a cache a fresh copy rebuilds from the question it is given
const kept = new WeakMap<Asked, ReadonlyArray<QuestionPicture>>()

export class QuestionPictures {
  static readonly in = (html: string): ReadonlyArray<Omit<QuestionPicture, 'name'>> =>
    [...html.matchAll(inlinePicture)].map(found => ({ src: found[0], base64: found[1] ?? '' }))

  static readonly of = (question: Asked): ReadonlyArray<QuestionPicture> => {
    const known = kept.get(question)
    if (known !== undefined) return known
    const pictures = [
      { name: question.header ?? 'The question', html: `${question.question}\n${question.preview ?? ''}` },
      ...question.options.map(option => ({ name: option.label, html: `${option.description ?? ''}\n${option.preview ?? ''}` })),
    ].flatMap(({ name, html }) => QuestionPictures.in(html).map(picture => ({ name, ...picture })))
    kept.set(question, pictures)
    return pictures
  }

  /** The page with its pictures whole in `max` pixels of height: smaller than they are, never larger. */
  static readonly whole = (html: string, max: number): string => {
    if (QuestionPictures.in(html).length === 0) return html
    // Words beside the pictures keep two lines of the room.
    const only = QuestionPictures.only(html)
    const room = only ? max : max - 56
    // Nothing but pictures stands in the middle of its room; pictures among words stay where the words put them.
    const middle = only ? 'body{text-align:center}' : ''
    return `${html}<style>img{max-width:100%!important;max-height:${String(room)}px!important;width:auto!important;height:auto!important;object-fit:contain;vertical-align:top}${middle}</style>`
  }

  /** A page that is its pictures and nothing else: it can be drawn as them, and a press anywhere on it opens one. */
  static readonly only = (html: string): boolean =>
    QuestionPictures.in(html).length > 0 && !pressable.test(html) && !drawn.test(html) && html.replaceAll(unseen, '').trim() === ''
}
