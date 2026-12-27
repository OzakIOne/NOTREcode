import type { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { CommandLines } from './command-line.ts'
import { classes } from './design.ts'
import { PanelParts } from './panel.ts'

/**
 * A read that refused or failed, in the operation's own words: what happened, the next step with any backticked command
 * drawn as code, and a copy button for the exact command the hint names. Code wraps instead of clipping at a phone's
 * width, and a hint that names no shell command gets no copy button.
 */

const styles = {
  refusal: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.75,
    paddingBlock: 1,
    paddingInline: 1.25,
    borderRadius: 'md',
    backgroundColor: 'danger-subtle',
    minWidth: 0,
  }),
  quiet: css.class({ backgroundColor: 'transparent', paddingBlock: 0.75, paddingInline: 2 }),
  message: css.class({ margin: 0, color: 'fg', fontSize: 'sm', overflowWrap: 'anywhere' }),
  row: css.class({ display: 'flex', alignItems: 'flex-start', gap: 1, minWidth: 0 }),
  hint: css.class({
    margin: 0,
    flex: '1 1 0',
    minWidth: 0,
    fontFamily: 'mono',
    fontSize: 'xs',
    lineHeight: 'code',
    color: 'fg-muted',
    overflowWrap: 'anywhere',
  }),
  code: css.class({
    fontFamily: 'mono',
    fontSize: 'xs',
    paddingInline: 0.5,
    borderRadius: 'xs',
    backgroundColor: 'bg-muted',
    whiteSpace: 'normal',
    overflowWrap: 'anywhere',
  }),
  copy: css.class({
    display: 'inline-flex',
    flex: 'none',
    phone: { '& button': { minWidth: '44px', minHeight: '44px' } },
    touch: { '& button': { minWidth: '44px', minHeight: '44px' } },
  }),
}

/** The first backticked span that reads as a shell command (it carries an argument), or null when the hint names none. */
const commandOf = (text: string): string | null => {
  const spans = [...text.matchAll(/`([^`\n]+)`/gu)].map(match => (match[1] ?? '').trim()).filter(span => span !== '')
  return spans.find(span => /\s/u.test(span)) ?? null
}

/**
 * One refusal block: the message, the hint's command as wrapping code, and Copy for that exact command. `quiet` is for a
 * state that is no fault (a repository without a remote): the same words, without the danger tint or the alert.
 */
const view = <M>(h: Html.H<M>, refusal: { readonly message: string; readonly hint: string; readonly quiet?: boolean }) => {
  const quiet = refusal.quiet === true
  const hint = refusal.hint.trim()
  const command = hint === '' ? null : commandOf(hint)
  return h.div
    .attr('data-refusal', '')
    .attr('role', quiet ? 'note' : 'alert')
    .class(classes(styles.refusal, quiet ? styles.quiet : false))
    .children(
      h.p
        .attr('data-refusal-message', '')
        .class(styles.message)
        .children(...PanelParts.inlineCode(h, refusal.message, styles.code)),
      hint === ''
        ? []
        : h.div.class(styles.row).children(
            h.p
              .attr('data-refusal-hint', '')
              .class(styles.hint)
              .children(...PanelParts.inlineCode(h, hint, styles.code)),
            command === null ? [] : h.span.attr('data-refusal-copy', '').class(styles.copy).children(CommandLines.copyButton(h, command)),
          ),
    )
}

export const Refusal = { view } as const
