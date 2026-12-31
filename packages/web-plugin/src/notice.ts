import type { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { buttonClasses } from './button-classes.ts'
import { classes } from './design.ts'
import { HintActions } from './hint-actions.ts'
import { PanelParts } from './panel.ts'

const touchTarget = { minHeight: 'tap' } as const

const styles = {
  // No direction or padding here: two atomic classes setting one property resolve by stylesheet order, not class
  // order, so `stack` and `line` each set their own.
  base: css.class({ display: 'flex', gap: 1, margin: 0, paddingInline: 1.5, borderRadius: 'md', fontSize: 'sm', overflowWrap: 'anywhere' }),
  stack: css.class({ flexDirection: 'column', paddingBlock: 1.25 }),
  warning: css.class({ backgroundColor: 'warning-subtle', color: 'warning-ink' }),
  danger: css.class({ backgroundColor: 'danger-subtle', color: 'danger-ink' }),
  text: css.class({ margin: 0 }),
  // One row: the text takes what is left and the steps sit at its end, for a notice that should take as little height
  // as it can; the steps wrap below only when the text cannot fit beside them.
  line: css.class({ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 1.5, rowGap: 0.5, paddingBlock: 0.5 }),
  lineText: css.class({ flex: '1 1 12rem', minWidth: 0 }),
  lineActions: css.class({ flexWrap: 'nowrap', flexShrink: 0 }),
  actions: css.class({
    display: 'flex',
    flexWrap: 'wrap',
    gap: 1,
    alignItems: 'center',
    phone: { '& button': touchTarget },
    touch: { '& button': touchTarget },
  }),
}

interface NoticeAction<M> {
  readonly label: string
  readonly onPress: M
  /** The step that fixes it; at most one per notice. The rest are secondary. */
  readonly primary?: boolean
  /** Running: disabled, and the label says so (`Turning on…`). */
  readonly busyLabel?: string | undefined
}

interface NoticeOptions<M> {
  readonly tone: 'warning' | 'danger'
  /** What is wrong, one line; backticks are code. */
  readonly text: string
  /** The buttons that fix it. A notice whose text names a step and offers none breaks the owner's rule (`HintActions.of`). */
  readonly actions: ReadonlyArray<NoticeAction<M>>
  /** One of the actions is running: all are disabled. */
  readonly busy?: boolean
  /** The attribute tests and the shell find this notice by (`data-notice="insecure-origin"`). */
  readonly marker: string
  /** `line` puts the text and its steps on one short row (a notice over a canvas); `stack` (default) puts the steps below. */
  readonly layout?: 'stack' | 'line'
}

const view = <M>(h: Html.H<M>, options: NoticeOptions<M>) =>
  h.div
    .attr('role', options.tone === 'danger' ? 'alert' : 'status')
    .attr('data-notice', options.marker)
    .attr('data-notice-tone', options.tone)
    .attr('data-notice-layout', options.layout === 'line' ? 'line' : undefined)
    .class(classes(styles.base, styles[options.tone], options.layout === 'line' ? styles.line : styles.stack))
    .children(
      h.p.class(classes(styles.text, options.layout === 'line' && styles.lineText)).children(...PanelParts.inlineCode(h, options.text)),
      options.actions.length === 0
        ? []
        : h.div.class(classes(styles.actions, options.layout === 'line' && styles.lineActions)).children(
            ...options.actions.map(action =>
              Button(h, { props: { type: 'button', disabled: options.busy === true }, onPress: action.onPress })
                .attr('data-notice-action', action.label)
                .attr('aria-busy', options.busy === true && action.busyLabel !== undefined ? 'true' : undefined)
                .class(action.primary === true ? buttonClasses.primarySm : buttonClasses.secondarySm)
                .children(options.busy === true && action.busyLabel !== undefined ? action.busyLabel : action.label),
            ),
          ),
    )

/**
 * A hint drawn with the steps it names as buttons the page runs itself (`page.hint.run`): for a view whose fix is the
 * hint's own command, with no message of its own to send.
 */
const hint = <M>(h: Html.H<M>, options: Omit<NoticeOptions<M>, 'actions' | 'busy'>) =>
  h.div
    .attr('role', options.tone === 'danger' ? 'alert' : 'status')
    .attr('data-notice', options.marker)
    .attr('data-notice-tone', options.tone)
    .class(styles.base, styles.stack, styles[options.tone])
    .children(h.p.class(styles.text).children(...PanelParts.inlineCode(h, options.text)), HintActions.buttons(h, options.text))

/** A warning or error with the one-click steps that fix it (ui-kit `notice`): its own buttons, or the steps its hint names. */
export const Notice = { view, hint } as const
