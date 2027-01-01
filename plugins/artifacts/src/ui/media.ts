import { Command, Component, Mount, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { type AlertDialogParts, Button, Dialog } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { ImageActions } from '@notrecode/threads/web/image-actions'
import { ImageZoom, PannedFields, ToggledFields, Zoom, ZoomedFields, ZoomImage } from '@notrecode/threads/web/image-zoom'
import { fsReadImage, NotAnImage } from '@notrecode/tools-core/contracts'
import { IslandEvents, IslandInstance, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { TextKit } from '@notrecode/runtime-contracts/text'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { KernelClient } from '@notrecode/web-plugin/client'
import { srOnly } from '@notrecode/web-plugin/design'
import { describeError, explainError } from '@notrecode/web-plugin/errors'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { panelClasses, panelIcons, PanelParts } from '@notrecode/web-plugin/panel'
import { NearView } from '@notrecode/web-plugin/reach-edge'
import { SelectField } from '@notrecode/web-plugin/select-field'
import { toasts } from '@notrecode/web-plugin/toast'
import { PanelUrl } from '@notrecode/web-plugin/url-state'
import { viewer } from '@notrecode/web-plugin/viewer'
import { Effect, Match, Option, Schema, Stream } from 'effect'
import { artifactIdOf, artifactsGet, artifactsMedia, type MediaItem, MediaItem as MediaItemSchema } from '../contracts.ts'
import { everyThread, mediaThreadParam } from '../ui-metadata.ts'
import { threadChanges } from './thread-changes.ts'

/**
 * The Media panel: every picture, page card and file a thread's messages carry or name — or every thread's — as one
 * timeline, the way Google Photos lays out a library and Telegram lists a chat's shared media. Pictures sit in a
 * justified grid (their own aspect ratios, one row height), grouped by day under sticky headers, with hour dividers
 * inside a busy day. Newest messages come first. Each tile says
 * the turn, who sent it and when; a message holding a before/after pair shows the two side by side. A press opens the
 * viewer: ← and →, zoom, Jump to message, copy and download. The date rail at the side jumps to a day.
 *
 * It reads `artifacts.media` (and `fs.readImage` for an image a message names by workspace path, which refuses a path
 * outside the workspace) through the page's connection, so it sees what the person may read and nothing else. The
 * filters and the open item live in the URL per panel (`PanelUrl`), so two Media panels keep their own.
 */

const readLimit = 24

/** A day with more items than this gets hour dividers. */
const busyDay = 24

/** Path images read per batch while their tiles are in the window. */
const thumbBatch = 12

/** Senders, kinds and missing files as the URL spells them; `''` is "all". */
const SenderFilter = Schema.Literals(['', 'person', 'agent'])
const KindFilter = Schema.Literals(['', 'screenshot', 'image', 'card', 'file'])
const Missing = Schema.Literals(['', 'show'])

export const mediaUrl = PanelUrl.make({
  plugin: 'artifacts',
  fields: { sender: SenderFilter, kind: KindFilter, thread: Schema.String, missing: Missing, open: Schema.String, removed: Schema.String },
  defaults: { sender: '', kind: '', thread: '', missing: '', open: '', removed: '' },
})

const UrlValues = Schema.Struct({
  sender: SenderFilter,
  kind: KindFilter,
  thread: Schema.String,
  missing: Missing,
  open: Schema.String,
  removed: Schema.String,
})

/** The items this panel removed from its list, as the address bar carries them: one `thread\nuri` per item, JSON. */
const removedKeys = (text: string): ReadonlyArray<string> =>
  Option.getOrElse(Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Schema.String)))(text), () => [])

const cursor = Schema.optionalKey(Schema.NullOr(Schema.String))

export const MediaMessage = UiSchema.TaggedEnum({
  Folder: { show: Schema.Boolean },
  MoreFiles: {},
  Files: { paths: Schema.Array(Schema.String), next: Schema.NullOr(Schema.String), error: Schema.String },
  VisibleFile: { path: Schema.String, visible: Schema.Boolean },
  OpenFile: { path: Schema.String },
  FolderOpened: { instance: Schema.String, scope: Schema.String },
  Loaded: { instance: Schema.String, scope: Schema.String, items: Schema.Array(MediaItemSchema), cursor },
  Reloaded: { items: Schema.Array(MediaItemSchema), cursor },
  ReadUrl: { values: UrlValues },
  PickedSender: { value: Schema.String },
  PickedKind: { value: Schema.String },
  PickedThread: { value: Schema.String },
  Filters: {},
  ToggleMissing: {},
  ClearMissing: {},
  Undo: {},
  Older: { cursor: Schema.String },
  Appended: { items: Schema.Array(MediaItemSchema), cursor },

  Opened: { id: Schema.String },
  Closed: {},
  Stepped: { delta: Schema.Number },
  Zoomed: {},
  PictureGesture: {
    id: Schema.String,
    gesture: Schema.Union([
      Schema.TaggedStruct('Zoomed', ZoomedFields),
      Schema.TaggedStruct('Panned', PannedFields),
      Schema.TaggedStruct('Toggled', ToggledFields),
      Schema.TaggedStruct('Fitted', {}),
    ]),
  },
  Jumped: {},
  Copied: {},
  CopySettled: { copied: Schema.Boolean, why: Schema.optionalKey(Schema.String) },
  Scrubbed: { day: Schema.String },
  Thumbs: {
    read: Schema.Record(Schema.String, Schema.String),
    failed: Schema.Record(Schema.String, Schema.String),
    gone: Schema.optionalKey(Schema.Array(Schema.String)),
  },
  /** Re-signed read handles the browser has decoded: each tile swaps to its new address with the picture already drawn. */
  Decoded: { swaps: Schema.Record(Schema.String, Schema.String) },
  Refreshed: {},
  Settled: {},
  /** Take one card out of this panel's list (`thread\nuri`): a file that cannot be read stays out until its link is gone. */
  RemoveAsked: { id: Schema.String },
  /** A picture the browser could not fetch (`thread\nuri`): its file is gone, so its tile leaves the grid. */
  BrokeImage: { key: Schema.String },
  Failed: { message: Schema.String },
})
type MediaMessage = typeof MediaMessage.Type

const readMedia = (scope: string, after?: string) =>
  KernelClient.use(client =>
    client.invoke(artifactsMedia, { ...(scope === '' ? {} : { thread: scope }), limit: readLimit, ...(after ? { cursor: after } : {}) }),
  )

/** The media of the panel's thread as it is now, for a panel that already shows some. */
const reloaded = (scope: string) =>
  readMedia(scope).pipe(
    Effect.match({
      onSuccess: page => MediaMessage.Reloaded({ items: [...page.items], cursor: page.next }),
      onFailure: error => MediaMessage.Failed({ message: describeError(error) }),
    }),
  )

export class LoadOlder extends Command.Service<LoadOlder>()('media-island/LoadOlder', {
  args: { scope: Schema.String, cursor: Schema.String },
  success: MediaMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ scope, cursor: after }: { scope: string; cursor: string }) =>
        readMedia(scope, after).pipe(
          Effect.provideService(KernelClient, client),
          Effect.match({
            onSuccess: page => MediaMessage.Appended({ items: page.items, cursor: page.next }),
            onFailure: error => MediaMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** The panel's first read: which panel it is (for its anchors), its thread, and that thread's media. */
export class LoadMedia extends Command.Service<LoadMedia>()('media-island/LoadMedia', {
  args: { messages: Schema.optionalKey(Schema.Boolean) },
  success: MediaMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const params = yield* IslandParams
      const thread = params[mediaThreadParam] ?? ''
      const scope = thread === everyThread ? '' : thread
      const instance = Option.match(yield* Effect.serviceOption(IslandInstance), { onNone: () => 'media', onSome: found => found.id })

      return ({ messages }: { readonly messages?: boolean }) =>
        !messages && params.folder === 'yes' && scope
          ? Effect.succeed(MediaMessage.FolderOpened({ instance, scope }))
          : readMedia(scope).pipe(
              Effect.provideService(KernelClient, client),
              Effect.match({
                onSuccess: page => MediaMessage.Loaded({ instance: instance.replace(/[^\w-]/gu, '-'), scope, items: [...page.items], cursor: page.next }),
                onFailure: error => MediaMessage.Failed({ message: describeError(error) }),
              }),
            )
    }),
  )
}

/** How many paths one read of the folder brings: names only, a thumbnail is read once its tile is on screen. */
const folderPage = 200

export class LoadFolder extends Command.Service<LoadFolder>()('media-island/LoadFolder', {
  args: { thread: Schema.String, cursor: Schema.String },
  success: MediaMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ thread, cursor }: { thread: string; cursor: string }) =>
        client.invoke(artifactsMedia, { thread, folder: true, limit: folderPage, ...(cursor ? { cursor } : {}) }).pipe(
          Effect.match({
            onSuccess: page => MediaMessage.Files({ paths: page.folderPaths ?? [], next: page.next, error: '' }),
            onFailure: error => MediaMessage.Files({ paths: [], next: cursor, error: describeError(error) }),
          }),
        )
    }),
  )
}

/** The key a path image's thumbnail is kept under: the same path in two threads is two files. */
const thumbKey = (item: Pick<MediaItem, 'thread' | 'uri'>) => `${item.thread}\n${item.uri}`

/**
 * Pictures as data URLs, the way the timeline reads them (`attachment-io.ts`): a stored file through `artifacts.get`,
 * a path a message names through `fs.readImage` in its thread's workspace, which refuses one outside it. The read
 * handle's route is not one every page can reach (a dev page is another origin), and these reads are authorized.
 */
const missingError = Schema.is(Schema.Struct({ _tag: Schema.Literals(['FileNotFound', 'NotAnImage', 'ArtifactNotFound']) }))
const wrappedFailure = Schema.is(Schema.Struct({ error: Schema.Unknown }))

export class LoadThumbs extends Command.Service<LoadThumbs>()('media-island/LoadThumbs', {
  args: { wanted: Schema.Array(Schema.Struct({ thread: Schema.String, uri: Schema.String })) },
  success: MediaMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ wanted }: { readonly wanted: ReadonlyArray<{ readonly thread: string; readonly uri: string }> }) =>
        Effect.forEach(
          wanted,
          want => {
            const id = artifactIdOf(want.uri)
            const read = Effect.gen(function* () {
              if (id === undefined) {
                const image = yield* client.invoke(fsReadImage, { path: want.uri, thread: want.thread })
                const src = `data:${image.mediaType};base64,${image.base64}`
                // A valid extension alone does not mean these bytes can be drawn.
                const probe = new Image()
                probe.src = src
                yield* Effect.tryPromise({
                  try: () => probe.decode(),
                  catch: cause => new NotAnImage({ path: want.uri, hint: `Check the picture format and try again. ${String(cause)}` }),
                })

                return src
              }
              const found = yield* client.invoke(artifactsGet, { id, include: 'base64' })

              return found.base64 === null ? '' : `data:${found.artifact.mediaType};base64,${found.base64}`
            })
            return read.pipe(
              Effect.match({
                onSuccess: src => ({ key: thumbKey(want), src, gone: src === '', why: src === '' ? 'The store holds no bytes for this file.' : '' }),
                onFailure: error => {
                  const { card } = explainError(error)
                  return { key: thumbKey(want), src: '', why: card, gone: missingError(error) || (wrappedFailure(error) && missingError(error.error)) }
                },
              }),
            )
          },
          { concurrency: 4 },
        ).pipe(
          Effect.map(read =>
            MediaMessage.Thumbs({
              read: Object.fromEntries(read.filter(entry => entry.src !== '').map(entry => [entry.key, entry.src])),
              gone: read.filter(entry => entry.gone).map(entry => entry.key),
              failed: Object.fromEntries(read.filter(entry => entry.src === '').map(entry => [entry.key, entry.why])),
            }),
          ),
        )
    }),
  )
}

/** The date rail's pick: that day's header scrolled to the top of the panel. */
const ScrollToDay = Command.make('media-island/ScrollToDay', { args: { anchor: Schema.String } }, ({ anchor }) =>
  Effect.sync(() => {
    globalThis.document?.getElementById(anchor)?.scrollIntoView({ block: 'start' })
    return MediaMessage.Settled()
  }),
)

/**
 * The open picture onto the clipboard through the one Copy an image has (the thread view’s `ImageActions.copy`): its
 * bytes read from the address, whatever the picture’s own type, and a refusal said in words with the way out.
 */
const CopyImage = Command.make('media-island/CopyImage', { args: { src: Schema.String } }, ({ src }) =>
  ImageActions.copy(src).pipe(
    Effect.match({
      onFailure: error => MediaMessage.CopySettled({ copied: false, why: describeError(error) }),
      onSuccess: () => MediaMessage.CopySettled({ copied: true, why: '' }),
    }),
  ),
)

const Model = Schema.Struct({
  instance: Schema.String,
  /** The thread the panel shows; `''` for every thread. */
  folder: Schema.Boolean,
  reading: Schema.Boolean,
  paths: Schema.Array(Schema.String),
  more: Schema.NullOr(Schema.String),
  folderError: Schema.String,
  scope: Schema.String,
  items: Schema.Array(MediaItemSchema),
  loaded: Schema.Boolean,
  cursor: Schema.NullOr(Schema.String),
  paging: Schema.Boolean,
  filters: Schema.Boolean,
  undo: Schema.Array(Schema.String),
  sender: SenderFilter,
  kind: KindFilter,
  thread: Schema.String,
  missing: Missing,
  open: Schema.String,
  actualSize: Schema.Boolean,
  pictures: Schema.Record(Schema.String, Zoom),

  thumbs: Schema.Record(Schema.String, Schema.String),
  unreadable: Schema.Record(Schema.String, Schema.String),
  /** Path images asked for and not answered yet. */
  asked: Schema.Array(Schema.String),
  /** The cards this panel removed, by `thread\nuri`. */
  removed: Schema.Array(Schema.String),
  /** The pictures whose fetch failed, by `thread\nuri`: hidden until requested. */
  gone: Schema.Array(Schema.String),
  notice: Schema.String,
  error: Schema.String,
})
type Model = typeof Model.Type
const isZoomed = (model: Model) => model.actualSize || Object.values(model.pictures).some(picture => picture.scale > 1)

const Def = Html.component({ name: 'Media', model: Model, message: MediaMessage, events: IslandEvents })

const isPicture = (item: MediaItem) => item.kind === 'image' || item.kind === 'screenshot'

const isWeb = (item: MediaItem) => /^https?:\/\//iu.test(item.uri)
const inlined = (item: MediaItem) => item.src?.startsWith('data:') === true
/**
 * A stored file's read handle, on a page that reaches the server over HTTP (`viewer.artifactBase`): the browser fetches
 * and caches it like any picture, from any machine. Through the relay, which carries no HTTP, the bytes come as data.
 */
const servedSrc = (item: Pick<MediaItem, 'src'>) =>
  viewer.artifactBase !== null && item.src?.startsWith('/artifacts/') === true ? `${viewer.artifactBase}${item.src}` : undefined

/**
 * Decodes each re-signed picture off screen before a tile shows its new address (owner 2026-12-17: a thumbnail blinked
 * whenever its read handle rotated, the `<img>` going blank while the new URL loaded). The decoded URL sits in the
 * page's list of available images, so the swap draws in the same frame. A picture that fails to decode swaps anyway: its
 * old handle is about to expire.
 */
export const DecodeSwaps = Command.make('media-island/DecodeSwaps', { args: { swaps: Schema.Record(Schema.String, Schema.String) } }, ({ swaps }) =>
  Effect.promise(() =>
    Promise.all(
      Object.values(swaps).map(src => {
        const url = servedSrc({ src })
        // Through the relay the tile draws the bytes it read, not this address: nothing to decode.
        if (url === undefined) return undefined
        const image = new Image()
        image.src = url
        return image.decode().catch(() => undefined)
      }),
    ),
  ).pipe(Effect.as(MediaMessage.Decoded({ swaps }))),
)

/** An item's place among its message's items: the `<n>` of its `<messageId>:<n>` id. */
const placeOf = (item: MediaItem) => Number(item.id.slice(item.id.lastIndexOf(':') + 1)) || 0

/**
 * A refresh's items with each served picture still on the address it drew from: a re-signed handle waits in `swaps`
 * (item id → new address) until `DecodeSwaps` has the new picture ready.
 */
const keepServedSrcs = (before: ReadonlyArray<MediaItem>, after: ReadonlyArray<MediaItem>) => {
  const drawn = new Map(before.map(item => [item.id, item.src]))
  const swaps: Record<string, string> = {}
  const kept = after.map(item => {
    const old = drawn.get(item.id)
    if (old === undefined || old === null || item.src === null || old === item.src || !old.startsWith('/artifacts/')) return item
    swaps[item.id] = item.src
    return { ...item, src: old }
  })
  return { kept, swaps }
}

/** The items the filters keep, oldest first: the order the grid groups them in. */
const matching = (model: Model): ReadonlyArray<MediaItem> =>
  model.items
    .filter(item => !model.removed.includes(thumbKey(item)))
    .filter(
      item =>
        (model.kind === '' || item.kind === model.kind) &&
        (model.sender === '' || (model.sender === 'person') === (item.sender.kind === 'human')) &&
        (model.thread === '' || item.thread === model.thread),
    )
    // Oldest message first, and inside a message the order it carries them (`<messageId>:<n>`).
    .toSorted((left, right) => left.at - right.at || left.seq - right.seq || placeOf(left) - placeOf(right))

const visibleOf = (model: Model) =>
  matching(model).filter(item => {
    const key = thumbKey(item)
    if (model.gone.includes(key)) return model.missing === 'show'
    return !isPicture(item) || srcOf(model, item) !== '' || model.unreadable[key] !== undefined
  })

const missingKeys = (model: Model) => [
  ...new Set(
    matching(model)
      .map(thumbKey)
      .filter(key => model.gone.includes(key)),
  ),
]

const wantedOf = (model: Model) =>
  matching(model)
    .toReversed()
    .filter(item => isPicture(item) && !isWeb(item) && !inlined(item) && servedSrc(item) === undefined)
    .filter(item => {
      const key = thumbKey(item)
      return model.thumbs[key] === undefined && model.unreadable[key] === undefined && !model.asked.includes(key)
    })
    .slice(0, thumbBatch)
    .map(item => ({ thread: item.thread, uri: item.uri }))

const withThumbs = (next: Model) => {
  const wanted = next.folder || next.asked.length > 0 ? [] : wantedOf(next)
  return { next: { ...next, asked: [...next.asked, ...wanted.map(thumbKey)] }, wanted }
}

const two = (value: number) => String(value).padStart(2, '0')
const dayKey = (at: number) => {
  const date = new Date(at)
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
}

/** `Today`, `Yesterday`, `Fri 4 Dec`, with the year when it is not this one. */
const dayLabel = (at: number) => {
  const date = new Date(at)
  const today = new Date()
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)
  if (dayKey(at) === dayKey(today.getTime())) return 'Today'
  if (dayKey(at) === dayKey(yesterday.getTime())) return 'Yesterday'
  const options: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short' }
  if (date.getFullYear() !== today.getFullYear()) options.year = 'numeric'
  return date.toLocaleDateString(undefined, options)
}

/** The date rail's words: the header's `Today` and `Yesterday`, else the short date the header starts with. */
const railLabel = (at: number) => {
  const label = dayLabel(at)
  return label === 'Today' || label === 'Yesterday' ? label : new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}
const clock = (at: number) => TextKit.time({ at })

/** Who sent it, in the person's words: `You` for this page's own participant, else the participant id. */
const senderName = (item: MediaItem) => (Option.exists(viewer.participant, id => id === item.sender.id) ? 'You' : item.sender.id)

/** A tile: one item, or a message's before/after pair drawn as one. */
type Tile = { readonly _tag: 'One'; readonly item: MediaItem } | { readonly _tag: 'Pair'; readonly before: MediaItem; readonly after: MediaItem }

const tilesOf = (items: ReadonlyArray<MediaItem>): ReadonlyArray<Tile> => {
  const tiles: Array<Tile> = []
  for (const [index, item] of items.entries()) {
    const previous = items[index - 1]
    const last = tiles.at(-1)
    const paired =
      item.pair !== null &&
      previous?.pair !== null &&
      previous?.pair !== item.pair &&
      previous?.messageId === item.messageId &&
      last?._tag === 'One' &&
      last.item === previous
    if (paired && previous !== undefined)
      tiles[tiles.length - 1] = item.pair === 'after' ? { _tag: 'Pair', before: previous, after: item } : { _tag: 'Pair', before: item, after: previous }
    else tiles.push({ _tag: 'One', item })
  }
  return tiles
}

type Day = { readonly key: string; readonly at: number; readonly hours: ReadonlyArray<{ readonly hour: string; readonly items: ReadonlyArray<MediaItem> }> }

/** Days, oldest first, each split by hour when busy (one unnamed group otherwise). */
const daysOf = (items: ReadonlyArray<MediaItem>): ReadonlyArray<Day> => {
  const byDay = new Map<string, Array<MediaItem>>()
  for (const item of items) byDay.set(dayKey(item.at), [...(byDay.get(dayKey(item.at)) ?? []), item])
  return [...byDay].map(([key, dayItems]) => {
    if (dayItems.length <= busyDay) return { key, at: dayItems[0]?.at ?? 0, hours: [{ hour: '', items: dayItems }] }
    const byHour = new Map<string, Array<MediaItem>>()
    for (const item of dayItems) {
      const hour = TextKit.time({ at: new Date(item.at).setMinutes(0, 0, 0) })
      byHour.set(hour, [...(byHour.get(hour) ?? []), item])
    }
    return { key, at: dayItems[0]?.at ?? 0, hours: [...byHour].map(([hour, hourItems]) => ({ hour, items: hourItems })) }
  })
}

const anchorOf = (model: Model, day: string) => `media-${model.instance}-${day}`

/** The source a picture draws from: an http(s) image's own URL or bytes already inlined, else its bytes once read, `''` while unread. */
const srcOf = (model: Model, item: MediaItem) =>
  isWeb(item) ? item.uri : inlined(item) ? (item.src ?? '') : (servedSrc(item) ?? model.thumbs[thumbKey(item)] ?? '')

/** Aspect ratio of a picture tile (width over height), clamped so a panorama or a phone capture stays a usable tile. */
const ratioOf = (item: MediaItem) =>
  item.width === null || item.height === null || item.height === 0 ? 4 / 3 : Math.min(3, Math.max(0.5, item.width / item.height))

const styles = {
  page: css.class({ display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%', boxSizing: 'border-box' }),
  bar: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, paddingBottom: 1 }),
  filters: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, paddingBottom: 1 }),
  body: css.class({ display: 'flex', flex: 1, minHeight: 0, gap: 1 }),
  scroller: css.class({ flex: 1, minWidth: 0, overflowY: 'auto', overscrollBehavior: 'contain' }),
  day: css.class({ flexShrink: 0, contentVisibility: 'auto', containIntrinsicSize: 'auto 480px', paddingBottom: 2 }),
  dayHead: css.class({
    position: 'sticky',
    top: 0,
    zIndex: 1,
    display: 'flex',
    alignItems: 'baseline',
    gap: 1,
    margin: 0,
    paddingBlock: 1,
    backgroundColor: 'bg',
    fontSize: 'sm',
    fontWeight: 'semibold',
    color: 'fg',
  }),
  // Keep the edge below the fold even when the first page contains only one picture.
  firstPage: css.class({ minHeight: 'calc(100% + 2px)' }),
  stillReading: css.class({ margin: 0, paddingBlock: 1, color: 'fg-muted', fontSize: 'xs', fontVariantNumeric: 'tabular-nums' }),
  dayCount: css.class({ fontWeight: 'normal', color: 'fg-muted', fontSize: 'xs', fontVariantNumeric: 'tabular-nums' }),
  hour: css.class({ margin: 0, paddingBlock: 0.5, fontSize: '2xs', fontWeight: 'normal', color: 'fg-subtle', fontVariantNumeric: 'tabular-nums' }),
  grid: css.class({
    display: 'flex',
    flexWrap: 'wrap',
    gap: 0.5,
    phone: { gap: 0.25 },
  }),
  tile: css.class({
    position: 'relative',
    flexGrow: 'var(--media-ratio)',
    flexBasis: 'calc(var(--media-ratio) * 170px)',
    // Every row fills the width (Google Photos' justified rows); a short row stretches at most 1.6 times, so one picture
    // alone is not cropped to a strip.
    maxWidth: 'calc(var(--media-ratio) * 272px)',
    height: '170px',
    minWidth: '44px',
    padding: 0,
    overflow: 'hidden',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
    backgroundColor: 'bg-muted',
    color: 'fg',
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
    // The turn, sender and time show on hover (where a pointer hovers) and on keyboard focus, as Google Photos keeps its grid bare.
    _hover: { borderColor: 'border-strong', '& [data-media-caption]': { opacity: 1 } },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '1px', '& [data-media-caption]': { opacity: 1 } },
    phone: { flexGrow: 0, maxWidth: 'none', height: 'auto', borderRadius: 0, borderWidth: 0 },
  }),
  // A phone: Telegram's and Apple Photos' three square columns; a pair takes two of them.
  singleTile: css.class({ phone: { flexBasis: 'calc((100% - 4px) / 3)', aspectRatio: '1' } }),
  pairTile: css.class({ phone: { flexBasis: 'calc((100% - 4px) / 3 * 2 + 2px)', aspectRatio: '2' } }),
  // A tile that says why there is no picture takes the row on a phone: a third of it cuts a long path and hides the reason.
  undrawnTile: css.class({ phone: { flexBasis: '100%', paddingBlock: 1 } }),
  undrawnPairTile: css.class({ phone: { flexBasis: '100%', aspectRatio: '2' } }),
  pair: css.class({ display: 'flex', gap: 0.25, backgroundColor: 'border' }),
  half: css.class({ position: 'relative', flex: 1, minWidth: 0, height: '100%' }),
  side: css.class({
    position: 'absolute',
    top: '4px',
    left: '4px',
    paddingInline: 0.5,
    borderRadius: 'sm',
    backgroundColor: 'bg-inverse',
    color: 'fg-inverse',
    fontSize: '2xs',
    lineHeight: 'tight',
  }),
  // A file the panel could not read is a card of its own: the reason, and the one way to take it out of this list.
  unreadableTile: css.class({
    cursor: 'default',
    _hover: { borderColor: 'border' },
  }),
  // A screenshot's top is where its title bar and header are: crop from the bottom.
  image: css.class({ display: 'block', width: '100%', height: '100%', objectFit: 'cover', objectPosition: 'top' }),
  plain: css.class({
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'center',
    gap: 0.5,
    height: '100%',
    paddingInline: 1.25,
    boxSizing: 'border-box',
    fontSize: 'sm',
    overflowWrap: 'anywhere',
  }),
  plainName: css.class({ fontWeight: 'medium', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', maxWidth: '100%' }),
  plainNote: css.class({ color: 'fg-muted', fontSize: 'xs' }),
  /** The path of a picture that is not drawn, whole: its end is the file's name. */
  undrawnPath: css.class({ fontWeight: 'medium', overflowWrap: 'anywhere', maxWidth: '100%' }),
  /** Its label starts where the path does: the margin takes back the button's own padding and edge. */
  removeUndrawn: css.class({ alignSelf: 'flex-start', marginInlineStart: '-11px' }),
  caption: css.class({
    position: 'absolute',
    left: '4px',
    bottom: '4px',
    maxWidth: 'calc(100% - 8px)',
    display: 'inline-flex',
    gap: 0.5,
    paddingInline: 0.75,
    borderRadius: 'sm',
    backgroundColor: 'bg-raised',
    color: 'fg-muted',
    fontSize: '2xs',
    lineHeight: 'normal',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    fontVariantNumeric: 'tabular-nums',
    opacity: 0,
    touch: { display: 'none' },
    phone: { display: 'none' },
  }),
  rail: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.25,
    flex: 'none',
    width: '76px',
    overflowY: 'auto',
    paddingLeft: 0.5,
    borderLeftWidth: '1px',
    borderLeftStyle: 'solid',
    borderLeftColor: 'border',
    phone: { display: 'none' },
  }),
  railDay: css.class({
    minHeight: '24px',
    padding: 0,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'xs',
    textAlign: 'right',
    paddingRight: 0.75,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    fontVariantNumeric: 'tabular-nums',
    _hover: { color: 'fg', backgroundColor: 'bg-hover' },
  }),

  // The viewer: Google Photos' and Apple Photos' full-screen stage in the page's own colour, the facts and actions on a bar
  // above the picture, ← and → at the sides.
  // Dark in either scheme, as every photo viewer is: the inverse surface in light, the page itself in dark.
  backdrop: css.class({ position: 'fixed', inset: 0, backgroundColor: 'bg-inverse', _dark: { backgroundColor: 'bg' }, _osDark: { backgroundColor: 'bg' } }),
  viewport: css.class({ position: 'fixed', inset: 0, display: 'flex' }),
  popup: css.class({ position: 'relative', display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, minHeight: 0 }),
  top: css.class({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 1,
    paddingBlock: 1,
    paddingInline: 2,
    color: 'fg-inverse',
    _dark: { color: 'fg-muted' },
    _osDark: { color: 'fg-muted' },
    fontSize: 'sm',
    phone: { paddingInline: 1 },
  }),
  iconButton: css.class({
    display: 'inline-grid',
    placeItems: 'center',
    width: '36px',
    height: '36px',
    padding: 0,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-inverse',
    _dark: { color: 'fg' },
    _osDark: { color: 'fg' },
    cursor: 'pointer',
    textDecoration: 'none',
    _hover: { opacity: 0.75 },
    _disabled: { visibility: 'hidden' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '1px' },
    phone: { width: 'tap', height: 'tap' },
  }),
  jump: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.75,
    minHeight: '36px',
    paddingInline: 1.25,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-inverse',
    _dark: { color: 'fg' },
    _osDark: { color: 'fg' },
    font: 'inherit',
    fontSize: 'sm',
    fontWeight: 'medium',
    cursor: 'pointer',
    _hover: { opacity: 0.75 },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '1px' },
    phone: { minHeight: 'tap' },
  }),
  lead: css.class({ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0, flex: 1 }),
  heading: css.class({ display: 'flex', flexDirection: 'column', minWidth: 0 }),
  titleText: css.class({
    minWidth: 0,
    fontWeight: 'medium',
    color: 'fg-inverse',
    _dark: { color: 'fg' },
    _osDark: { color: 'fg' },
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  }),
  factsText: css.class({ minWidth: 0, fontSize: 'xs', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }),
  actions: css.class({ display: 'flex', alignItems: 'center', gap: 0.5, flexShrink: 0 }),
  download: css.class({ textDecoration: 'none' }),
  stage: css.class({
    display: 'flex',
    flex: 1,
    minHeight: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    paddingBlock: 2,
    // Room at the sides for ← and →, so neither covers the picture.
    paddingInline: 6,
    overflow: 'auto',
    boxSizing: 'border-box',
    phone: { flexDirection: 'column', alignItems: 'stretch', justifyContent: 'center', paddingInline: 0, paddingBlock: 1, gap: 1 },
  }),
  stageZoom: css.class({ alignItems: 'flex-start', justifyContent: 'flex-start' }),
  figure: css.class({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: 0.75,
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    margin: 0,
    phone: { flex: 'none' },
  }),
  desktopOnly: css.class({ phone: { display: 'none' } }),
  phoneOnly: css.class({ display: 'none', phone: { display: 'block' } }),
  figureLabel: css.class({ fontSize: 'xs', color: 'fg-inverse', _dark: { color: 'fg-muted' }, _osDark: { color: 'fg-muted' } }),
  picture: css.class({
    display: 'block',
    maxWidth: '100%',
    minWidth: 'min(560px, 100%)',
    overflow: 'hidden',
    touchAction: 'none',
    userSelect: 'none',
    phone: { minWidth: '100%' },
  }),
  // The untransformed wrapper measures and clips the picture.
  full: css.class({
    display: 'block',
    maxWidth: '100%',
    maxHeight: 'calc(100dvh - 120px)',
    minWidth: '100%',
    objectFit: 'contain',
    phone: { maxHeight: 'calc(100dvh - 180px)' },
  }),
  fullPair: css.class({ maxHeight: 'calc(100dvh - 170px)', phone: { maxHeight: 'calc(50dvh - 120px)' } }),
  fullZoom: css.class({ maxWidth: 'none', maxHeight: 'none', minWidth: 0, width: 'auto' }),
  fileCard: css.class({
    display: 'grid',
    placeItems: 'center',
    width: 'min(480px, 80vw)',
    height: '240px',
    borderRadius: 'md',
    backgroundColor: 'bg-muted',
    color: 'fg-muted',
    fontSize: 'sm',
    textAlign: 'center',
    paddingInline: 2,
  }),
  bottomSteps: css.class({ display: 'none', phone: { display: 'flex', justifyContent: 'center', gap: 2, paddingBlock: 1 } }),
  step: css.class({
    position: 'fixed',
    top: '50%',
    transform: 'translateY(-50%)',
    display: 'grid',
    placeItems: 'center',
    width: '44px',
    height: '44px',
    border: 0,
    borderRadius: 'md',
    // Quiet on the dark stage, as Photos' arrows are: the glyph in the stage's ink, no plate.
    backgroundColor: 'transparent',
    color: 'fg-inverse',
    _dark: { color: 'fg' },
    _osDark: { color: 'fg' },
    cursor: 'pointer',
    _hover: { opacity: 0.75 },
    _disabled: { visibility: 'hidden' },
    phone: { display: 'none' },
  }),
  previous: css.class({ left: '2px' }),
  next: css.class({ right: '2px' }),
  flipped: css.class({ transform: 'scaleX(-1)' }),
}

const kindLabel = { image: 'Image', screenshot: 'Screenshot', card: 'Page', file: 'File' } satisfies Record<MediaItem['kind'], string>

const initial: Model = {
  instance: 'media',
  folder: false,
  reading: false,
  paths: [],
  more: '',
  folderError: '',
  scope: '',
  items: [],
  loaded: false,
  cursor: null,
  paging: false,
  filters: false,
  undo: [],
  sender: '',
  kind: '',
  thread: '',
  missing: '',
  open: '',
  actualSize: false,
  pictures: {},
  thumbs: {},
  unreadable: {},
  asked: [],
  removed: [],
  gone: [],
  notice: '',
  error: '',
}

/** What ← and → walk, newest first: the grid's tiles, so a before/after pair is one stop (its before side). */
const stopsOf = (model: Model) =>
  tilesOf(visibleOf(model))
    .toReversed()
    .map(tile => (tile._tag === 'Pair' ? tile.before : tile.item))

/** The stop an item is: itself, or the before side of the pair it is the after side of. */
const stopIndex = (model: Model, stops: ReadonlyArray<MediaItem>, id: string) => {
  const item = model.items.find(each => each.id === id)
  const partner = item === undefined ? undefined : partnerOf(model, item)
  const at = stops.findIndex(each => each.id === id)
  return at >= 0 || partner === undefined ? at : stops.findIndex(each => each.id === partner.id)
}

/** The open item's neighbours among the stops. */
const stepOf = (model: Model, delta: number) => {
  const stops = stopsOf(model)
  const at = stopIndex(model, stops, model.open)
  return at < 0 ? undefined : stops[at + delta]
}

/** A pair's other side, when the open item is one. */
const partnerOf = (model: Model, item: MediaItem) =>
  item.pair === null ? undefined : visibleOf(model).find(other => other.messageId === item.messageId && other.pair !== null && other.pair !== item.pair)

const mergeItems = (head: ReadonlyArray<MediaItem>, tail: ReadonlyArray<MediaItem>) => {
  const seen = new Set(head.map(item => item.id))
  return [...head, ...tail.filter(item => !seen.has(item.id))]
}

export const MediaNoDeps = Def.make({
  init: $ =>
    $.set(initial).run(
      mediaUrl.load(values => MediaMessage.ReadUrl({ values })),
      LoadMedia.make({}),
    ),
  update: {
    Folder: ($, { show }) =>
      show
        ? $.evolve({ folder: true, reading: true, paths: [], folderError: '' }).run(LoadFolder.make({ thread: $.model.scope, cursor: '' }))
        : $.evolve({ folder: false, loaded: false, error: '' }).run(LoadMedia.make({ messages: true })),
    MoreFiles: $ => $.evolve({ reading: true, folderError: '' }).run(LoadFolder.make({ thread: $.model.scope, cursor: $.model.more ?? '' })),
    Files: ($, { paths, next, error }) => $.evolve({ reading: false, paths: [...$.model.paths, ...paths], more: next, folderError: error }),
    OpenFile: ($, { path }) => $.emit(IslandEvents.OpenPanel({ kind: 'files', params: { threadId: $.model.scope, path } })),
    VisibleFile: ($, { path, visible }) => {
      const want = { thread: $.model.scope, uri: path }
      const key = thumbKey(want)
      if (!visible || $.model.thumbs[key] || $.model.unreadable[key] || $.model.asked.includes(key)) return $.evolve({})
      return $.evolve({ asked: [...$.model.asked, key] }).run(LoadThumbs.make({ wanted: [want] }))
    },
    FolderOpened: ($, { instance, scope }) =>
      $.evolve({ instance, scope, loaded: true, folder: true, reading: true }).run(LoadFolder.make({ thread: scope, cursor: '' })),
    Loaded: ($, { instance, scope, items, cursor: after = null }) => {
      const { next, wanted } = withThumbs({ ...$.model, instance, scope, items: [...items], cursor: after, paging: false, loaded: true, error: '' })
      return $.set(next).run(...(wanted.length === 0 ? [] : [LoadThumbs.make({ wanted })]))
    },
    Reloaded: ($, { items, cursor: after = null }) => {
      const { kept, swaps } = keepServedSrcs($.model.items, items)
      const { next, wanted } = withThumbs({
        ...$.model,
        items: mergeItems(kept, $.model.items),
        cursor: items.some(item => $.model.items.some(old => old.id === item.id)) ? $.model.cursor : after,
        error: '',
      })
      const decode = Object.keys(swaps).length === 0 ? [] : [DecodeSwaps.make({ swaps })]
      return $.set(next).run(...decode, ...(wanted.length === 0 ? [] : [LoadThumbs.make({ wanted })]))
    },
    Decoded: ($, { swaps }) =>
      $.evolve({
        items: $.model.items.map(item => {
          const src = swaps[item.id]
          return src === undefined ? item : { ...item, src }
        }),
      }),
    ReadUrl: ($, { values }) => {
      const reset = values.open === $.model.open ? {} : { actualSize: false, pictures: {} }
      const { next, wanted } = withThumbs({ ...$.model, ...values, ...reset, removed: removedKeys(values.removed) })
      return wanted.length === 0 ? $.set(next) : $.set(next).run(LoadThumbs.make({ wanted }))
    },
    PickedSender: ($, { value }) => {
      const sender = Schema.is(SenderFilter)(value) ? value : ''
      const { next, wanted } = withThumbs({ ...$.model, sender })
      return $.set(next).run(mediaUrl.save({ sender }, 'push'), ...(wanted.length === 0 ? [] : [LoadThumbs.make({ wanted })]))
    },
    PickedKind: ($, { value }) => {
      const kind = Schema.is(KindFilter)(value) ? value : ''
      const { next, wanted } = withThumbs({ ...$.model, kind })
      return $.set(next).run(mediaUrl.save({ kind }, 'push'), ...(wanted.length === 0 ? [] : [LoadThumbs.make({ wanted })]))
    },
    PickedThread: ($, { value }) => {
      const { next, wanted } = withThumbs({ ...$.model, thread: value })
      return $.set(next).run(mediaUrl.save({ thread: value }, 'push'), ...(wanted.length === 0 ? [] : [LoadThumbs.make({ wanted })]))
    },
    Filters: $ => $.evolve({ filters: !$.model.filters }),
    ToggleMissing: $ => {
      const missing = $.model.missing === '' ? 'show' : ''
      return $.evolve({ missing }).run(mediaUrl.save({ missing }, 'push'))
    },
    ClearMissing: $ => {
      const undo = missingKeys($.model)
      const removed = [...$.model.removed, ...undo]
      return $.evolve({ removed, undo }).run(mediaUrl.save({ removed: JSON.stringify(removed) }, 'push'))
    },
    Undo: $ => {
      const removed = $.model.removed.filter(key => !$.model.undo.includes(key))
      return $.evolve({ removed, undo: [] }).run(mediaUrl.save({ removed: JSON.stringify(removed) }, 'push'))
    },
    Older: ($, { cursor: after }) =>
      $.model.paging || $.model.folder || $.model.cursor !== after
        ? $.evolve({})
        : $.evolve({ paging: true }).run(LoadOlder.make({ scope: $.model.scope, cursor: after })),
    Appended: ($, { items, cursor: after = null }) => {
      const { next, wanted } = withThumbs({ ...$.model, items: mergeItems($.model.items, items), paging: false, cursor: after })
      return wanted.length === 0 ? $.set(next) : $.set(next).run(LoadThumbs.make({ wanted }))
    },
    Opened: ($, { id }) => $.evolve({ open: id, actualSize: false, pictures: {}, notice: '' }).run(mediaUrl.save({ open: id }, 'push')),
    Closed: $ => $.evolve({ open: '', actualSize: false, pictures: {}, notice: '' }).run(mediaUrl.save({ open: '' })),
    Stepped: ($, { delta }) => {
      const target = stepOf($.model, delta)
      return target === undefined
        ? $.evolve({})
        : $.evolve({ open: target.id, actualSize: false, pictures: {}, notice: '' }).run(mediaUrl.save({ open: target.id }))
    },
    Zoomed: $ => $.evolve({ actualSize: !isZoomed($.model), pictures: {} }),
    PictureGesture: ($, { id, gesture }) => {
      const current = $.model.items.find(item => item.id === $.model.open)
      if (!current || (current.id !== id && partnerOf($.model, current)?.id !== id)) return $.evolve({})
      const zoom = $.model.pictures[id] ?? ImageZoom.fitted(id)
      const set = (next: Zoom) => $.evolve({ actualSize: false, pictures: { ...$.model.pictures, [id]: next } })
      return Match.valueTags(gesture, {
        Zoomed: zoomed => set(ImageZoom.around(zoom, zoomed)),
        Panned: panned => (zoom.scale === 1 ? $.evolve({}) : set(ImageZoom.panned(zoom, panned))),
        Toggled: toggled => set($.model.actualSize ? ImageZoom.fitted(id) : ImageZoom.toggled(zoom, toggled)),
        Fitted: () => set(ImageZoom.fitted(id)),
      })
    },
    Jumped: $ => {
      const item = $.model.items.find(each => each.id === $.model.open)
      if (item === undefined) return $.evolve({})
      return $.evolve({ open: '', actualSize: false, pictures: {} })
        .run(mediaUrl.save({ open: '' }))
        .emit(
          IslandEvents.RunCommand({ command: 'thread.open', input: { threadId: item.thread, title: item.threadTitle } }),
          IslandEvents.RunCommand({ command: 'timeline.message.reveal', input: { messageId: item.messageId } }),
        )
    },
    Copied: $ => {
      const item = $.model.items.find(each => each.id === $.model.open)
      const src = item === undefined ? '' : srcOf($.model, item)
      return src === '' ? $.evolve({ notice: 'Nothing to copy yet.' }) : $.evolve({ notice: '' }).run(CopyImage.make({ src }))
    },
    CopySettled: ($, { copied, why = '' }) => {
      if (copied) {
        toasts.show({ message: 'Copied.' })
        return $.evolve({ notice: '' })
      }
      return $.evolve({ notice: why === '' ? 'The image could not be copied: use Download.' : why })
    },
    Scrubbed: ($, { day }) => $.evolve({}).run(ScrollToDay.make({ anchor: anchorOf($.model, day) })),
    Thumbs: ($, { read, failed, gone = [] }) => {
      const answered = new Set([...Object.keys(read), ...Object.keys(failed)])
      const { next, wanted } = withThumbs({
        ...$.model,
        thumbs: { ...$.model.thumbs, ...read },
        gone: [...$.model.gone, ...gone],
        unreadable: { ...$.model.unreadable, ...failed },
        asked: $.model.asked.filter(key => !answered.has(key)),
      })
      return wanted.length === 0 ? $.set(next) : $.set(next).run(LoadThumbs.make({ wanted }))
    },
    Refreshed: $ => $.evolve({ error: '' }).run(LoadMedia.make({ messages: true })),
    // A person took a card out of this panel's list: the address carries the removal, so a reload keeps it out.
    RemoveAsked: ($, { id }) => {
      const item = $.model.items.find(each => each.id === id)
      if (item === undefined) return $.evolve({})
      const key = thumbKey(item)
      if ($.model.removed.includes(key)) return $.evolve({})
      const removed = [...$.model.removed, key]
      return $.evolve({ removed, open: $.model.open === id ? '' : $.model.open }).run(mediaUrl.save({ removed: JSON.stringify(removed) }, 'push'))
    },
    BrokeImage: ($, { key }) =>
      $.model.gone.includes(key)
        ? $.evolve({})
        : $.evolve({ gone: [...$.model.gone, key], unreadable: { ...$.model.unreadable, [key]: 'This picture could not be displayed.' } }),
    Settled: $ => $.evolve({}),
    Failed: ($, { message }) => $.evolve({ error: message, loaded: true, paging: false }),
  },
  subscriptions: ({ model }) => [
    model.loaded && !model.folder
      ? Subscription.make('media', model.scope, scope => threadChanges(scope).pipe(Stream.mapEffect(() => reloaded(scope))))
      : false,
    Subscription.make('mediaUrl', mediaUrl.changes.pipe(Stream.map(values => MediaMessage.ReadUrl({ values })))),
  ],
  view: (h, model) => view(h, model),
})

/** What an undrawn picture is called on its tile: the path a message names, so it can be looked for, or a stored file's name. */
const undrawnName = (item: MediaItem) => (artifactIdOf(item.uri) === undefined ? item.uri : item.name)

/** The picture of a tile, or the empty frame while a path image is read, or why it cannot be. */
const pictureOf = Def.fragment((h, model: Model, item: MediaItem) => {
  const src = srcOf(model, item)
  const why = model.unreadable[thumbKey(item)]
  if (why !== undefined)
    return h.span
      .class(styles.plain)
      .attr('data-media-unreadable', item.id)
      .attr('data-tip', why)
      .children(h.span.class(styles.undrawnPath).children(undrawnName(item)), h.span.class(styles.plainNote).children(why))
  if (src === '') return h.span.class(styles.image).attr('data-media-pending', item.id)
  return h.img
    .class(styles.image)
    .attr('src', src)
    .attr('alt', '')
    .attr('loading', 'lazy')
    .attr('decoding', 'async')
    .attr('draggable', 'false')
    .on('error', MediaMessage.BrokeImage({ key: thumbKey(item) }))
})

const captionOf = Def.fragment((h, item: MediaItem) =>
  h.span
    .class(styles.caption)
    .attr('data-media-caption', '')
    .children(`${item.turn ? '#' + item.turn + ' · ' : ''}${senderName(item)} · ${clock(item.at)}`),
)

const label = (item: MediaItem) =>
  `${kindLabel[item.kind]} ${item.name}${item.turn ? ', turn ' + item.turn : ''}, from ${senderName(item)} at ${clock(item.at)}`

const tileView = Def.fragment((h, model: Model, tile: Tile) => {
  if (tile._tag === 'Pair') {
    const undrawn = [tile.before, tile.after].some(item => model.unreadable[thumbKey(item)] !== undefined)
    return h.button
      .key(tile.before.id)
      .attr('type', 'button')
      .attr('data-media-tile', tile.before.id)
      .attr('data-media-pair', '')
      .attr('aria-label', `Before and after: ${label(tile.before)}`)
      .attr('style', `--media-ratio:${(ratioOf(tile.before) + ratioOf(tile.after)).toFixed(3)}`)
      .class(`${styles.tile} ${styles.pair} ${undrawn ? styles.undrawnPairTile : styles.pairTile}`)
      .on('click', MediaMessage.Opened({ id: tile.before.id }))
      .children(
        h.span.class(styles.half).children(pictureOf(h, model, tile.before), h.span.class(styles.side).children('Before')),
        h.span.class(styles.half).children(pictureOf(h, model, tile.after), h.span.class(styles.side).children('After')),
        captionOf(h, tile.before),
      )
  }
  const item = tile.item
  const ratio = isPicture(item) ? ratioOf(item) : 4 / 3
  const why = isPicture(item) ? model.unreadable[thumbKey(item)] : undefined
  // A missing or refused file cannot open a viewer: the card says why and offers to leave this panel's list.
  if (why !== undefined)
    return h.div
      .key(item.id)
      .attr('data-media-tile', item.id)
      .attr('data-media-kind', item.kind)
      .attr('data-media-unreadable-card', '')
      .attr('data-media-unreadable', item.id)
      .attr('data-tip', why)
      .attr('style', `--media-ratio:${ratio.toFixed(3)}`)
      .class(`${styles.tile} ${styles.undrawnTile} ${styles.unreadableTile}`)
      .children(
        h.span.class(styles.plain).children(
          h.span.class(styles.undrawnPath).children(undrawnName(item)),
          h.span.class(styles.plainNote).children(why),
          Button(h, { props: { type: 'button' }, onPress: MediaMessage.RemoveAsked({ id: item.id }) })
            .attr('data-media-remove', item.id)
            .class(`${buttonClasses.ghostSm} ${styles.removeUndrawn}`)
            .children('Remove from media'),
        ),
        captionOf(h, item),
      )
  return h.button
    .key(item.id)
    .attr('type', 'button')
    .attr('data-media-tile', item.id)
    .attr('data-media-kind', item.kind)
    .attr('aria-label', label(item))
    .attr('style', `--media-ratio:${ratio.toFixed(3)}`)
    .class(`${styles.tile} ${styles.singleTile}`)
    .on('click', MediaMessage.Opened({ id: item.id }))
    .children(
      isPicture(item)
        ? pictureOf(h, model, item)
        : h.span
            .class(styles.plain)
            .children(
              h.span.class(item.kind === 'card' ? iconMasks.chart : iconMasks.file).attr('aria-hidden', 'true'),
              h.span.class(styles.plainName).children(item.name),
              h.span.class(styles.plainNote).children(kindLabel[item.kind]),
            ),
      captionOf(h, item),
    )
})

const dayView = Def.fragment((h, model: Model, day: Day) => {
  const count = day.hours.reduce((total, hour) => total + tilesOf(hour.items).length, 0)
  return h.section
    .key(day.key)
    .attr('id', anchorOf(model, day.key))
    .attr('data-media-day', day.key)
    .class(styles.day)
    .children(
      h.h2.class(styles.dayHead).children(dayLabel(day.at), h.span.class(styles.dayCount).children(String(count))),
      ...day.hours.toReversed().map(group => {
        const tiles = tilesOf(group.items)
        return h.div
          .key(group.hour === '' ? 'all' : group.hour)
          .children(
            group.hour !== '' && h.h3.class(styles.hour).attr('data-media-hour', group.hour).children(group.hour),
            h.div.class(styles.grid).children(...tiles.toReversed().map(tile => tileView(h, model, tile))),
          )
      }),
    )
})

const filtersView = Def.fragment((h, model: Model) => {
  const threads = [...new Map(model.items.map(item => [item.thread, item.threadTitle]))]
  return h.div
    .class(styles.filters)
    .attr('data-media-filters', '')
    .children(
      h.div.class(styles.desktopOnly).children(
        PanelParts.segmented(h, {
          label: 'Sender',
          value: model.sender,
          options: [
            { value: '', label: 'Everyone' },
            { value: 'person', label: 'People' },
            { value: 'agent', label: 'Agents' },
          ],
          onPick: value => MediaMessage.PickedSender({ value }),
          marker: 'data-media-sender',
        }),
      ),
      h.div.class(styles.phoneOnly).children(
        SelectField(h, {
          key: 'media-sender',
          props: {
            id: `media-sender-${model.instance}`,
            label: 'Sender',
            value: model.sender,
            placeholder: 'Everyone',
            options: [
              { value: '', label: 'Everyone' },
              { value: 'person', label: 'People' },
              { value: 'agent', label: 'Agents' },
            ],
          },
          onEmit: event => MediaMessage.PickedSender({ value: event.value }),
        }),
      ),
      // A phone keeps one row: the kind is a menu there, the segments on a wider screen.
      h.div.class(styles.desktopOnly).children(
        PanelParts.segmented(h, {
          label: 'Kind',
          value: model.kind,
          options: [
            { value: '', label: 'All' },
            { value: 'screenshot', label: 'Screenshots' },
            { value: 'image', label: 'Images' },
            { value: 'card', label: 'Pages' },
            { value: 'file', label: 'Files' },
          ],
          onPick: value => MediaMessage.PickedKind({ value }),
          marker: 'data-media-kind-filter',
        }),
      ),
      h.div.class(styles.phoneOnly).children(
        SelectField(h, {
          key: 'media-kind',
          props: {
            id: `media-kind-${model.instance}`,
            label: 'Kind',
            value: model.kind,
            placeholder: 'All kinds',
            options: [
              { value: '', label: 'All kinds' },
              { value: 'screenshot', label: 'Screenshots' },
              { value: 'image', label: 'Images' },
              { value: 'card', label: 'Pages' },
              { value: 'file', label: 'Files' },
            ],
          },
          onEmit: event => MediaMessage.PickedKind({ value: event.value }),
        }),
      ),
      model.scope === '' &&
        threads.length > 1 &&
        SelectField(h, {
          key: 'media-thread',
          props: {
            id: `media-thread-${model.instance}`,
            label: 'Thread',
            value: model.thread,
            placeholder: 'Every thread',
            options: [{ value: '', label: 'Every thread' }, ...threads.map(([value, title]) => ({ value, label: title === '' ? value : title }))],
          },
          onEmit: event => MediaMessage.PickedThread({ value: event.value }),
        }),
      Button(h, { props: { type: 'button' }, onPress: MediaMessage.ToggleMissing() })
        .class(buttonClasses.ghostSm)
        .attr('aria-pressed', String(model.missing === 'show'))
        .attr('data-media-gone', '')
        .children(model.missing === 'show' ? 'Hide missing files' : 'Show missing files'),
      model.missing === 'show' &&
        missingKeys(model).length > 0 &&
        Button(h, { props: { type: 'button' }, onPress: MediaMessage.ClearMissing() })
          .class(buttonClasses.ghostSm)
          .attr('data-media-clear', '')
          .children('Remove missing (' + missingKeys(model).length + ')'),
    )
})

/** The viewer's title: the picture's name, or both names for a pair, which the stage shows whole. */
const titleOf = (model: Model, item: MediaItem) => {
  const partner = partnerOf(model, item)
  const [before, after] = item.pair === 'before' ? [item, partner] : [partner, item]
  return partner === undefined || before === undefined || after === undefined ? item.name : `Before and after · ${before.name} → ${after.name}`
}

/** The viewer's second line: where it is among what the grid shows, the turn, who sent it, when and in which thread. */
const metaOf = (model: Model, item: MediaItem) => {
  const stops = stopsOf(model)
  return `${stopIndex(model, stops, item.id) + 1} of ${stops.length} · ${item.turn ? '#' + item.turn + ' · ' : ''}${senderName(item)} · ${dayLabel(item.at)} ${clock(item.at)}${model.scope === '' ? ` · ${item.threadTitle}` : ''}`
}

/** The viewer's stage: the picture (or both sides of a pair), a page's or file's name with Open, never its markup. */
const stageOf = Def.fragment((h, model: Model, item: MediaItem) => {
  const partner = partnerOf(model, item)
  const full = (each: MediaItem, paired: boolean) => {
    const src = srcOf(model, each)
    if (src === '')
      return h.div
        .class(styles.fileCard)
        .attr('aria-busy', 'true')
        .children(model.unreadable[thumbKey(each)] ?? 'Reading the image…')
    const zoom = model.pictures[each.id] ?? ImageZoom.fitted(each.id)
    return h.div
      .key(each.id)
      .class(model.actualSize ? '' : styles.picture)
      .attr('data-media-scale', String(zoom.scale))
      .onMount(ZoomImage({ uri: each.id }).pipe(Mount.map(gesture => MediaMessage.PictureGesture({ id: each.id, gesture }))))
      .children(
        h.img
          .class([styles.full, paired ? styles.fullPair : '', model.actualSize ? styles.fullZoom : ''].join(' '))
          .attr('src', src)
          .attr('alt', each.name)
          .attr('draggable', 'false')
          .attr('data-media-full', each.id)
          .style(zoom.scale === 1 ? {} : { transform: ImageZoom.transform(zoom), transformOrigin: '0 0' }),
      )
  }
  if (!isPicture(item)) return h.div.class(styles.fileCard).attr('data-media-full', item.id).children(`${kindLabel[item.kind]}: ${item.name}`)
  if (partner === undefined || !isPicture(partner))
    return h.div.class([styles.stage, model.actualSize ? styles.stageZoom : ''].join(' ')).children(h.figure.class(styles.figure).children(full(item, false)))
  const [before, after] = item.pair === 'before' ? [item, partner] : [partner, item]
  return h.div
    .class([styles.stage, model.actualSize ? styles.stageZoom : ''].join(' '))
    .attr('data-media-compare', '')
    .children(
      h.figure.class(styles.figure).children(full(before, true), h.figcaption.class(styles.figureLabel).children('Before')),
      h.figure.class(styles.figure).children(full(after, true), h.figcaption.class(styles.figureLabel).children('After')),
    )
})

const viewerView = Def.fragment((h, model: Model) => {
  const zoomed = isZoomed(model)
  const item = model.items.find(each => each.id === model.open)
  const previous = stepOf(model, -1)
  const next = stepOf(model, 1)
  const src = item === undefined ? '' : srcOf(model, item)
  return Dialog(h, {
    key: `media-viewer-${model.instance}`,
    props: { open: item !== undefined, id: `media-viewer-${model.instance}` },
    onEmit: { RequestedOpen: () => undefined, RequestedClose: () => MediaMessage.Closed(), Settled: () => undefined },
    view: (dialog: AlertDialogParts) =>
      h.div.attr('data-media-viewer', item?.id ?? '').children(
        dialog.portal(h.dialog)?.children(
          dialog.backdrop(h.div.class(styles.backdrop)),
          dialog.viewport(h.div.class(styles.viewport)).children(
            dialog
              .popup(h.div.class(styles.popup))
              .on('keydown', ({ key }) =>
                key === 'ArrowLeft' ? MediaMessage.Stepped({ delta: -1 }) : key === 'ArrowRight' ? MediaMessage.Stepped({ delta: 1 }) : undefined,
              )
              .children(
                dialog.title(h.h2.class(srOnly)).children(item?.name ?? 'Media'),
                item !== undefined &&
                  h.div.class(styles.top).children(
                    h.div
                      .class(styles.lead)
                      .children(
                        dialog
                          .initialFocus(h.button)
                          .attr('type', 'button')
                          .attr('aria-label', 'Close')
                          .attr('data-media-close', '')
                          .class(styles.iconButton)
                          .on('click', MediaMessage.Closed())
                          .children(h.span.class(iconMasks.close).attr('aria-hidden', 'true')),
                        h.div
                          .class(styles.heading)
                          .children(
                            h.span.class(styles.titleText).attr('data-media-title', '').children(titleOf(model, item)),
                            h.span.class(styles.factsText).attr('data-media-facts', '').children(metaOf(model, item)),
                          ),
                      ),
                    h.div.class(styles.actions).children(
                      model.notice !== '' && h.span.attr('role', 'status').attr('data-media-notice', '').children(model.notice),
                      h.button
                        .attr('type', 'button')
                        .attr('data-media-jump', '')
                        .class(styles.jump)
                        .on('click', MediaMessage.Jumped())
                        .attr('aria-label', 'Jump to message')
                        .children(h.span.class(iconMasks.chat).attr('aria-hidden', 'true'), h.span.class(styles.desktopOnly).children('Jump to message')),
                      isPicture(item) &&
                        h.button
                          .attr('type', 'button')
                          .attr('aria-label', zoomed ? 'Fit to screen' : 'Actual size')
                          .attr('aria-pressed', String(zoomed))
                          .attr('data-media-zoom', String(zoomed))
                          .class(`${styles.iconButton} ${styles.desktopOnly}`)
                          .on('click', MediaMessage.Zoomed())
                          .children(h.span.class(zoomed ? iconMasks.collapse : iconMasks.expand).attr('aria-hidden', 'true')),
                      isPicture(item) &&
                        h.button
                          .attr('type', 'button')
                          .attr('aria-label', 'Copy image')
                          .attr('data-media-copy', '')
                          .attr('disabled', src === '' ? '' : undefined)
                          .class(styles.iconButton)
                          .on('click', MediaMessage.Copied())
                          .children(h.span.class(iconMasks.copy).attr('aria-hidden', 'true')),
                      src !== '' &&
                        h.a
                          .attr('href', src)
                          .attr('download', item.name)
                          .attr('aria-label', 'Download')
                          .attr('data-media-download', '')
                          .class(styles.iconButton)
                          .children(h.span.class(iconMasks.download).attr('aria-hidden', 'true')),
                    ),
                  ),
                item !== undefined && stageOf(h, model, item),
                h.div.class(styles.bottomSteps).children(
                  h.button
                    .attr('type', 'button')
                    .attr('aria-label', 'Previous')
                    .attr('disabled', previous === undefined ? '' : undefined)
                    .class(styles.iconButton)
                    .on('click', MediaMessage.Stepped({ delta: -1 }))
                    .children(h.span.class(`${iconMasks.chevron} ${styles.flipped}`).attr('aria-hidden', 'true')),
                  h.button
                    .attr('type', 'button')
                    .attr('aria-label', 'Next')
                    .attr('disabled', next === undefined ? '' : undefined)
                    .class(styles.iconButton)
                    .on('click', MediaMessage.Stepped({ delta: 1 }))
                    .children(h.span.class(iconMasks.chevron).attr('aria-hidden', 'true')),
                ),
                h.button
                  .attr('type', 'button')
                  .attr('aria-label', 'Previous')
                  .attr('data-media-previous', '')
                  .attr('disabled', previous === undefined ? '' : undefined)
                  .class(`${styles.step} ${styles.previous}`)
                  .on('click', MediaMessage.Stepped({ delta: -1 }))
                  .children(h.span.class(`${iconMasks.chevron} ${styles.flipped}`).attr('aria-hidden', 'true')),
                h.button
                  .attr('type', 'button')
                  .attr('aria-label', 'Next')
                  .attr('data-media-next', '')
                  .attr('disabled', next === undefined ? '' : undefined)
                  .class(`${styles.step} ${styles.next}`)
                  .on('click', MediaMessage.Stepped({ delta: 1 }))
                  .children(h.span.class(iconMasks.chevron).attr('aria-hidden', 'true')),
              ),
          ),
        ),
      ),
  })
})

/** The folder's files counted the way Clean-up counts them (a drawing apart, a recording as a picture), so the two can be compared. */
const folderCount = (model: Model) => {
  const pages = model.paths.filter(path => /\.html?$/iu.test(path)).length
  const drawings = model.paths.filter(path => /\.svg$/iu.test(path)).length
  const said = [
    { count: model.paths.length - pages - drawings, one: 'picture' },
    { count: pages, one: 'page' },
    { count: drawings, one: 'drawing' },
  ].filter(({ count }) => count > 0)
  return `${said.map(TextKit.plural).join(', ')} in .tmp${model.more === null ? '' : ' so far'}`
}

const folderView = Def.fragment((h, model: Model) =>
  h.div.class(styles.scroller).children(
    h.h2
      .class(styles.dayHead)
      .children(
        "In this thread's folder",
        model.paths.length > 0 && h.span.class(styles.dayCount).attr('data-media-folder-count', '').children(folderCount(model)),
      ),
    h.div.class(styles.grid).children(
      ...model.paths.map(path => {
        const key = thumbKey({ thread: model.scope, uri: path })
        const src = model.thumbs[key]
        const button = h.button
          .key(path)
          .attr('type', 'button')
          .attr('style', '--media-ratio:1')
          .class(`${styles.tile} ${styles.singleTile}`)
          .attr('data-tip', path)
          .on('click', MediaMessage.OpenFile({ path }))
        const tile = /\.(?:html?|mp4|webm|mov)$/iu.test(path)
          ? button
          : button.onMount(NearView({ visibleOnly: true }).pipe(Mount.map(visible => MediaMessage.VisibleFile({ path, visible }))))
        return tile.children(
          src
            ? h.img.class(styles.image).attr('src', src).attr('alt', path).attr('loading', 'lazy')
            : h.span
                .class(styles.plain)
                .children(
                  h.span.class(iconMasks.file).attr('aria-hidden', 'true'),
                  h.span.class(styles.plainName).children(path.split('/').at(-1) ?? path),
                  model.unreadable[key] && h.span.children('Preview unavailable'),
                ),
        )
      }),
    ),
    model.reading && PanelParts.loading(h, { label: 'Reading the folder', rows: 2 }),
    model.folderError !== '' && PanelParts.error(h, { message: model.folderError, action: { label: 'Retry', onPress: MediaMessage.MoreFiles() } }),
    !model.reading &&
      model.folderError === '' &&
      model.more === null &&
      model.paths.length === 0 &&
      PanelParts.empty(h, {
        icon: panelIcons.box,
        title: 'No pictures or pages in .tmp',
        text: 'What the agent saves in the .tmp folder of this thread shows here.',
      }),
    !model.reading &&
      model.folderError === '' &&
      model.more !== null &&
      h.div
        .key(model.more)
        .class(styles.stillReading)
        .onMount(NearView({ visibleOnly: true }).pipe(Mount.map(visible => (visible ? MediaMessage.MoreFiles() : MediaMessage.Settled()))))
        .children('Loading…'),
  ),
)

/** What the panel shows under its filters: loading, nothing (with why), or the grid and its date rail. */
const contentOf = Def.fragment((h, model: Model) => {
  if (!model.loaded) return PanelParts.loading(h, { label: 'Reading the media', rows: 3 })
  if (model.error !== '') return null
  const visible = visibleOf(model)
  const pending = model.asked.length > 0 || model.paging
  if (visible.length === 0 && !pending && model.cursor === null) {
    const none = model.items.length === 0
    const title = none ? (model.scope === '' ? 'No pictures or files yet' : 'No pictures or files in this thread yet') : 'Nothing matches'
    return h.div.attr('data-media-empty', '').children(
      PanelParts.empty(h, {
        icon: panelIcons.box,
        title,
        text: none ? 'Paste a screenshot into a message, or ask the agent for one, and it lands here.' : 'Check your filters or show missing files.',
      }),
    )
  }
  const days = daysOf(visible).toReversed()
  const after = model.cursor
  const end = pending
    ? visible.length === 0
      ? null
      : h.div.class(styles.stillReading).children('Loading…')
    : after === null
      ? null
      : h.div
          .key(after)
          .attr('data-media-end', '')
          .class(styles.stillReading)
          .onMount(NearView({ visibleOnly: true }).pipe(Mount.map(visible => (visible ? MediaMessage.Older({ cursor: after }) : MediaMessage.Settled()))))
          .children('Loading…')
  return h.div.class(styles.body).children(
    h.div
      .attr('data-media-scroller', '')
      .attr('data-media-order', 'newest')
      .class(styles.scroller)
      .children(
        h.div
          .class(after === null ? '' : styles.firstPage)
          .children(
            ...days.map(day => dayView(h, model, day)),
            after !== null &&
              !pending &&
              h.p
                .class(styles.stillReading)
                .children(visible.length === 0 ? 'No matches in recent messages. Scroll for older media.' : 'Scroll for older media'),
            pending && visible.length === 0 && PanelParts.loading(h, { label: 'Reading the pictures and files…', rows: 2, marker: 'data-media-page-loading' }),
          ),
        end,
      ),
    !(days.length < 2) &&
      h.nav
        .attr('aria-label', 'Dates')
        .attr('data-media-rail', '')
        .class(styles.rail)
        .children(
          ...days.map(day =>
            h.button
              .key(day.key)
              .attr('type', 'button')
              .attr('data-media-rail-day', day.key)
              .class(styles.railDay)
              .on('click', MediaMessage.Scrubbed({ day: day.key }))
              .children(railLabel(day.at)),
          ),
        ),
  )
})

const view = Def.fragment((h, model: Model) => {
  const active = [model.kind, model.sender, model.thread, model.missing].filter(Boolean).length
  return h.section
    .attr('data-media-panel', '')
    .attr('data-media-scope', model.scope)
    .attr('data-media-instance', model.instance)
    .attr('aria-busy', String(!model.loaded))
    .attr('data-panel-page', '')
    .class(`${panelClasses.pageLane} ${styles.page}`)
    .children(
      PanelParts.header(h, {
        title: model.scope === '' ? 'All media' : 'Media',
        count: model.folder ? undefined : model.loaded && model.error === '' ? stopsOf(model).length : undefined,
      }),
      model.error !== '' &&
        h.div.attr('data-media-error', '').children(
          PanelParts.error(h, {
            message: model.error,
            recovery: 'It reads again on its own every minute.',
            action: { label: 'Retry', onPress: MediaMessage.Refreshed() },
          }),
        ),
      h.div.class(styles.bar).children(
        model.scope !== '' &&
          PanelParts.segmented(h, {
            label: 'Where from',
            value: model.folder ? 'folder' : '',
            options: [
              { value: '', label: 'Messages' },
              { value: 'folder', label: 'Folder' },
            ],
            onPick: value => MediaMessage.Folder({ show: value === 'folder' }),
            marker: 'data-media-from',
          }),
        !model.folder &&
          Button(h, { props: { type: 'button' }, onPress: MediaMessage.Filters() })
            .class(buttonClasses.ghostSm)
            .attr('data-media-filter', '')
            .attr('aria-expanded', String(model.filters))
            .children(h.span.class(iconMasks.filter).attr('aria-hidden', 'true'), active ? 'Filter (' + active + ')' : 'Filter'),
      ),
      !model.folder && model.filters && filtersView(h, model),
      !model.folder &&
        model.undo.length > 0 &&
        h.div.class(styles.filters).children(
          'Removed from Media',
          Button(h, { props: { type: 'button' }, onPress: MediaMessage.Undo() })
            .class(buttonClasses.ghostSm)
            .attr('data-media-undo', '')
            .children('Undo'),
        ),
      model.folder ? folderView(h, model) : contentOf(h, model),
      viewerView(h, model),
    )
})

export const MediaEvents = IslandEvents

export const Media = MediaNoDeps.pipe(Component.provide([LoadMedia.layer, LoadOlder.layer, LoadThumbs.layer, LoadFolder.layer], { local: true }))

export default { component: Media, events: MediaEvents } satisfies IslandModule
