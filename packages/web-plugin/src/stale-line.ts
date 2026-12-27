import type { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { buttonClasses } from './button-classes.ts'
import type { TroubleState } from './live-trouble.ts'

const styles = {
  line: css.class({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: 2,
    margin: 0,
    minWidth: 0,
    color: 'fg-muted',
    fontSize: 'sm',
    // The button's padding and border hang out, so on a phone its word stands under the sentence, not beside it.
    '& > button': { marginInlineStart: '-11px' },
  }),
}

/**
 * The one quiet line of a list whose reads have failed for a while (`live-trouble.ts`): the rows above it stay, the page
 * keeps asking by itself, and the line goes when an answer comes. Its Retry asks now. Never an error's colour or its
 * words: nothing the person did failed. Gmail's "Trying to connect… Try now" and Slack's one connection line do the same.
 */
export const staleLine = <M>(
  h: Html.H<M>,
  options: {
    /** What the list shows, as its sentence starts: `Subagents`. */
    readonly what: string
    readonly state: TroubleState
    readonly onRetry: M
  },
) =>
  options.state !== 'none' &&
  h.p
    .key('stale-line')
    .class(styles.line)
    .attr('role', 'status')
    .attr('data-stale-line', options.state)
    .children(
      h.span.children(`${options.what} may be out of date. Trying again.`),
      h.button
        .attr('type', 'button')
        .class(buttonClasses.ghostSm)
        .attr('aria-label', `Retry: ${options.what}`)
        // Not `disabled`: a try that starts under the person's finger must not drop the keyboard's place.
        .attr('aria-disabled', options.state === 'reads' ? 'true' : undefined)
        .on('click', options.onRetry)
        .children('Retry'),
    )
