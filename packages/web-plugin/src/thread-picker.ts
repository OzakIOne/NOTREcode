import { Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Combobox } from '@effect/ui-kit'
import { classes, inlineError, truncate } from './design.ts'
import { closeButton, dialogClasses } from './dialog-chrome.ts'
import { describeError } from './errors.ts'
import { iconMasks } from './icons.ts'
import { css } from '@notrecode/design/css'
import { Effect, Schema, Stream } from 'effect'
import { KernelClient } from './client.ts'
import { fuzzyRank } from './fuzzy.ts'

/**
 * The dialog that asks for one thread (where a queued message moves, which thread works on a task): every thread the caller
 * can list but the ones `without` names, ranked by `fuzzyRank` as the person types, each row naming its project's last
 * folder. A pick answers the chosen thread's id and title and changes nothing itself; Escape, the close button or a press outside
 * closes without one. The view that opens it names the operation that lists the threads, so a page without that plugin says why
 * it is empty.
 */

const PickerThread = Schema.Struct({ id: Schema.String, title: Schema.String, project: Schema.NullOr(Schema.String) })

const Listed = Schema.Struct({ threads: Schema.Array(PickerThread) })

const PickerProps = Schema.Struct({
  /** Names its DOM ids: one per open picker. */
  id: Schema.String,
  title: Schema.String,
  /** What it says when there is no thread to offer. */
  empty: Schema.String,
  /** A line under the title, for what a pick does and does not do. */
  note: Schema.optionalKey(Schema.String),
  /** The operation that lists the threads it offers; left out when the caller has them already. */
  from: Schema.optionalKey(Schema.String),
  /** The threads themselves, without `from`. */
  threads: Schema.optionalKey(Schema.Array(PickerThread)),
  /** The threads it does not offer. */
  without: Schema.Array(Schema.String),
})

const ThreadPickerEvents = UiSchema.TaggedEnum({
  Chosen: { threadId: Schema.String, title: Schema.String },
  Closed: {},
})

const PickerMessage = UiSchema.TaggedEnum({
  Loaded: { threads: Schema.Array(PickerThread) },
  Failed: { message: Schema.String },
  Typed: { value: Schema.String },
  Picked: { value: Schema.String },
  Cancelled: {},
})

const PickerModel = Schema.Struct({
  loaded: Schema.Boolean,
  threads: Schema.Array(PickerThread),
  query: Schema.String,
  error: Schema.String,
})

/** The threads a person may pick: the first page the named operation lists, in its order (most recently updated first). */
const watchThreads = ([, from]: readonly [string, string]) =>
  Stream.fromEffect(
    KernelClient.use(client =>
      client.invokeById(from, { limit: 100 }, { readOnly: true }).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Listed)),
        Effect.map(PickerMessage.Loaded),
        Effect.catch(error => Effect.succeed(PickerMessage.Failed({ message: describeError(error) }))),
      ),
    ),
  )

/** What the dialog says when no thread is listed. */
const emptyWords = (model: typeof PickerModel.Type, empty: string) => {
  if (model.error !== '') return model.error
  if (!model.loaded) return 'Reading threads…'
  return model.query.trim() === '' ? empty : 'No thread matches'
}

/** A project's last folder, the muted detail beside a thread's title (`''` when it has none). */
const projectTail = (project: string | null) => {
  if (project === null || project === '') return ''
  return (
    project
      .split('/')
      .filter(segment => segment !== '')
      .at(-1) ?? project
  )
}

const styles = {
  searchBox: css.class({ position: 'relative', flex: 'none', color: 'fg-subtle' }),
  searchIcon: css.class({ position: 'absolute', top: 0, bottom: 0, left: '10px', display: 'flex', alignItems: 'center', pointerEvents: 'none' }),
  search: css.class({
    boxSizing: 'border-box',
    width: '100%',
    height: 'control-md',
    paddingBlock: 0,
    paddingRight: 1.25,
    paddingLeft: 4,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg',
    color: 'fg',
    font: 'inherit',
    fontSize: 'md',
    appearance: 'none',
    outline: 'none',
    _focusVisible: { borderColor: 'focus' },
    phone: { height: 'tap', fontSize: 'lg' },
  }),
  list: css.class({ display: 'flex', flexDirection: 'column', gap: 'px', minHeight: 0, maxHeight: 'min(360px, 50dvh)', overflowY: 'auto' }),
  entry: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1.25,
    minHeight: 'control-md',
    paddingInline: 1.25,
    borderRadius: 'md',
    fontSize: 'sm',
    cursor: 'pointer',
    userSelect: 'none',
    outline: 'none',
    '&[data-highlighted]': { backgroundColor: 'bg-hover' },
    phone: { minHeight: 'tap' },
  }),
  label: css.class({ flex: 1, minWidth: 0 }),
  detail: css.class({ flex: 'none', maxWidth: '45%', color: 'fg-subtle', fontSize: 'xs' }),
  note: css.class({ margin: 0, color: 'fg-subtle', fontSize: 'sm' }),
}

const PickerDef = Html.component({ name: 'ThreadPicker', props: PickerProps, model: PickerModel, message: PickerMessage, events: ThreadPickerEvents })

export const ThreadPicker = PickerDef.make({
  init: $ => $.set({ loaded: $.props.from === undefined, threads: [...($.props.threads ?? [])], query: '', error: '' }),
  subscriptions: $ => ($.props.from === undefined ? [] : [Subscription.make('pickable-threads', [$.props.id, $.props.from] as const, watchThreads)]),
  update: {
    Loaded: ($, { threads }) => $.evolve({ threads: [...threads], loaded: true, error: '' }),
    Failed: ($, { message }) => $.evolve({ loaded: true, error: message }),
    Typed: ($, { value }) => $.evolve({ query: value }),
    Picked: ($, { value }) => $.emit(ThreadPickerEvents.Chosen({ threadId: value, title: $.model.threads.find(thread => thread.id === value)?.title ?? '' })),
    Cancelled: $ => $.emit(ThreadPickerEvents.Closed()),
  },
  view: (h, model) => {
    const others = model.threads.filter(thread => !h.props.without.includes(thread.id))
    const ranked = fuzzyRank(
      others,
      model.query,
      thread => thread.title,
      thread => thread.title,
    )
    const items = ranked.map(thread => ({ value: thread.id, label: thread.title }))
    const inputId = `thread-picker-${h.props.id}`
    return Combobox(h, {
      key: inputId,
      props: {
        open: true,
        inputValue: model.query,
        items,
        value: null,
        filter: 'none',
        inline: true,
        autoHighlight: true,
        id: inputId,
      },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => PickerMessage.Cancelled(),
        Picked: ({ value }) => {
          const picked = Array.isArray(value) ? value.at(-1) : value
          return typeof picked === 'string' ? PickerMessage.Picked({ value: picked }) : undefined
        },
        RequestedInputValue: ({ inputValue, reason }) => (reason === 'input-change' ? PickerMessage.Typed({ value: inputValue }) : undefined),
        Highlighted: () => undefined,
        Settled: () => undefined,
      },
      view: combobox =>
        h.div
          .class(dialogClasses.layer)
          .attr('data-part', 'thread-picker')
          .children(
            h.div.class(dialogClasses.backdrop).attr('aria-hidden', 'true').on('click', PickerMessage.Cancelled()),
            h.div
              .class(dialogClasses.sheet)
              .attr('role', 'dialog')
              .attr('aria-modal', 'true')
              .attr('aria-label', h.props.title)
              .on('keydown', ({ key }) => (key === 'Escape' ? PickerMessage.Cancelled() : undefined))
              .children(
                h.div
                  .class(dialogClasses.head)
                  .children(h.h2.class(dialogClasses.title).children(h.props.title), closeButton(h, { onPress: PickerMessage.Cancelled(), label: 'Close' })),
                h.props.note !== undefined && h.p.attr('data-thread-picker-note', '').class(styles.note).children(h.props.note),
                h.div
                  .class(styles.searchBox)
                  .children(
                    h.span.class(styles.searchIcon).children(h.span.class(iconMasks.search).attr('aria-hidden', 'true')),
                    combobox
                      .input(h.input)
                      .attr('id', inputId)
                      .attr('aria-label', 'Search threads')
                      .attr('placeholder', 'Search threads…')
                      .attr('autocomplete', 'off')
                      .attr('spellcheck', 'false')
                      .class(styles.search),
                  ),
                combobox.list(h.div.class(styles.list)).children(
                  ...ranked.map(thread => {
                    const detail = projectTail(thread.project)
                    return combobox
                      .item({ element: h.div, value: thread.id })
                      .class(styles.entry)
                      .attr('data-thread-option', thread.id)
                      .children(
                        h.span.class(classes(styles.label, truncate)).children(thread.title),
                        detail !== '' && h.span.class(classes(styles.detail, truncate)).children(detail),
                      )
                  }),
                ),
                ranked.length === 0 &&
                  h.p
                    .class(model.error === '' ? styles.note : inlineError)
                    .attr('role', model.error === '' ? undefined : 'alert')
                    .children(emptyWords(model, h.props.empty)),
              ),
          ),
    })
  },
})
