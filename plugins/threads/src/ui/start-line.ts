import { UiSchema, type View } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Schema } from 'effect'
import { css } from '@notrecode/design/css'
import { classes } from '@notrecode/web-plugin/design'
import { textShimmer } from '@notrecode/web-plugin/text-shimmer'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { ThreadViewModel } from './thread-view-part.ts'

const styles = {
  startWords: css.class({ minWidth: 0, overflowWrap: 'anywhere' }),
  startRetry: css.class({ phoneLayout: { width: '100%' } }),
  startWaiting: css.class({ fontSize: 'xs', color: 'fg-muted' }),
  /** The step itself, pressed to read more: words with a chevron, not a second button beside them. */
  startToggle: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.75,
    minHeight: '28px',
    maxWidth: '100%',
    padding: 0,
    border: 0,
    backgroundColor: 'transparent',
    color: 'fg-muted',
    fontFamily: 'sans',
    fontSize: 'sm',
    textAlign: 'start',
    cursor: 'pointer',
    _hover: { color: 'fg' },
    phoneLayout: { minHeight: '44px' },
    touch: { minHeight: '44px' },
  }),
  startStrong: css.class({ color: 'fg', fontWeight: 'medium' }),
  startStep: css.class({ fontWeight: 'medium' }),
  startDetail: css.class({ margin: 0, textWrap: 'pretty' }),
  startDetails: css.class({
    flexBasis: '100%',
    maxWidth: '65ch',
    color: 'fg-muted',
    fontSize: 'xs',
    overflowWrap: 'anywhere',
    phoneLayout: { maxWidth: 'none' },
  }),
}

const Action = UiSchema.TaggedEnum({
  PressedChooseFolder: {},
  ToggledStartDetails: {},
  StartedHost: { host: Schema.String, name: Schema.String },
  CancelledStart: {},
})

export const StartLine = Html.component({
  name: 'StartLine',
  props: Schema.Struct({
    starting: ThreadViewModel.fields.starting,
    folderMissing: Schema.String,
    host: Schema.String,
    held: Schema.Boolean,
    detailsId: Schema.String,
    lineClass: Schema.String,
  }),
  model: Schema.Null,
  message: Action,
  events: Action,
}).make({
  init: () => null,
  update: {
    PressedChooseFolder: $ => $.emit(Action.PressedChooseFolder()),
    ToggledStartDetails: $ => $.emit(Action.ToggledStartDetails()),
    StartedHost: ($, { host, name }) => $.emit(Action.StartedHost({ host, name })),
    CancelledStart: $ => $.emit(Action.CancelledStart()),
  },
  view: h => {
    const { starting, folderMissing, host, held, detailsId, lineClass } = h.props
    const line = (state: string, ...children: ReadonlyArray<View.Content<typeof Action.Type> | null>) =>
      h.div
        .class(lineClass)
        .attr('data-part', 'start-line')
        .attr('data-start-line', state)
        .children(...children)
    if (starting === null) {
      return line(
        'folder',
        h.span
          .class(styles.startWords)
          .attr('role', 'status')
          .children(
            h.strong
              .class(styles.startStrong)
              .attr('data-tip', folderMissing)
              .children(folderMissing.split('/').findLast(part => part !== '') ?? folderMissing),
            ` is not on ${host === '' ? 'this machine' : host}. Choose a folder there, or send without one.`,
          ),
        h.button
          .attr('type', 'button')
          .attr('data-start-action', 'choose-folder')
          .class(buttonClasses.secondarySm)
          .on('click', Action.PressedChooseFolder())
          .children('Choose folder'),
      )
    }
    const failed = starting.error !== ''
    const state = failed ? 'failed' : !held ? 'starting' : 'held'
    // `<machine>: <why> — <what to do>` (`describeError`): the machine is on the chip above, and a short why is said at once.
    const [why = '', ...advice] = starting.error.split(' — ')
    const named = [starting.name, starting.host].find(name => why.startsWith(`${name}: `))
    const reason = named === undefined ? why : why.slice(named.length + 2)
    const short = reason.length <= 80
    const step = failed ? 'Did not start' : starting.progress || (starting.slow ? 'Still getting ready…' : 'Getting ready…')
    const about = failed
      ? short
        ? advice
        : [reason, ...advice]
      : [!held ? 'Your message stays here if you cancel or leave.' : 'If you cancel or leave, your message is not sent. It stays here as a draft.']
    const words = h.span.children(
      h.strong.class(failed ? styles.startStrong : classes(styles.startStep, textShimmer)).children(step),
      failed && short && `: ${reason}`,
      state === 'held' && h.span.class(styles.startWaiting).children(' · Sends when ready'),
    )
    return line(
      state,
      h.span
        .class(styles.startWords)
        .attr('role', 'status')
        .children(
          about.length === 0
            ? words
            : h.button
                .attr('type', 'button')
                .attr('data-start-action', 'details')
                .attr('aria-expanded', starting.details ? 'true' : 'false')
                .attr('aria-controls', starting.details ? detailsId : undefined)
                .class(styles.startToggle)
                .on('click', Action.ToggledStartDetails())
                .children(words, h.span.class(starting.details ? iconMasks.chevronDown : iconMasks.chevron).attr('aria-hidden', 'true')),
        ),
      failed
        ? h.button
            .attr('type', 'button')
            .attr('data-start-action', 'again')
            .class(classes(buttonClasses.primarySm, styles.startRetry))
            .on('click', Action.StartedHost({ host: starting.host, name: starting.name }))
            .children(h.span.class(iconMasks.refresh).attr('aria-hidden', 'true'), 'Start again')
        : h.button
            .attr('type', 'button')
            .attr('data-start-action', 'cancel')
            .attr('aria-label', 'Cancel start')
            .attr('data-tip', 'Cancel start')
            .class(buttonClasses.iconSm)
            .on('click', Action.CancelledStart())
            .children(h.span.class(iconMasks.close).attr('aria-hidden', 'true')),
      starting.details && about.length > 0
        ? h.div
            .class(styles.startDetails)
            .attr('id', detailsId)
            .children(
              // A line each; a hint names its command between backticks.
              ...about.map(sentence =>
                h.p.class(styles.startDetail).children(...sentence.split('`').map((part, index) => (index % 2 === 0 ? part : h.code.children(part)))),
              ),
            )
        : null,
    )
  },
})
