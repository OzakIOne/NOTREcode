import { Command, Component, Mount, Subscription, UiSchema } from '@effect/ui'
import { Html, HtmlCommand, HtmlSubscription } from '@effect/ui/html'
import { type AlertDialogParts, Dialog } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { KernelClient } from '@notrecode/web-plugin/client'
import { classes, srOnly, truncate } from '@notrecode/web-plugin/design'
import { closeButton } from '@notrecode/web-plugin/dialog-chrome'
import { describeError } from '@notrecode/web-plugin/errors'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { meterBar } from '@notrecode/web-plugin/meter-bar'
import { PanelParts } from '@notrecode/web-plugin/panel'
import { ScrollPlace } from '@notrecode/web-plugin/scroll-place'
import { Effect, Match, Option, Queue, Result, Schema, Stream } from 'effect'
import { Base64 } from 'effect/encoding'
import { type ChangedArea, pictureDiff, type Raster } from '../picture-diff.ts'
import { ReviewChange, type ReviewMark, questionsMark, questionsSendReview, VisualReviews, ReviewVerdict } from '../question-contracts.ts'
import { AnswerOverlay } from './answer-overlay.ts'

/**
 * A visual review over the whole window: one change at a time, its pictures as large as the window allows, what differs
 * outlined, and an answer per change that is saved at once. After Argos' build review (the list of snapshots with their
 * state, ↑ and ↓, the overlay switch, "Submit review 2/8", the phone's toolbar at the thumb) and Lightroom's culling
 * (an answer moves on to the next picture not answered yet).
 *
 * Nothing is lost: every answer is written to the review as it is given (`questions.mark`), and kept in this browser until
 * the server confirmed it, so closing, reloading or another window shows it again, and the agent hears nothing until the person sends the review. Two windows never write
 * over each other: an answer names the saved one it was given on top of, and a refused one stays on screen.
 */

/** One picture as the page draws it: its bytes as a data URL and its own size in pixels. */
const Picture = Schema.Struct({ src: Schema.String, width: Schema.Number, height: Schema.Number })
type Picture = typeof Picture.Type

const Area = Schema.Struct({ x: Schema.Number, y: Schema.Number, width: Schema.Number, height: Schema.Number })

/** A change's pictures once read: `error` instead when one could not be. */
const Pair = Schema.Struct({
  after: Schema.NullOr(Picture),
  before: Schema.NullOr(Picture),
  diff: Schema.Literals(['none', 'sizes', 'same', 'most', 'areas']),
  areas: Schema.Array(Area),
  error: Schema.String,
})
type Pair = typeof Pair.Type

/** An answer given here and not saved yet, on top of the saved one of the time `seen`. */
const Wanted = Schema.Struct({
  verdict: ReviewVerdict,
  words: Schema.String,
  seen: Schema.NullOr(Schema.Int),
  after: Schema.String,
  before: Schema.NullOr(Schema.String),
})
type Wanted = typeof Wanted.Type

/** The answer on its way to the server, one at a time. */
const Saving = Schema.Struct({ index: Schema.Int, verdict: ReviewVerdict, words: Schema.String })

const Mark = Schema.Struct({ verdict: ReviewVerdict, words: Schema.String, after: Schema.String, before: Schema.NullOr(Schema.String), at: Schema.Int })
type Mark = typeof Mark.Type

/** An answer the server did not take, the pictures it was about, and why. */
const Refusal = Schema.Struct({
  verdict: ReviewVerdict,
  words: Schema.String,
  after: Schema.String,
  before: Schema.NullOr(Schema.String),
  message: Schema.String,
})

const Side = Schema.Literals(['before', 'after', 'both'])
type Side = typeof Side.Type

const Spot = Schema.Struct({ x: Schema.Number, y: Schema.Number })

const VisualReviewProps = Schema.Struct({
  /** The question's id. */
  id: Schema.String,
  title: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  callId: Schema.NullOr(Schema.String),
  changes: Schema.Array(ReviewChange),
  /** Still takes answers; else it shows the ones it got. */
  open: Schema.Boolean,
  /** The next visual review waiting for an answer: '' for none. */
  next: Schema.String,
})

/**
 * One review as the window draws it, from the question it is: the thread's card and the Questions panel open the same
 * component with it, so a review reads and answers the same wherever it is opened from.
 */
export const reviewProps = (options: {
  readonly id: string
  readonly title: string
  readonly threadId: string | null
  readonly callId: string | null
  readonly review: { readonly changes: ReadonlyArray<ReviewChange> }
  readonly open: boolean
  readonly next: string
}): typeof VisualReviewProps.Type => ({
  id: options.id,
  title: options.title,
  threadId: options.threadId,
  callId: options.callId,
  changes: options.review.changes,
  open: options.open,
  next: options.next,
})

export const VisualReviewMessage = UiSchema.TaggedEnum({
  Closed: {},
  Next: {},
  Picked: { index: Schema.Int },
  Stepped: { by: Schema.Int },
  /** On to the next change without an answer. */
  SteppedToMissing: {},
  Showed: { side: Side },
  ToggledOutlines: {},
  /** A press on the picture (its place), or on the button (null: the first difference). */
  ToggledZoom: { spot: Schema.NullOr(Spot) },
  ToggledList: {},
  Answered: { verdict: ReviewVerdict },
  /** The words field has the focus, or is not on screen: nothing to do. */
  Focused: {},
  Typed: { text: Schema.String },
  /** The words are done: save them and go on. */
  Done: {},
  /** Typing paused, or the person asks for another try: save what is not saved. */
  SaveNow: {},
  Saved: { index: Schema.Int, mark: Mark },
  /** The server kept another answer, or the picture was replaced: this one was not saved. */
  Refused: { index: Schema.Int, ...Refusal.fields },
  SaveFailed: { message: Schema.String },
  SaveMine: {},
  DroppedMine: {},
  /** Closing although the last answer cannot be saved. */
  Left: {},
  Send: {},
  Sent: {},
  SendFailed: { message: Schema.String },
  PairRead: { key: Schema.String, pair: Pair },
  ReadAgain: { key: Schema.String },
  Thumbnail: { id: Schema.String, src: Schema.String },
})
type VisualReviewMessage = typeof VisualReviewMessage.Type

export const VisualReviewEvents = UiSchema.TaggedEnum({
  Closed: {},
  /** The review was sent, or refused as out of date: the list behind it reads again. */
  Changed: {},
  Next: { id: Schema.String },
})

const Sides = Schema.Struct({ wide: Side, tall: Side })

const VisualReviewModel = Schema.Struct({
  index: Schema.Int,
  /** What is drawn, kept per shape: a press on a phone picture says nothing about how a wide page reads best. */
  sides: Sides,
  outlines: Schema.Boolean,
  zoom: Schema.NullOr(Spot),
  list: Schema.Boolean,
  pairs: Schema.Record(Schema.String, Pair),
  thumbnails: Schema.Record(Schema.String, Schema.String),
  /** Answers given here that the server does not hold yet, by change. */
  wanted: Schema.Record(Schema.String, Wanted),
  /** Answers the server confirmed here, until the board shows them. */
  stored: Schema.Record(Schema.String, Mark),
  /** What the person typed per change, kept when they press Good and come back. */
  words: Schema.Record(Schema.String, Schema.String),
  saving: Schema.NullOr(Saving),
  /** Answers the server did not take, each until the person saves it again or drops it. */
  refused: Schema.Array(Schema.Struct({ index: Schema.Int, ...Refusal.fields })),
  /** Why the last save or send did not go through; '' when nothing is wrong. */
  problem: Schema.String,
  /** What to do before it can be sent, said after a press on Send. */
  notice: Schema.String,
  /** What waits for the last save: sending, or closing. */
  after: Schema.Literals(['nothing', 'send', 'close']),
  sending: Schema.Boolean,
  sent: Schema.Boolean,
})
type VisualReviewModel = typeof VisualReviewModel.Type

const VisualReviewDef = Html.component({
  name: 'VisualReview',
  props: VisualReviewProps,
  model: VisualReviewModel,
  message: VisualReviewMessage,
  events: VisualReviewEvents,
})

/** The pictures of a change as one key: a replaced picture is another key, so it is read and never answered by accident. */
const pairKey = (change: ReviewChange) => `${change.after}|${change.before ?? ''}`

const samePictures = (change: ReviewChange, answer: { readonly after: string; readonly before: string | null }) =>
  change.after === answer.after && change.before === answer.before

/** The saved answer of a change: the newer of the board's and the one confirmed here, about the pictures shown now. */
const savedMark = (model: Pick<VisualReviewModel, 'stored'>, change: ReviewChange, index: number): Mark | ReviewMark | null => {
  const stored = model.stored[index]
  if (stored === undefined || !samePictures(change, stored)) return change.mark
  return change.mark !== null && change.mark.at > stored.at ? change.mark : stored
}

/** The answer a change shows: the one just given, else the saved one. */
const standing = (model: Pick<VisualReviewModel, 'stored' | 'wanted'>, change: ReviewChange, index: number) => {
  const wanted = model.wanted[index]
  return wanted !== undefined && samePictures(change, wanted) ? wanted : savedMark(model, change, index)
}

const missingOf = (model: Pick<VisualReviewModel, 'stored' | 'wanted'>, changes: ReadonlyArray<ReviewChange>): ReadonlyArray<number> =>
  changes.flatMap((change, index) => (standing(model, change, index) === null ? [index] : []))

/** Where an answer moves on to: the next change without one, wrapping round; the same one when all have one. */
const nextMissing = (model: Pick<VisualReviewModel, 'stored' | 'wanted'>, changes: ReadonlyArray<ReviewChange>, from: number): number => {
  const missing = missingOf(model, changes)
  return missing.find(index => index > from) ?? missing[0] ?? from
}

/**
 * An answer the server has not confirmed, kept in this browser too: a page that reloads or is closed while a save is under
 * way opens again with it and saves it then. One entry per change, so two windows never clear each other's.
 */
const Unsaved = Schema.fromJsonString(Schema.Struct({ ...Wanted.fields, sent: Schema.NullOr(Schema.Struct({ verdict: ReviewVerdict, words: Schema.String })) }))
const decodeUnsaved = Schema.decodeUnknownOption(Unsaved)
const encodeUnsaved = Schema.encodeSync(Unsaved)
const unsavedKey = (id: string, index: string) => `notrecode.visual-review.unsaved.${id}.${index}`

/** Follows the answers from `before` to `now`; a refused one stays until the person saves it again or drops it. */
const keepUnsaved = (id: string, before: VisualReviewModel, now: VisualReviewModel) => {
  const refused = (model: VisualReviewModel) => model.refused.map(each => String(each.index))
  try {
    for (const [index, wanted] of Object.entries(now.wanted)) {
      const sent = String(now.saving?.index) === index && now.saving !== null ? { verdict: now.saving.verdict, words: now.saving.words } : null
      globalThis.localStorage?.setItem(unsavedKey(id, index), encodeUnsaved({ ...wanted, sent }))
    }
    for (const index of [...Object.keys(before.wanted), ...refused(before)])
      if (now.wanted[index] === undefined && !refused(now).includes(index)) globalThis.localStorage?.removeItem(unsavedKey(id, index))
  } catch {
    // Storage refused: an unsaved answer lasts as long as this page.
  }
}

/** The answers an earlier page of this browser could not save. One that did arrive is what a newer one goes on top of. */
const readUnsaved = (id: string, changes: ReadonlyArray<ReviewChange>): VisualReviewModel['wanted'] =>
  Object.fromEntries(
    changes.flatMap((change, index) => {
      try {
        const kept = Option.getOrUndefined(decodeUnsaved(globalThis.localStorage?.getItem(unsavedKey(id, String(index)))))
        if (kept === undefined) return []
        const { sent, ...wanted } = kept
        const { mark } = change
        const arrived = mark !== null && sent !== null && mark.verdict === sent.verdict && mark.words === sent.words.trim()
        return [[String(index), arrived ? { ...wanted, seen: mark.at } : wanted] as const]
      } catch {
        return []
      }
    }),
  )

/**
 * The preset's phone condition, as the layout reads it (`docklayout`'s `phoneQuery`): one panel at a time, and the
 * keyboard stays down unless the person asks for it. A phone shows one picture at a time, side by side being thumbnails.
 */
export const onPhone = () => globalThis.matchMedia?.('(max-width: 767px)').matches ?? false

/** What `artifacts.get` answers for a stored picture: read by id, so this needs no contract of the store's plugin. */
const StoredPicture = Schema.Struct({ artifact: Schema.Struct({ mediaType: Schema.String }), base64: Schema.NullOr(Schema.String) })
const StoredThumbnail = Schema.Struct({
  base64: Schema.NullOr(Schema.String),
  thumbnail: Schema.NullOr(Schema.Struct({ mediaType: Schema.String })),
})

class PictureUnreadable extends Schema.TaggedError<PictureUnreadable>()('PictureUnreadable', { message: Schema.String, hint: Schema.String }) {}

const unreadable = () =>
  new PictureUnreadable({
    message: 'the browser cannot show one of these pictures',
    hint: 'Ask the agent to store it again as a PNG or WebP picture.',
  })

/** The pixels compared are at most this many a side: enough for a changed letter, and a tall page stays quick. */
const comparedSide = 2_000

/** One picture's pixels and its own size. */
const rasterOf = (bytes: Uint8Array<ArrayBuffer>, mediaType: string) =>
  Effect.acquireUseRelease(
    Effect.tryPromise({ try: () => createImageBitmap(new Blob([bytes], { type: mediaType })), catch: unreadable }),
    bitmap =>
      Effect.try({
        try: () => {
          const { width, height } = bitmap
          const scale = Math.min(1, comparedSide / Math.max(width, height))
          const canvas = new OffscreenCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)))
          const context = canvas.getContext('2d', { willReadFrequently: true })
          if (context === null) throw unreadable()
          context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
          const raster: Raster = context.getImageData(0, 0, canvas.width, canvas.height)

          return { width, height, raster }
        },
        catch: unreadable,
      }),
    bitmap => Effect.sync(() => bitmap.close()),
  )

/** One stored picture: as the page draws it, and its pixels. */
const readPicture = Effect.fn('review picture read')(function* (client: (typeof KernelClient)['Service'], id: string) {
  const stored = yield* Schema.decodeUnknownEffect(StoredPicture)(yield* client.invokeById('artifacts.get', { id, include: 'base64' }, { readOnly: true }))
  const base64 = stored.base64
  if (base64 === null) return yield* unreadable()
  const bytes = yield* Effect.fromResult(Result.mapError(Base64.decode(base64), unreadable))
  const { width, height, raster } = yield* rasterOf(new Uint8Array(bytes), stored.artifact.mediaType)

  return { picture: { src: `data:${stored.artifact.mediaType};base64,${base64}`, width, height }, raster }
})

/** What differs, by the pictures' own sizes first: scaled down to compare, two sizes a pixel apart look equal. */
const compared = (
  before: { readonly picture: Picture; readonly raster: Raster },
  after: { readonly picture: Picture; readonly raster: Raster },
): Pick<Pair, 'diff' | 'areas'> => {
  if (before.picture.width !== after.picture.width || before.picture.height !== after.picture.height) return { diff: 'sizes', areas: [] }
  const found = pictureDiff(before.raster, after.raster)
  return { diff: found.kind, areas: found.kind === 'areas' ? found.areas : [] }
}

/** Reads a change's pictures and compares them, or says why it could not. */
const readPair = ([after, before]: readonly [string, string | null]) =>
  Stream.fromEffect(
    KernelClient.use(client =>
      Effect.all({ after: readPicture(client, after), before: before === null ? Effect.succeed(null) : readPicture(client, before) }, { concurrency: 2 }).pipe(
        Effect.map((read): Pair => ({
          after: read.after.picture,
          before: read.before?.picture ?? null,
          error: '',
          ...(read.before === null ? { diff: 'none', areas: [] } : compared(read.before, read.after)),
        })),
        Effect.catch(error => Effect.succeed<Pair>({ after: null, before: null, diff: 'none', areas: [], error: describeError(error) })),
        Effect.map(pair => VisualReviewMessage.PairRead({ key: `${after}|${before ?? ''}`, pair })),
      ),
    ),
  )

/** `questions.mark` for one change. */
export class SaveMark extends Command.Service<SaveMark>()('visual-review/SaveMark', {
  args: { id: Schema.String, change: Schema.Int, ...Wanted.fields },
  success: VisualReviewMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return input =>
        client.invoke(questionsMark, input).pipe(
          Effect.match({
            onSuccess: question => {
              const mark = question.review?.changes[input.change]?.mark ?? null
              return mark === null
                ? VisualReviewMessage.SaveFailed({ message: 'the server did not confirm this answer' })
                : VisualReviewMessage.Saved({
                    index: input.change,
                    mark: { verdict: mark.verdict, words: mark.words, after: mark.after, before: mark.before, at: mark.at },
                  })
            },
            onFailure: error =>
              error._tag === 'QuestionRefused'
                ? VisualReviewMessage.Refused({
                    index: input.change,
                    verdict: input.verdict,
                    words: input.words,
                    after: input.after,
                    before: input.before,
                    message: describeError(error),
                  })
                : VisualReviewMessage.SaveFailed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `questions.sendReview`, shown settled at once in every view of the question. */
export class SendReview extends Command.Service<SendReview>()('visual-review/SendReview', {
  args: {
    id: Schema.String,
    threadId: Schema.NullOr(Schema.String),
    callId: Schema.NullOr(Schema.String),
    seen: Schema.Array(Schema.NullOr(Schema.Int)),
    selected: Schema.String,
    custom: Schema.NullOr(Schema.String),
  },
  success: VisualReviewMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ id, threadId, callId, seen, selected, custom }) =>
        AnswerOverlay.answerOptimistically({
          client,
          answers: [{ id, threadId, callId, selected: [selected], custom: custom ?? '' }],
          write: client.invoke(questionsSendReview, { id, seen }),
        }).pipe(
          Effect.match({
            onSuccess: () => VisualReviewMessage.Sent(),
            onFailure: error => VisualReviewMessage.SendFailed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** Typed words are saved once typing rests, so a closed laptop loses at most the last word. */
export const SaveSoon = Command.make('VisualReviewSaveSoon', { args: {}, mode: 'switch' }, () =>
  Effect.sleep('600 millis').pipe(Effect.as(VisualReviewMessage.SaveNow())),
)

/** The list's small pictures, each shown as it arrives; one that cannot be read keeps its empty box. */
const readThumbnails = ([ids]: readonly [string]) =>
  Stream.unwrap(
    KernelClient.use(client =>
      Effect.succeed(
        Stream.fromIterable(ids.split(' ')).pipe(
          Stream.mapEffect(
            id =>
              client.invokeById('artifacts.get', { id, include: 'thumbnail' }, { readOnly: true }).pipe(
                Effect.flatMap(answer => Schema.decodeUnknownEffect(StoredThumbnail)(answer)),
                Effect.map(({ thumbnail, base64 }) => (thumbnail === null || base64 === null ? '' : `data:${thumbnail.mediaType};base64,${base64}`)),
                Effect.orElseSucceed(() => ''),
                Effect.map(src => VisualReviewMessage.Thumbnail({ id, src })),
              ),
            { concurrency: 4 },
          ),
        ),
      ),
    ),
  )

/** The words field: it takes the focus on the press that opens it, never on walking past. */
const Words = Html.ref('VisualReviewWords', 'textarea')
const focusWords = HtmlCommand.focus(Words, () => VisualReviewMessage.Focused())

/**
 * The pictures' own scroll: a press on one asks for real size around that place, and each change opens at `spot` (its
 * first difference) when that is out of sight, or at the top.
 */
export const Stage = Mount.makeStream(
  'VisualReviewStage',
  { args: { view: Schema.String, spot: Schema.NullOr(Spot), centre: Schema.Boolean } },
  (stage: HTMLElement, _, changes) =>
    Stream.callback<ReturnType<typeof VisualReviewMessage.ToggledZoom>>(queue =>
      Effect.gen(function* () {
        const pressed = (event: MouseEvent) => {
          const picture = event.target instanceof Element ? event.target.closest('[data-review-picture]') : null
          if (picture === null) return
          const box = picture.getBoundingClientRect()
          const spot = { x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height }
          Queue.offerUnsafe(queue, VisualReviewMessage.ToggledZoom({ spot }))
        }
        yield* Effect.acquireRelease(
          Effect.sync(() => stage.addEventListener('click', pressed)),
          () => Effect.sync(() => stage.removeEventListener('click', pressed)),
        )
        let shown = ''
        yield* Stream.runForEach(changes, ({ view, spot, centre }) =>
          Effect.sync(() => {
            if (view === shown) return
            shown = view
            const picture = stage.querySelector('[data-review-picture]')
            const show = (left: number, top: number) => {
              stage.scrollLeft = left
              ScrollPlace.to(stage, top)
            }
            if (picture === null || spot === null) return show(0, 0)
            const box = picture.getBoundingClientRect()
            const frame = stage.getBoundingClientRect()
            const left = stage.scrollLeft + box.left - frame.left + spot.x * box.width
            const top = stage.scrollTop + box.top - frame.top + spot.y * box.height
            const away = top > stage.clientHeight * 0.85 || left > stage.clientWidth
            if (centre || away) show(left - stage.clientWidth / 2, top - stage.clientHeight / 2)
            else show(0, 0)
          }),
        )
        return yield* Effect.never
      }),
    ),
)

const styles = {
  viewport: css.class({ position: 'fixed', inset: 0, zIndex: 100, display: 'flex' }),
  popup: css.class({
    flex: '1 1 auto',
    minWidth: 0,
    display: 'flex',
    flexDirection: 'column',
    backgroundColor: 'bg',
    color: 'fg',
    outline: 'none',
    $raw: { paddingBottom: 'env(safe-area-inset-bottom, 0px)', paddingTop: 'env(safe-area-inset-top, 0px)' },
  }),
  bar: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    flex: 'none',
    minHeight: '48px',
    paddingInline: 1.5,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    phone: { paddingInline: 0.5, gap: 0.5 },
  }),
  barTitle: css.class({ flex: '1 1 0', margin: 0, fontSize: 'base', fontWeight: 'semibold', phone: { display: 'none' } }),
  /** On a phone the list hides behind "2 of 14", in the bar's middle, with how many are answered under it. */
  listButton: css.class({ display: 'none', phone: { display: 'inline-flex', flex: '1 1 auto' } }),
  place: css.class({ display: 'flex', flexDirection: 'column', alignItems: 'center', lineHeight: 'snug', fontVariantNumeric: 'tabular-nums' }),
  placeAnswered: css.class({ fontSize: 'xs', fontWeight: 'normal', color: 'fg-muted' }),
  /** Above the list and always in sight: how far the sitting is, and the way to what is left. */
  progress: css.class({
    flex: 'none',
    display: 'flex',
    flexDirection: 'column',
    gap: 0.75,
    paddingInline: 1.75,
    paddingBlock: 1.25,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
  }),
  progressLine: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, minHeight: '28px', fontSize: 'sm' }),
  progressCount: css.class({ fontWeight: 'semibold', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }),
  position: css.class({ fontSize: 'sm', color: 'fg-muted', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', phone: { display: 'none' } }),
  keys: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.5,
    fontSize: 'xs',
    color: 'fg-muted',
    whiteSpace: 'nowrap',
    phone: { display: 'none' },
    touch: { display: 'none' },
  }),
  /** A tool that is on has a ticked box; only the chosen view is filled, so the two never look the same. */
  tick: css.class({
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    boxSizing: 'border-box',
    width: '14px',
    height: '14px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'fg-muted',
    borderRadius: 'xs',
    '&[data-on="true"]': { backgroundColor: 'fg', borderColor: 'fg', color: 'bg' },
  }),
  tickMark: css.class({ width: '10px', height: '10px' }),
  main: css.class({ position: 'relative', display: 'flex', flex: '1 1 0', minHeight: 0 }),
  list: css.class({ flex: '1 1 0', minHeight: 0, margin: 0, padding: 1, listStyle: 'none', overflowY: 'auto' }),
  side: css.class({
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    flex: 'none',
    width: '288px',
    borderInlineEndWidth: '1px',
    borderInlineEndStyle: 'solid',
    borderInlineEndColor: 'border',
    backgroundColor: 'bg',
    phone: { display: 'none', '&[data-open="true"]': { display: 'flex', position: 'absolute', inset: 0, zIndex: 2, width: '100%', borderInlineEndWidth: 0 } },
  }),
  item: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    boxSizing: 'border-box',
    width: '100%',
    minHeight: '56px',
    padding: 0.75,
    border: 'none',
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'start',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    '&[aria-current="true"]': { backgroundColor: 'bg-hover', fontWeight: 'semibold' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'accent', outlineOffset: '-2px' },
  }),
  thumbnail: css.class({
    flex: 'none',
    width: '64px',
    height: '44px',
    objectFit: 'cover',
    objectPosition: 'top',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
    backgroundColor: 'bg-muted',
  }),
  itemText: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, minWidth: 0, flex: '1 1 0' }),
  itemTitle: css.class({ $raw: { display: '-webkit-box', WebkitLineClamp: '2', WebkitBoxOrient: 'vertical', overflow: 'hidden' }, lineHeight: 'snug' }),
  state: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.5,
    fontSize: 'xs',
    fontWeight: 'normal',
    color: 'fg-muted',
    '&[data-state="good"]': { color: 'success' },
    '&[data-state="change"]': { color: 'warning' },
    '&[data-state="again"]': { color: 'accent' },
  }),
  stateIcon: css.class({ width: '12px', height: '12px' }),
  /** The person's own words, so a look at the list says what they asked for. */
  itemWords: css.class({
    $raw: { display: '-webkit-box', WebkitLineClamp: '2', WebkitBoxOrient: 'vertical', overflow: 'hidden' },
    fontSize: 'xs',
    fontWeight: 'normal',
    lineHeight: 'snug',
    color: 'fg-muted',
    overflowWrap: 'anywhere',
  }),
  change: css.class({ display: 'flex', flexDirection: 'column', flex: '1 1 0', minWidth: 0, minHeight: 0 }),
  about: css.class({
    flex: 'none',
    display: 'flex',
    flexDirection: 'column',
    gap: 0.25,
    paddingInline: 2,
    paddingBlock: 1,
    phone: { paddingInline: 1.5, paddingBlock: 0.75 },
  }),
  title: css.class({ margin: 0, fontSize: 'lg', fontWeight: 'semibold', lineHeight: 'snug' }),
  note: css.class({ margin: 0, fontSize: 'sm', color: 'fg-muted', maxHeight: '4.5em', overflowY: 'auto' }),
  replaced: css.class({ margin: 0, fontSize: 'sm', color: 'accent' }),
  /** The pictures' box: their sizes are counted from it, so nothing is measured in script. */
  stage: css.class({
    flex: '1 1 0',
    minHeight: 0,
    overflow: 'auto',
    containerType: 'size',
    backgroundColor: 'bg-muted',
    outline: 'none',
    _focusVisible: { $raw: { boxShadow: 'inset 0 0 0 1px var(--notre-color-accent)' } },
  }),
  columns: css.class({
    boxSizing: 'border-box',
    display: 'flex',
    justifyContent: 'safe center',
    alignItems: 'flex-start',
    gap: 2,
    minHeight: '100%',
    width: 'max-content',
    minWidth: '100%',
    padding: 2,
    phone: { padding: 0, flexDirection: 'column', justifyContent: 'flex-start', alignItems: 'center', gap: 0 },
  }),
  figure: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, margin: 0, flex: 'none' }),
  caption: css.class({ fontSize: 'xs', fontWeight: 'semibold', color: 'fg-muted' }),
  /**
   * The picture's width: whole in the stage, but never under 70 % of its own size when the stage is only too short (it
   * scrolls then), and never over twice it. `--notre-review-side` is the room one picture has across.
   */
  picture: css.class({
    position: 'relative',
    cursor: 'zoom-in',
    $raw: {
      '--notre-review-side': 'calc(100cqw - 32px)',
      '--notre-review-fit':
        'min(var(--natural) * 2px, max(min(var(--notre-review-side), (100cqh - 32px) * var(--ratio)), min(var(--notre-review-side), var(--natural) * 0.7px)))',
      width: 'var(--notre-review-fit)',
      aspectRatio: 'var(--ratio)',
    },
    '&[data-both="true"]': {
      $raw: {
        '--notre-review-side': 'calc(50cqw - 24px)',
        '--notre-review-fit':
          'min(var(--natural) * 2px, max(min(var(--notre-review-side), (100cqh - 56px) * var(--ratio)), min(var(--notre-review-side), var(--natural) * 0.7px)))',
      },
    },
    phone: { $raw: { '--notre-review-fit': 'min(100cqw, var(--natural) * 2px)' } },
    '&[data-zoomed="true"]': { cursor: 'zoom-out', $raw: { width: 'max(var(--natural) * 1px, var(--notre-review-fit) * 1.6)' } },
  }),
  /** Before and after lie on each other, so switching never blinks or moves. */
  image: css.class({ position: 'absolute', inset: 0, display: 'block', width: '100%', height: '100%', '&[data-shown="false"]': { visibility: 'hidden' } }),
  /** On a phone a wide picture is small: the change at its real size fills the room under it. */
  closeUp: css.class({
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    gap: 0.5,
    flex: '1 0 200px',
    alignSelf: 'stretch',
    margin: 0,
    padding: 1,
  }),
  closeUpBox: css.class({ position: 'relative', flex: '1 1 0', overflow: 'hidden' }),
  /** The whole picture at its real size, moved until the change is in the middle, and never past its own edge. */
  closeUpSheet: css.class({
    position: 'absolute',
    $raw: {
      width: 'calc(var(--natural) * 1px)',
      height: 'calc(var(--tall) * 1px)',
      left: 'min(0px, max(100% - var(--natural) * 1px, 50% - var(--x) * var(--natural) * 1px))',
      top: 'min(0px, max(100% - var(--tall) * 1px, 50% - var(--y) * var(--tall) * 1px))',
    },
  }),
  outline: css.class({
    position: 'absolute',
    boxSizing: 'border-box',
    borderWidth: '2px',
    borderStyle: 'solid',
    borderColor: 'accent',
    borderRadius: 'sm',
    pointerEvents: 'none',
    // A light edge outside it, so it shows on a picture of the accent's own colour.
    $raw: { boxShadow: '0 0 0 1px var(--notre-color-bg)' },
  }),
  waiting: css.class({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 1,
    height: '100%',
    padding: 2,
    fontSize: 'sm',
    color: 'fg-muted',
    textAlign: 'center',
  }),
  words: css.class({ flex: 'none', display: 'flex', alignItems: 'flex-end', gap: 1, paddingInline: 2, paddingTop: 1, phone: { paddingInline: 1 } }),
  field: css.class({
    boxSizing: 'border-box',
    flex: '1 1 0',
    minWidth: 0,
    minHeight: '56px',
    maxHeight: '160px',
    padding: 1,
    resize: 'vertical',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'field-edge',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    phone: { fontSize: 'field' },
  }),
  tools: css.class({
    flex: 'none',
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    paddingInline: 2,
    paddingBlock: 1,
    phone: { flexWrap: 'wrap', paddingInline: 1, paddingBlock: 0.75, gap: 0.5 },
  }),
  look: css.class({ display: 'flex', alignItems: 'center', gap: 1, flex: '1 1 auto', minWidth: 0, phone: { flex: '1 0 100%', gap: 0.5 } }),
  answers: css.class({ display: 'flex', alignItems: 'center', gap: 1, phone: { flex: '1 0 100%', gap: 0.5 } }),
  answer: css.class({
    phone: { flex: '1 1 0' },
    // The given answer has the colour it has in the list; the accent is left to "Send review".
    '&[aria-pressed="true"][data-review-answer="good"]': { borderColor: 'success', color: 'success' },
    '&[aria-pressed="true"][data-review-answer="change"]': { borderColor: 'warning', color: 'warning' },
  }),
  says: css.class({ fontSize: 'xs', color: 'fg-muted', minWidth: 0 }),
  key: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: '16px',
    height: '16px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'currentColor',
    borderRadius: 'xs',
    fontSize: '2xs',
    lineHeight: 'none',
    opacity: 0.6,
    phone: { display: 'none' },
    touch: { display: 'none' },
  }),
  message: css.class({
    flex: 'none',
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 1,
    margin: 0,
    paddingInline: 2,
    paddingBlock: 0.75,
    fontSize: 'sm',
    backgroundColor: 'bg-muted',
    '&[data-tone="problem"]': { color: 'danger-ink' },
  }),
  sent: css.class({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 1.5,
    flex: '1 1 0',
    padding: 3,
    textAlign: 'center',
  }),
} as const

const stateWords = { good: 'Good', change: 'Change this', again: 'New picture, look again', none: 'Not answered' } as const
const stateIcons = { good: iconMasks.check, change: iconMasks.pencil, again: iconMasks.refresh, none: '' } as const

const stateOf = (model: VisualReviewModel, change: ReviewChange, index: number): keyof typeof stateWords =>
  standing(model, change, index)?.verdict ?? (change.replaced === null ? 'none' : 'again')

const diffWords = {
  none: 'New: there is no picture before',
  sizes: 'Sizes differ, so nothing is outlined',
  same: 'No visible difference found',
  most: 'Most of the picture changed',
  areas: '',
} as const

const shapeOf = (pair: Pair | undefined): 'wide' | 'tall' =>
  pair !== undefined && pair.after !== null && pair.after.height > pair.after.width ? 'tall' : 'wide'

/** Before and after beside each other suits tall pictures on a wide window; anything else is larger in one place. */
const drawnSide = (model: VisualReviewModel, pair: Pair | undefined): Side => {
  if (pair?.before === null || pair?.before === undefined) return 'after'
  const side = model.sides[shapeOf(pair)]
  return side === 'both' && (model.zoom !== null || onPhone()) ? 'after' : side
}

const percent = (part: number) => `${String(part * 100)}%`
/** An outline's distance from the picture's edge: a little outside the change, never outside the picture. */
const around = (part: number) => `max(0px, ${percent(part)} - 6px)`

const centreOf = (area: ChangedArea | undefined) => (area === undefined ? null : { x: area.x + area.width / 2, y: area.y + area.height / 2 })

const plural = (count: number, one: string, many: string) => `${String(count)} ${count === 1 ? one : many}`

export const VisualReviewNoDeps = VisualReviewDef.make({
  init: $ => {
    const wanted = $.props.open ? readUnsaved($.props.id, $.props.changes) : {}
    const first = $.props.changes.findIndex((change, index) => change.mark === null && wanted[index] === undefined)
    const started = $.set({
      index: Math.max(0, first),
      sides: { wide: 'after', tall: 'both' },
      outlines: true,
      zoom: null,
      list: false,
      pairs: {},
      thumbnails: {},
      wanted,
      stored: {},
      words: {},
      saving: null,
      refused: [],
      problem: '',
      notice: '',
      after: 'nothing',
      sending: false,
      sent: false,
    })
    return Object.keys(wanted).length === 0 ? started : started.run(SaveSoon.make())
  },
  update: ($, message) => {
    const { changes } = $.props
    type Patch = Partial<VisualReviewModel>
    /** Moves to a change: fitted again. */
    /** A change opens on its new picture, never on the "before" the last one was left on. */
    const opened = (side: Side): Side => (side === 'before' ? 'after' : side)
    const at = (index: number): Patch => ({
      index,
      sides: { wide: opened($.model.sides.wide), tall: opened($.model.sides.tall) },
      zoom: null,
      list: false,
      notice: '',
    })
    /**
     * Applies `patch`, then does what is due: saves one answer the server does not hold (one at a time, so each names the
     * one before it), and once none is left, sends or closes when that waits.
     */
    const settle = (patch: Patch) => {
      const model = { ...$.model, ...patch }
      if (model.saving !== null || model.sending) {
        keepUnsaved($.props.id, $.model, model)
        return $.evolve(patch)
      }
      const due = Object.entries(model.wanted)[0]
      if (due !== undefined) {
        const [index, wanted] = due
        const saving = { index: Number(index), verdict: wanted.verdict, words: wanted.words }
        keepUnsaved($.props.id, $.model, { ...model, saving })
        return $.evolve({ ...patch, saving, problem: '' }).run(SaveMark.make({ id: $.props.id, change: Number(index), ...wanted }))
      }
      keepUnsaved($.props.id, $.model, model)
      if (model.after === 'close') return $.evolve({ ...patch, after: 'nothing' }).emit(VisualReviewEvents.Closed())
      if (model.after !== 'send') return $.evolve(patch)
      const marks = changes.map((change, index) => savedMark(model, change, index))
      const said = VisualReviews.summary(changes.map((change, index) => ({ title: change.title, mark: marks[index] ?? null })))
      return $.evolve({ ...patch, after: 'nothing', sending: true, problem: '' }).run(
        SendReview.make({
          id: $.props.id,
          threadId: $.props.threadId,
          callId: $.props.callId,
          seen: marks.map(mark => mark?.at ?? null),
          selected: said.selected,
          custom: said.custom,
        }),
      )
    }
    /** The answer `verdict` with `words` for a change, on top of the saved one the person sees. */
    const wanting = (index: number, verdict: Wanted['verdict'], words: string): VisualReviewModel['wanted'] => {
      const change = changes[index]
      if (change === undefined) return $.model.wanted
      const saved = savedMark($.model, change, index)
      const { [index]: held, ...rest } = $.model.wanted
      if ($.model.saving === null && saved?.verdict === verdict && saved.words === words.trim()) return rest
      return { ...rest, [index]: { verdict, words, seen: held?.seen ?? saved?.at ?? null, after: change.after, before: change.before } }
    }
    const wordsAt = (index: number) => {
      const change = changes[index]
      return $.model.words[index] ?? (change === undefined ? '' : (standing($.model, change, index)?.words ?? ''))
    }

    return Match.valueTags(message, {
      Closed: () => settle({ after: 'close' }),
      Next: () => ($.props.next === '' ? $ : $.emit(VisualReviewEvents.Next({ id: $.props.next }))),
      Picked: ({ index }) => settle(at(index)),
      Stepped: ({ by }) => {
        const index = Math.min(changes.length - 1, Math.max(0, $.model.index + by))
        return index === $.model.index ? $ : settle(at(index))
      },
      SteppedToMissing: () => settle(at(nextMissing($.model, changes, $.model.index))),
      Showed: ({ side }) => {
        const change = changes[$.model.index]
        const shape = shapeOf(change === undefined ? undefined : $.model.pairs[pairKey(change)])
        return $.evolve({ sides: { ...$.model.sides, [shape]: side }, zoom: side === 'both' ? null : $.model.zoom })
      },
      ToggledOutlines: () => $.evolve({ outlines: !$.model.outlines }),
      ToggledZoom: ({ spot }) => {
        if ($.model.zoom !== null) return $.evolve({ zoom: null })
        const change = changes[$.model.index]
        const area = change === undefined ? undefined : $.model.pairs[pairKey(change)]?.areas[0]
        return $.evolve({ zoom: spot ?? centreOf(area) ?? { x: 0.5, y: 0 } })
      },
      ToggledList: () => $.evolve({ list: !$.model.list }),
      Answered: ({ verdict }) => {
        if (!$.props.open || $.model.sending || $.model.sent) return $
        const index = $.model.index
        if (verdict === 'change') return settle({ wanted: wanting(index, 'change', wordsAt(index)), notice: '' }).run(focusWords)
        const change = changes[index]
        // Words typed for this change stay with the page: "Change this" brings them back.
        const words = change === undefined ? $.model.words : { ...$.model.words, [index]: wordsAt(index) }
        const wanted = wanting(index, 'good', '')
        return settle({ ...at(nextMissing({ stored: $.model.stored, wanted }, changes, index)), wanted, words })
      },
      Focused: () => $,
      Typed: ({ text }) => {
        const index = $.model.index
        const patch = { words: { ...$.model.words, [index]: text }, wanted: wanting(index, 'change', text) }
        keepUnsaved($.props.id, $.model, { ...$.model, ...patch })
        return $.evolve(patch).run(SaveSoon.make())
      },
      Done: () => settle(at(nextMissing($.model, changes, $.model.index))),
      SaveNow: () => settle({}),
      Saved: ({ index, mark }) => {
        const held = $.model.wanted[index]
        const { [index]: _, ...rest } = $.model.wanted
        const agrees = held === undefined || (held.verdict === mark.verdict && held.words.trim() === mark.words)
        // Changed again while it was being saved: the next save goes on top of this one.
        const wanted = agrees ? rest : { ...rest, [index]: { ...held, seen: mark.at } }
        return settle({ saving: null, stored: { ...$.model.stored, [index]: mark }, wanted, problem: '' })
      },
      Refused: ({ index, verdict, words, after, before, message }) => {
        const { [index]: _, ...wanted } = $.model.wanted
        const refused = [...$.model.refused.filter(each => each.index !== index), { index, verdict, words, after, before, message }]
        return settle({ saving: null, wanted, after: 'nothing', refused }).emit(VisualReviewEvents.Changed())
      },
      SaveFailed: ({ message }) => $.evolve({ saving: null, after: 'nothing', problem: message }),
      SaveMine: () => {
        const [mine, ...refused] = $.model.refused
        if (mine === undefined) return $
        const change = changes[mine.index]
        const words = { ...$.model.words, [mine.index]: mine.words }
        // An answer is only ever about pictures the person saw: with a new one, they look first and answer again.
        if (change === undefined || !samePictures(change, mine))
          return settle({ ...at(mine.index), refused, words, notice: 'This picture is new: look at it, then answer again.' })
        return settle({ ...at(mine.index), refused, words, wanted: wanting(mine.index, mine.verdict, mine.words) })
      },
      DroppedMine: () => {
        const [mine, ...refused] = $.model.refused
        if (mine === undefined) return $
        const { [mine.index]: _, ...words } = $.model.words
        return settle({ ...at(mine.index), refused, words })
      },
      Left: () => {
        keepUnsaved($.props.id, $.model, { ...$.model, wanted: {} })
        return $.evolve({ wanted: {} }).emit(VisualReviewEvents.Closed())
      },
      Send: () => {
        if (!$.props.open || $.model.sending || $.model.sent) return $
        const missing = missingOf($.model, changes)
        const first = missing[0]
        if (first !== undefined)
          return settle({
            ...at(missing.find(index => index >= $.model.index) ?? first),
            notice: `${plural(missing.length, 'change has', 'changes have')} no answer yet: press Good or Change this on each, then send.`,
          })
        return settle({ after: 'send', notice: '' })
      },
      Sent: () => $.evolve({ sending: false, sent: true, list: false }).emit(VisualReviewEvents.Changed()),
      SendFailed: ({ message }) => $.evolve({ sending: false, problem: message }).emit(VisualReviewEvents.Changed()),
      PairRead: ({ key, pair }) => $.evolve({ pairs: { ...$.model.pairs, [key]: pair } }),
      ReadAgain: ({ key }) => {
        const { [key]: _, ...pairs } = $.model.pairs
        return $.evolve({ pairs })
      },
      Thumbnail: ({ id, src }) => (src === '' ? $ : $.evolve({ thumbnails: { ...$.model.thumbnails, [id]: src } })),
    })
  },
  subscriptions: ({ model, props }) => {
    const { changes } = props
    // The change on screen, then its neighbours, one read at a time: walking on finds the next pictures ready.
    const near = [model.index, model.index + 1, model.index - 1].flatMap(index => changes[index] ?? [])
    const unread = near.find(change => model.pairs[pairKey(change)] === undefined)
    return [
      Subscription.make('thumbnails', [[...new Set(changes.map(change => change.after))].join(' ')] as const, readThumbnails),
      unread !== undefined && Subscription.make('pictures', [unread.after, unread.before] as const, readPair),
      !model.sent &&
        HtmlSubscription.shortcuts([
          { key: 'ArrowDown', message: VisualReviewMessage.Stepped({ by: 1 }) },
          { key: 'ArrowUp', message: VisualReviewMessage.Stepped({ by: -1 }) },
          { key: 'j', message: VisualReviewMessage.Stepped({ by: 1 }) },
          { key: 'k', message: VisualReviewMessage.Stepped({ by: -1 }) },
          { key: 'n', message: VisualReviewMessage.SteppedToMissing() },
          { key: 'ArrowLeft', message: VisualReviewMessage.Showed({ side: 'before' }) },
          { key: 'ArrowRight', message: VisualReviewMessage.Showed({ side: 'after' }) },
          { key: 'o', message: VisualReviewMessage.ToggledOutlines() },
          { key: 'z', message: VisualReviewMessage.ToggledZoom({ spot: null }) },
          { key: 'g', message: VisualReviewMessage.Answered({ verdict: 'good' }) },
          { key: 'c', message: VisualReviewMessage.Answered({ verdict: 'change' }) },
        ]),
    ]
  },
  view: (h, model) => {
    const { changes, title, open, next } = h.props
    const change = changes[model.index]
    const pair = change === undefined ? undefined : model.pairs[pairKey(change)]
    const answered = changes.length - missingOf(model, changes).length
    const icon = (glyph: string) => h.span.class(glyph).attr('aria-hidden', 'true')
    const key = (name: string) => h.span.class(styles.key).attr('aria-hidden', 'true').children(name)
    const press = (kind: keyof typeof buttonClasses, message: VisualReviewMessage) =>
      h.button.attr('type', 'button').class(buttonClasses[kind]).on('click', message)

    const tick = (on: boolean) =>
      h.span
        .class(styles.tick)
        .attr('data-on', String(on))
        .attr('aria-hidden', 'true')
        .children(on && icon(`${iconMasks.check} ${styles.tickMark}`))

    const itemView = (each: ReviewChange, index: number) => {
      const state = stateOf(model, each, index)
      const small = model.thumbnails[each.after]
      const words = state === 'change' ? (standing(model, each, index)?.words.trim() ?? '') : ''
      return h.li.key(String(index)).children(
        h.button
          .attr('type', 'button')
          .class(styles.item)
          .attr('data-review-item', String(index))
          .attr('aria-current', index === model.index ? 'true' : undefined)
          .on('click', VisualReviewMessage.Picked({ index }))
          .children(
            small === undefined
              ? h.span.key('empty').class(styles.thumbnail).attr('aria-hidden', 'true')
              : h.img.key('small').class(styles.thumbnail).attr('src', small).attr('alt', ''),
            h.span.class(styles.itemText).children(
              h.span.class(styles.itemTitle).children(each.title),
              h.span
                .class(styles.state)
                .attr('data-state', state)
                .children(stateIcons[state] !== '' && icon(`${stateIcons[state]} ${styles.stateIcon}`), stateWords[state]),
              words !== '' && h.span.class(styles.itemWords).attr('data-review-item-words', '').children(words),
            ),
          ),
      )
    }

    const outlinesView = (pictures: Pair, marker: 'data-review-area' | 'data-review-close-up-area') =>
      model.outlines
        ? pictures.areas.map((area, index) =>
            h.span
              .key(`area-${String(index)}`)
              .class(styles.outline)
              .attr(marker, String(index))
              .attr('aria-hidden', 'true')
              .style({ left: around(area.x), top: around(area.y), right: around(1 - area.x - area.width), bottom: around(1 - area.y - area.height) }),
          )
        : []

    const pictureView = (side: 'before' | 'after', drawn: Side, pictures: Pair) => {
      const shown = side === 'before' ? pictures.before : pictures.after
      if (shown === null || change === undefined) return null
      // In one place both pictures of the same size are there, one hidden: switching moves nothing.
      const under = side === 'before' ? pictures.after : pictures.before
      const together = drawn !== 'both' && under !== null && under.width === shown.width && under.height === shown.height
      const image = (picture: Picture, which: 'before' | 'after') =>
        h.img
          .key(which)
          .class(styles.image)
          .attr('src', picture.src)
          .attr('alt', `${change.title}, ${which}`)
          .attr('data-review-side', which)
          .attr('data-shown', String(which === side))
          .attr('draggable', 'false')
      return h.figure
        .key(drawn === 'both' ? side : 'one')
        .class(styles.figure)
        .children(
          drawn === 'both' && h.figcaption.class(styles.caption).children(side === 'before' ? 'Before' : 'After'),
          h.div
            .class(styles.picture)
            .style({ '--natural': String(shown.width), '--ratio': String(shown.width / shown.height) })
            .attr('data-review-picture', side)
            .attr('data-both', String(drawn === 'both'))
            .attr('data-zoomed', String(model.zoom !== null))
            .children(
              ...(together ? [image(side === 'before' ? shown : under, 'before'), image(side === 'before' ? under : shown, 'after')] : [image(shown, side)]),
              ...outlinesView(pictures, 'data-review-area'),
            ),
        )
    }

    /** The first difference at its real size, under a wide picture on a phone; Before and After switch it too. */
    const closeUpView = (side: 'before' | 'after', pictures: Pair) => {
      const spot = centreOf(pictures.areas[0])
      const { before, after } = pictures
      if (!onPhone() || model.zoom !== null || spot === null || before === null || after === null || after.width <= after.height) return null
      return h.figure
        .key('close-up')
        .class(styles.closeUp)
        .attr('data-review-close-up', side)
        .children(
          h.figcaption.class(styles.caption).children('The change at its real size'),
          h.div.class(styles.closeUpBox).children(
            h.div
              .class(styles.closeUpSheet)
              .style({ '--natural': String(after.width), '--tall': String(after.height), '--x': String(spot.x), '--y': String(spot.y) })
              .children(
                ...(['before', 'after'] as const).map(which =>
                  h.img
                    .key(which)
                    .class(styles.image)
                    .attr('src', (which === 'before' ? before : after).src)
                    .attr('alt', '')
                    .attr('data-shown', String(which === side))
                    .attr('draggable', 'false'),
                ),
                ...outlinesView(pictures, 'data-review-close-up-area'),
              ),
          ),
        )
    }

    const stageView = (each: ReviewChange) => {
      const drawn = drawnSide(model, pair)
      const first = centreOf(pair?.areas[0])
      return h.div
        .key('stage')
        .class(styles.stage)
        .attr('data-review-stage', '')
        .attr('tabindex', '0')
        .attr('role', 'group')
        .attr('aria-label', `Pictures of ${each.title}`)
        .onMount(
          Stage({
            view: `${pairKey(each)} ${pair === undefined ? 'reading' : 'read'} ${model.zoom === null ? 'fit' : `${String(model.zoom.x)},${String(model.zoom.y)}`}`,
            spot: model.zoom ?? first,
            centre: model.zoom !== null,
          }),
        )
        .children(
          pair === undefined
            ? h.p.key('reading').class(styles.waiting).attr('role', 'status').children('Reading the pictures…')
            : pair.error !== ''
              ? h.div
                  .key('error')
                  .class(styles.waiting)
                  .attr('role', 'alert')
                  .children(
                    `These pictures could not be read: ${pair.error}`,
                    press('secondarySm', VisualReviewMessage.ReadAgain({ key: pairKey(each) }))
                      .attr('data-review-retry', '')
                      .children('Try again'),
                  )
              : h.div
                  .key(pairKey(each))
                  .class(styles.columns)
                  .children(
                    drawn !== 'after' && pictureView('before', drawn, pair),
                    drawn !== 'before' && pictureView('after', drawn, pair),
                    drawn !== 'both' && closeUpView(drawn, pair),
                  ),
        )
    }

    /** What the person is told besides the pictures: a refused answer first, then a failed save, then what is still missing. */
    const messageView = () => {
      const mine = model.refused[0]
      const about = mine === undefined ? undefined : changes[mine.index]
      if (mine !== undefined)
        return h.div
          .key('refused')
          .class(styles.message)
          .attr('role', 'alert')
          .attr('data-review-refused', '')
          .children(
            `${about?.title ?? 'This change'}: ${mine.message} Your answer was “${stateWords[mine.verdict]}”${mine.words === '' ? '' : `: ${mine.words}`}.`,
            open &&
              press('secondarySm', VisualReviewMessage.SaveMine())
                .attr('data-review-mine', '')
                .children(about !== undefined && samePictures(about, mine) ? 'Save mine instead' : 'Look at the new picture'),
            press('ghostSm', VisualReviewMessage.DroppedMine()).attr('data-review-theirs', '').children('Keep the saved one'),
          )
      if (model.problem !== '')
        return h.div
          .key('problem')
          .class(styles.message)
          .attr('data-tone', 'problem')
          .attr('role', 'alert')
          .attr('data-review-problem', '')
          .children(
            Object.keys(model.wanted).length > 0 ? `Your last answer is not saved yet: ${model.problem}` : `Not sent: ${model.problem}`,
            Object.keys(model.wanted).length > 0 && press('secondarySm', VisualReviewMessage.SaveNow()).children('Try again'),
            Object.keys(model.wanted).length > 0 && press('ghostSm', VisualReviewMessage.Left()).children('Close without saving it'),
          )
      return model.notice === '' ? null : h.div.key('notice').class(styles.message).attr('role', 'status').attr('data-review-notice', '').children(model.notice)
    }

    const aboutView = (each: ReviewChange) => {
      const again = each.replaced
      const earlier = again?.earlier ?? null
      return h.div.class(styles.about).children(
        h.h3.class(styles.title).attr('data-review-title', '').children(each.title),
        each.note !== '' && h.p.class(styles.note).children(each.note),
        again !== null &&
          h.p
            .class(styles.replaced)
            .attr('data-review-replaced', '')
            .children(
              `Picture replaced: ${again.why}`,
              earlier !== null && ` You answered “${stateWords[earlier.verdict]}” about the earlier one${earlier.words === '' ? '' : `: ${earlier.words}`}.`,
            ),
      )
    }

    const wordsView = (index: number, verdict: Mark['verdict'] | undefined, words: string) =>
      verdict === 'change' &&
      h.div
        .key(`words-${String(index)}`)
        .class(styles.words)
        .children(
          h.textarea
            .class(styles.field)
            .attr('aria-label', 'What should change')
            .attr('placeholder', 'What should change? You can leave this empty.')
            .attr('data-review-words', '')
            .attr('readonly', open ? undefined : '')
            .value(model.words[index] ?? words)
            .ref(Words)
            .on('input', ({ value }) => VisualReviewMessage.Typed({ text: value }))
            .on('keydown', ({ key: name, shift, composing }) => (name === 'Enter' && !shift && !composing ? VisualReviewMessage.Done() : undefined), {
              preventDefault: true,
            }),
          open && press('secondary', VisualReviewMessage.Done()).attr('data-review-done', '').children('Done'),
        )

    const toolsView = (index: number, verdict: Mark['verdict'] | undefined) => {
      const drawn = drawnSide(model, pair)
      const sides: ReadonlyArray<{ readonly value: Side; readonly label: string }> = [
        { value: 'before', label: 'Before' },
        { value: 'after', label: 'After' },
        ...(onPhone() ? [] : [{ value: 'both' as const, label: 'Side by side' }]),
      ]
      return h.div.class(styles.tools).children(
        h.div.class(styles.look).children(
          pair !== undefined &&
            pair.before !== null &&
            PanelParts.segmented(h, {
              label: 'Picture',
              value: drawn,
              options: sides,
              onPick: side => VisualReviewMessage.Showed({ side }),
              marker: 'data-review-show',
            }),
          pair !== undefined &&
            pair.before !== null &&
            drawn !== 'both' &&
            h.span.class(styles.keys).attr('aria-hidden', 'true').children(key('←'), key('→'), 'to switch'),
          pair?.diff === 'areas' &&
            press('ghostSm', VisualReviewMessage.ToggledOutlines())
              .attr('aria-pressed', String(model.outlines))
              .attr('data-review-outlines', '')
              .children(tick(model.outlines), 'Outlines', key('O')),
          pair !== undefined &&
            pair.error === '' &&
            press('ghostSm', VisualReviewMessage.ToggledZoom({ spot: null }))
              .attr('aria-pressed', String(model.zoom !== null))
              .attr('data-review-zoom', '')
              .children(tick(model.zoom !== null), 'Zoom', key('Z')),
          pair !== undefined && diffWords[pair.diff] !== '' && h.span.class(styles.says).attr('data-review-diff', pair.diff).children(diffWords[pair.diff]),
        ),
        h.div.class(styles.answers).children(
          press('icon', VisualReviewMessage.Stepped({ by: -1 }))
            .attr('aria-label', 'Previous change')
            .attr('data-tip', 'Previous change (↑)')
            .children(icon(iconMasks.arrowUp)),
          h.span.class(styles.position).children(`${String(index + 1)} of ${String(changes.length)}`),
          press('icon', VisualReviewMessage.Stepped({ by: 1 }))
            .attr('aria-label', 'Next change')
            .attr('data-tip', 'Next change (↓)')
            .children(icon(iconMasks.arrowDown)),
          open &&
            h.button
              .attr('type', 'button')
              .class(classes(buttonClasses.secondary, styles.answer))
              .attr('aria-pressed', String(verdict === 'change'))
              .attr('data-review-answer', 'change')
              .on('click', VisualReviewMessage.Answered({ verdict: 'change' }))
              .children(icon(iconMasks.pencil), 'Change this', key('C')),
          open &&
            h.button
              .attr('type', 'button')
              .class(classes(verdict === undefined ? buttonClasses.primary : buttonClasses.secondary, styles.answer))
              .attr('aria-pressed', String(verdict === 'good'))
              .attr('data-review-answer', 'good')
              .on('click', VisualReviewMessage.Answered({ verdict: 'good' }))
              .children(icon(iconMasks.check), 'Good', key('G')),
          !open && verdict !== undefined && h.span.class(styles.says).children(`Your answer: ${stateWords[verdict]}`),
        ),
      )
    }

    const progressView = () =>
      h.div.class(styles.progress).children(
        h.div.class(styles.progressLine).children(
          h.span
            .class(styles.progressCount)
            .attr('data-review-progress', '')
            .children(`${String(answered)} of ${String(changes.length)} answered`),
          nextMissing(model, changes, model.index) !== model.index &&
            press('ghostSm', VisualReviewMessage.SteppedToMissing())
              .attr('data-tip', 'Next change without an answer (N)')
              .attr('data-review-missing', '')
              .children('Next unanswered', key('N')),
        ),
        meterBar(h, {
          value: answered,
          max: changes.length,
          role: 'progressbar',
          label: 'Changes answered',
          tone: answered === changes.length ? 'success' : 'accent',
        }),
      )

    const sentView = () => {
      const wanted = changes.filter((each, index) => standing(model, each, index)?.verdict === 'change').length
      return h.div
        .key('sent')
        .class(styles.sent)
        .attr('role', 'status')
        .attr('data-review-sent', '')
        .children(
          h.h3.class(styles.title).children('Review sent'),
          h.p
            .class(styles.note)
            .children(
              wanted === 0
                ? `${plural(changes.length, 'change is', 'changes are')} good.`
                : `${plural(changes.length - wanted, 'change is', 'changes are')} good, ${String(wanted)} to change.`,
            ),
          next !== '' && press('primary', VisualReviewMessage.Next()).attr('data-review-next', '').children('Next review'),
          press(next === '' ? 'primary' : 'secondary', VisualReviewMessage.Closed())
            .attr('data-review-close', '')
            .children('Close'),
        )
    }

    return Dialog(h, {
      props: { open: true, id: `visual-review-${h.props.id}` },
      onEmit: { RequestedOpen: () => undefined, RequestedClose: () => VisualReviewMessage.Closed(), Settled: () => undefined },
      view: (dialog: AlertDialogParts) =>
        h.div.attr('data-visual-review', h.props.id).children(
          dialog.portal(h.dialog)?.children(
            dialog.viewport(h.div.class(styles.viewport).attr('data-review-viewport', '')).children(
              dialog.popup(h.div.class(styles.popup)).children(
                h.header.class(styles.bar).children(
                  closeButton(h, { onPress: VisualReviewMessage.Closed(), label: 'Close, and go on later' }),
                  dialog.title(h.h2.class(classes(styles.barTitle, truncate))).children(title),
                  !model.sent &&
                    press('ghost', VisualReviewMessage.ToggledList())
                      .class(classes(buttonClasses.ghost, styles.listButton))
                      .attr('aria-expanded', String(model.list))
                      .attr('data-review-list', '')
                      .children(
                        h.span.class(styles.place).children(
                          h.span.children(`${String(model.index + 1)} of ${String(changes.length)}`),
                          h.span
                            .class(styles.placeAnswered)
                            .attr('data-review-answered', '')
                            .children(`${String(answered)} answered`),
                        ),
                        icon(iconMasks.chevronDown),
                      ),
                  open &&
                    !model.sent &&
                    press(answered === changes.length ? 'accent' : 'secondary', VisualReviewMessage.Send())
                      .attr('data-review-send', '')
                      .children(
                        model.sending ? 'Sending…' : 'Send review',
                        h.span.class(srOnly).children(`, ${String(answered)} of ${String(changes.length)} answered`),
                      ),
                ),
                model.sent
                  ? sentView()
                  : h.div
                      .key('main')
                      .class(styles.main)
                      .children(
                        h.div
                          .class(styles.side)
                          .attr('data-open', String(model.list))
                          .children(
                            progressView(),
                            h.ol
                              .class(styles.list)
                              .attr('aria-label', 'Changes')
                              .children(...changes.map(itemView)),
                          ),
                        change !== undefined &&
                          h.div
                            .class(styles.change)
                            .children(
                              aboutView(change),
                              dialog.initialFocus(stageView(change)),
                              messageView(),
                              wordsView(model.index, standing(model, change, model.index)?.verdict, standing(model, change, model.index)?.words ?? ''),
                              toolsView(model.index, standing(model, change, model.index)?.verdict),
                            ),
                      ),
              ),
            ),
          ),
        ),
    })
  },
})

export const VisualReview = VisualReviewNoDeps.pipe(Component.provide([SaveMark.layer, SendReview.layer], { local: true }))
