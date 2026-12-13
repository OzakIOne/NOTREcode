import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { KernelClient } from '@notrecode/web-plugin/client'
import { settingsNote } from '@notrecode/web-plugin/design'
import { panelClasses, panelIcons, PanelParts } from '@notrecode/web-plugin/panel'
import { describeError } from '@notrecode/web-plugin/errors'
import { Context, Effect, Option, Schema, Stream } from 'effect'
import { type Artifact, Artifact as ArtifactSchema, artifactsGet, artifactsList } from '../contracts.ts'
import { isTextual } from '../sniff.ts'
import { deliverablesThreadParam } from '../ui-metadata.ts'
import { sandboxedPage } from './sandboxed-page.ts'

/**
 * The Deliverables panel (`VISION.md` line 118, "a view of deliverables"): one thread's stored files, newest first,
 * paged by the cursor `artifacts.list` returns, and each one previewed one at a time — an image from its read handle,
 * text as it is, a page in the same sandboxed frame the conversation's cards use (`sandboxed-page.ts`). It reads
 * `artifacts.list` and `artifacts.get` only: storing a deliverable is the agent's call and deleting one is the person's
 * decision, made in the thread, so this panel offers neither.
 *
 * An Effect UI island (`effect-ui/island.ts`): its kind comes from the plugin's own `ui-metadata.ts` (`contributeUi`),
 * so no line of `apps/web` names it, and it reads through the page's connection.
 *
 * The thread is the panel's `threadId` parameter (`IslandParams`), so two panels keep two threads' deliverables apart.
 * A panel a view opens without one lists the installation's newest files and says where the parameter comes from.
 *
 * A reader's place (Inspiration 14): a list that updates — the poll below, or the refresh a person pressed — keeps the
 * open preview, its text and its scroll offset instead of closing it or jumping to the top.
 */

/** How many files one page asks for: enough to read, few enough that the list draws at once. */
const pageSize = 25

/** How much text a preview reads: a page or a long note, not a download through the connection. */
const previewChars = 200_000

/** How often an open panel re-reads its thread, so a deliverable stored while the reader watches appears. */
const refreshEvery = '5 seconds'

/** One page as the panel needs it, named so the poll's Stream keeps its element type. */
type Page = {
  readonly artifacts: ReadonlyArray<Artifact>
  /** `artifacts.list` answers the next cursor, absent on the last page. */
  readonly next: string | null | undefined
  readonly totalBytes: number
}

/** What a preview draws: an image, text, a page, or nothing a panel may draw (a video, a PDF, an archive). */
export const ArtifactPreview = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(['image', 'text', 'html', 'file']),
  name: Schema.String,
  /** The read handle's path: `artifacts.open` redeems it on the server, so no byte reaches the page unauthorized. */
  href: Schema.String,
  /** An image's bytes as a `data:` URL, read through `artifacts.get`: authorized, and no route the page must reach. */
  src: Schema.NullOr(Schema.String),
  text: Schema.NullOr(Schema.String),
  truncated: Schema.Boolean,
})
export type ArtifactPreview = typeof ArtifactPreview.Type

/** The types the artifacts route serves inline (`packages/runtime/src/artifacts-mount.ts`): no other one is an image. */
const imageTypes: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

const kindOf = (mediaType: string): ArtifactPreview['kind'] => {
  if (imageTypes.has(mediaType)) return 'image'
  if (mediaType === 'text/html') return 'html'
  return isTextual(mediaType) ? 'text' : 'file'
}

export const DeliverablesMessage = UiSchema.TaggedEnum({
  Loaded: { thread: Schema.String, artifacts: Schema.Array(ArtifactSchema), next: Schema.NullOr(Schema.String), totalBytes: Schema.Int },
  PageLoaded: { thread: Schema.String, artifacts: Schema.Array(ArtifactSchema), next: Schema.NullOr(Schema.String) },
  /** A list that arrived while something was open: the open preview and the reader's place stay. */
  Reloaded: { thread: Schema.String, artifacts: Schema.Array(ArtifactSchema), next: Schema.NullOr(Schema.String), totalBytes: Schema.Int },
  ClickedMore: {},
  Refreshed: {},
  Previewed: { id: Schema.String },
  LoadedPreview: { preview: ArtifactPreview },
  Scrolled: { id: Schema.String, top: Schema.Int },
  Failed: { message: Schema.String },
})

/** One page of `artifacts.list`, keyed on the thread it belongs to: the read both the panel and its poll make. */
const listPage = (client: Context.Service.Shape<typeof KernelClient>, thread: string, cursor?: string) => {
  // A panel without a thread reads the whole installation; a page names the cursor the last one returned.
  const ofThread = thread === '' ? { limit: pageSize } : { limit: pageSize, thread }
  return client.invoke(artifactsList, cursor === undefined ? ofThread : { ...ofThread, cursor })
}

/**
 * `artifacts.list`: the newest page of this panel's thread, or of the whole installation when the panel names none.
 * The thread is read once, where the host supplies it: another thread is another mount and another read.
 */
export class LoadDeliverables extends Command.Service<LoadDeliverables>()('deliverables-island/LoadDeliverables', {
  args: {},
  success: DeliverablesMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const params = yield* IslandParams

      const thread = params[deliverablesThreadParam] ?? ''
      return () =>
        listPage(client, thread).pipe(
          Effect.match({
            onSuccess: page => DeliverablesMessage.Loaded({ thread, artifacts: page.artifacts, next: page.next, totalBytes: page.totalBytes }),
            onFailure: error => DeliverablesMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** The next page: `artifacts.list` again with the cursor the last page returned. */
export class LoadPage extends Command.Service<LoadPage>()('deliverables-island/LoadPage', {
  args: { thread: Schema.String, cursor: Schema.NonEmptyString },
  success: DeliverablesMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ thread, cursor }: { readonly thread: string; readonly cursor: string }) =>
        listPage(client, thread, cursor).pipe(
          Effect.match({
            onSuccess: page => DeliverablesMessage.PageLoaded({ thread, artifacts: page.artifacts, next: page.next }),
            onFailure: error => DeliverablesMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/**
 * `artifacts.get`: one artifact's bytes and its read handle. A page or a note is read as text; an image as base64, which
 * the panel draws as a `data:` URL — the same authorized read, without a route the page must reach. The handle is what
 * `artifacts.open` redeems for the raw file either way.
 */
export class LoadPreview extends Command.Service<LoadPreview>()('deliverables-island/LoadPreview', {
  args: { id: Schema.String },
  success: DeliverablesMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ id }: { readonly id: string }) =>
        Effect.gen(function* () {
          const read = yield* client.invoke(artifactsGet, { id, include: 'text', maxChars: previewChars })
          const kind = kindOf(read.artifact.mediaType)
          const name = read.artifact.name ?? read.artifact.id
          const href = read.handle.path
          if (kind !== 'image')
            return DeliverablesMessage.LoadedPreview({
              preview: { id: read.artifact.id, kind, name, href, src: null, text: read.text, truncated: read.truncated },
            })
          const image = yield* client.invoke(artifactsGet, { id, include: 'base64' })

          return DeliverablesMessage.LoadedPreview({
            preview: {
              id: read.artifact.id,
              kind,
              name,
              href,
              src: image.base64 === null ? null : `data:${read.artifact.mediaType};base64,${image.base64}`,
              text: null,
              truncated: false,
            },
          })
        }).pipe(
          Effect.match({
            onSuccess: message => message,
            onFailure: error => DeliverablesMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

const styles = {
  row: css.class({
    display: 'flex',
    alignItems: 'stretch',
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  open: css.class({
    display: 'flex',
    flex: 1,
    flexDirection: 'column',
    alignItems: 'flex-start',
    justifyContent: 'center',
    gap: 0.25,
    minWidth: 0,
    minHeight: '44px',
    paddingBlock: 1.25,
    paddingInline: 2,
    border: 'none',
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
  }),
  name: css.class({ fontSize: 'sm', fontWeight: 'medium', overflowWrap: 'anywhere' }),
  facts: css.class({ color: 'fg-muted', fontSize: 'xs', fontVariantNumeric: 'tabular-nums' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1, marginTop: 1.5 }),
  preview: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    marginTop: 2,
    paddingTop: 2,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
  }),
  previewHead: css.class({ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1.5, flexWrap: 'wrap' }),
  previewName: css.class({ margin: 0, fontSize: 'sm', fontWeight: 'medium', overflowWrap: 'anywhere' }),
  raw: css.class({ display: 'inline-flex', alignItems: 'center', minHeight: '44px', fontSize: 'sm', color: 'accent-ink' }),
  scroller: css.class({ maxHeight: '46vh', overflowY: 'auto', margin: 0 }),
  text: css.class({ margin: 0, fontFamily: 'mono', fontSize: 'sm', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }),
  image: css.class({ display: 'block', maxWidth: '100%', height: 'auto', borderWidth: '1px', borderStyle: 'solid', borderColor: 'border', borderRadius: 'lg' }),
  frame: css.class({ display: 'block', width: '100%', height: '420px', border: 'none', borderRadius: 'lg' }),
}

const DeliverablesModel = Schema.Struct({
  /** The thread the rows belong to; `''` when the panel was opened without one. */
  thread: Schema.String,
  rows: Schema.Array(ArtifactSchema),
  next: Schema.NullOr(Schema.String),
  totalBytes: Schema.Int,
  /** The artifact whose preview is open, and what it holds once read. */
  open: Schema.NullOr(Schema.String),
  preview: Schema.NullOr(ArtifactPreview),
  /** The reader's place: the preview it belongs to, and how far it was scrolled. */
  place: Schema.Struct({ id: Schema.String, top: Schema.Int }),
  busy: Schema.Boolean,
  error: Schema.String,
})

type DeliverablesModel = typeof DeliverablesModel.Type

const DeliverablesDef = Html.component({ name: 'Deliverables', model: DeliverablesModel, message: DeliverablesMessage, events: IslandEvents })

/** `12 Mar, 14:02` in the reader's own zone: when the file was stored, which is what orders the list. */
const moment = (at: number): string =>
  new Date(at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })

/** Bytes as a person reads them: `9.4 kB`, the way a file manager shows a deliverable's size. */
const size = (bytes: number): string => {
  if (bytes < 1_000) return `${bytes} B`
  if (bytes < 1_000_000) return `${(bytes / 1_000).toFixed(1)} kB`
  return `${(bytes / 1_000_000).toFixed(1)} MB`
}

/** What a row says under its name: the type, the size and when it was stored. */
const facts = (row: Artifact): string => `${row.mediaType} · ${size(row.size)} · ${moment(row.createdAt)}${row.pinned ? ' · kept' : ''}`

/**
 * The list after an update: the fresh rows, and the open preview only while its artifact is still there. A removed
 * artifact closes its preview, because there is nothing left to show.
 */
const merged = (model: DeliverablesModel, rows: ReadonlyArray<Artifact>): Partial<DeliverablesModel> =>
  model.open !== null && !rows.some(row => row.id === model.open)
    ? { rows: [...rows], open: null, preview: null, place: { id: '', top: 0 } }
    : { rows: [...rows] }

export const DeliverablesNoDeps = DeliverablesDef.make({
  init: $ =>
    $.set({
      thread: '',
      rows: [],
      next: null,
      totalBytes: 0,
      open: null,
      preview: null,
      place: { id: '', top: 0 },
      busy: false,
      error: '',
    }).run(LoadDeliverables.make()),
  update: {
    Loaded: ($, { thread, artifacts, next, totalBytes }) => $.evolve({ thread, rows: [...artifacts], next, totalBytes, busy: false, error: '' }),
    PageLoaded: ($, { artifacts, next }) => $.evolve({ rows: [...$.model.rows, ...artifacts], next, busy: false, error: '' }),
    // An update never moves the reader: the open preview, its text and the offset stay.
    Reloaded: ($, { artifacts, next, totalBytes }) => $.evolve({ ...merged($.model, artifacts), next, totalBytes, busy: false, error: '' }),
    ClickedMore: $ =>
      $.model.next === null ? $.evolve({}) : $.evolve({ busy: true, error: '' }).run(LoadPage.make({ thread: $.model.thread, cursor: $.model.next })),
    Refreshed: $ => $.evolve({ busy: true, error: '' }).run(LoadDeliverables.make()),
    Previewed: ($, { id }) =>
      $.evolve({
        open: id,
        preview: null,
        // A new preview starts at the top: the place the last one kept is not this one's.
        place: { id, top: 0 },
        busy: true,
        error: '',
      }).run(LoadPreview.make({ id })),
    LoadedPreview: ($, { preview }) => $.evolve({ preview, busy: false, error: '' }),
    Scrolled: ($, { id, top }) => $.evolve({ place: { id, top } }),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
  },
  subscriptions: ({ model }) => [
    // While a thread is shown: one read per tick, keyed on the thread, so a stored deliverable appears without a press.
    model.thread === ''
      ? false
      : Subscription.make('deliverables', model.thread, thread =>
          Stream.tick(refreshEvery).pipe(
            Stream.mapEffect((): Effect.Effect<Option.Option<Page>, never, KernelClient> =>
              KernelClient.use(client => listPage(client, thread).pipe(Effect.option)),
            ),
            // A poll that failed says nothing: the panel's own line reports the reads a person asked for.
            Stream.flatMap(page =>
              Option.match(page, {
                onNone: () => Stream.empty,
                onSome: (read: Page) =>
                  Stream.make(DeliverablesMessage.Reloaded({ thread, artifacts: read.artifacts, next: read.next ?? null, totalBytes: read.totalBytes })),
              }),
            ),
          ),
        ),
  ],
  view: (h, model) => view(h, model),
})

const rowView = DeliverablesDef.fragment((h, model: DeliverablesModel, row: Artifact) =>
  h.li
    .key(row.id)
    .attr('data-artifact', row.id)
    .class(styles.row)
    .children(
      h.button
        .attr('type', 'button')
        .attr('data-deliverable-open', row.id)
        .attr('aria-label', `Preview ${row.name ?? row.id}`)
        .class(styles.open)
        .on('click', () => DeliverablesMessage.Previewed({ id: row.id }))
        .children(h.span.class(styles.name).children(row.name ?? row.id), h.span.class(styles.facts).children(facts(row))),
    ),
)

/** The preview's body: an image from its handle, the text as it is, a page in the sandboxed frame, or why not. */
const previewBody = DeliverablesDef.fragment((h, model: DeliverablesModel, preview: ArtifactPreview) => {
  const top = model.place.id === preview.id ? model.place.top : 0
  switch (preview.kind) {
    case 'image':
      return h.img
        .attr('data-deliverables-image', '')
        .attr('src', preview.src ?? '')
        .attr('alt', preview.name)
        .class(styles.image)
    case 'html':
      return (
        h.iframe
          .attr('data-deliverables-frame', '')
          .attr('aria-label', `${preview.name}, a stored page`)
          // An opaque origin, scripts only: it cannot read the page, the kernel or a cookie, and its document allows no network.
          .attr('sandbox', 'allow-scripts')
          .attr('srcdoc', sandboxedPage(preview.text ?? ''))
          .class(styles.frame)
      )
    case 'text':
      return (
        h.div
          .attr('data-deliverables-scroller', '')
          .attr('data-deliverables-scroll', String(top))
          .attr('tabindex', '0')
          .attr('aria-label', `${preview.name}, the stored text`)
          .class(styles.scroller)
          .on('scroll', ({ top: scrolled }) => DeliverablesMessage.Scrolled({ id: preview.id, top: scrolled }))
          // The reader's place, written back on every commit after a list update: the element only moves if it drifted.
          .prop('scrollTop', top)
          .children(
            h.pre
              .attr('data-deliverables-preview-text', '')
              .class(styles.text)
              .children(preview.text ?? ''),
          )
      )
    case 'file':
      return h.p.attr('data-deliverables-no-preview', '').class(settingsNote).children('This panel draws no preview of this file: Open raw shows it.')
  }
})

/** One open deliverable: its name, the read handle that opens the raw bytes, and the preview itself. */
const previewPane = DeliverablesDef.fragment((h, model: DeliverablesModel, preview: ArtifactPreview) =>
  h.section
    .attr('data-deliverables-preview', preview.id)
    .class(styles.preview)
    .children(
      h.div.class(styles.previewHead).children(
        h.h3.attr('data-deliverables-preview-name', '').class(styles.previewName).children(preview.name),
        h.a
          .attr('data-deliverable-raw', '')
          // The read handle `artifacts.get` minted for this one artifact, which `artifacts.open` verifies before any byte.
          .attr('href', preview.href)
          .attr('target', '_blank')
          .attr('rel', 'noopener noreferrer')
          .class(styles.raw)
          .children('Open raw'),
      ),
      previewBody(h, model, preview),
      preview.truncated ? h.p.class(settingsNote).children(`Shortened to the first ${previewChars.toLocaleString()} characters.`) : [],
    ),
)

const view = DeliverablesDef.fragment((h, model: DeliverablesModel) =>
  h.section
    .attr('id', 'deliverables-panel')
    .attr('data-deliverables-panel', '')
    .attr('data-deliverables-thread', model.thread)
    .attr('aria-busy', String(model.busy))
    .attr('data-panel-page', '')
    .class(panelClasses.pageLane)
    .children(
      PanelParts.header(h, {
        title: 'Deliverables',
        count: model.error === '' ? model.rows.length : undefined,
        subtitle: 'Files agents stored or a message attached: open one to preview it.',
        actions: [
          Button(h, { props: { type: 'button', disabled: model.busy }, onPress: DeliverablesMessage.Refreshed() })
            .attr('data-deliverables-refresh', '')
            .class(buttonClasses.secondarySm)
            .children('Refresh'),
        ],
      }),
      model.error === ''
        ? h.p.attr('id', 'deliverables-error').attr('data-deliverables-error', '')
        : h.div
            .attr('id', 'deliverables-error')
            .attr('data-deliverables-error', '')
            .children(PanelParts.error(h, { message: model.error })),
      model.thread === ''
        ? h.p
            .attr('data-deliverables-any-thread', '')
            .class(panelClasses.note)
            .children('These are the newest files of the whole installation. Open this panel beside a thread to see only that thread’s files.')
        : [],
      model.rows.length === 0
        ? model.error === ''
          ? h.div.attr('data-deliverables-empty', '').children(
              PanelParts.empty(h, {
                icon: panelIcons.box,
                title: model.thread === '' ? 'No file stored yet' : 'No file on this thread yet',
                text:
                  model.thread === ''
                    ? 'Ask the agent for a page or a diagram, or attach a file to a message, and it lands here too.'
                    : 'Ask the agent for a page or a diagram, or attach a file to a message.',
              }),
            )
          : []
        : h.ul
            .attr('id', 'deliverables-list')
            .attr('data-deliverables-list', '')
            .class(panelClasses.list)
            .children(...model.rows.map(row => rowView(h, model, row))),
      model.error === '' && model.rows.length > 0
        ? h.p
            .attr('data-deliverables-total', '')
            .class(panelClasses.note)
            .children(`${model.rows.length} stored, ${size(model.totalBytes)}`)
        : [],
      model.next === null
        ? []
        : h.div.class(styles.actions).children(
            Button(h, { props: { type: 'button', disabled: model.busy }, onPress: DeliverablesMessage.ClickedMore() })
              .attr('data-deliverables-more', '')
              .class(buttonClasses.secondarySm)
              .children('More files'),
          ),
      model.preview === null ? [] : previewPane(h, model, model.preview),
    ),
)

/** What the panel tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const DeliverablesEvents = IslandEvents

/** Deliverables on Effect UI: its two reads and its page run through the page's connection. */
export const Deliverables = DeliverablesNoDeps.pipe(Component.provide([LoadDeliverables.layer, LoadPage.layer, LoadPreview.layer], { local: true }))

export default { component: Deliverables, events: DeliverablesEvents } satisfies IslandModule
