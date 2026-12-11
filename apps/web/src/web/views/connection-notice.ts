import type { Html } from '@effect/ui/html'
import { css } from '../design/css.ts'
import { iconMasks } from '@maocode/web-plugin/icons'
import { buttonClasses } from '../ui/button-classes.ts'

/**
 * One calm bar above the layout while the page is not connected (owner round 12, item 7: the old two-sentence amber
 * strip read like an error page). Slack's and Linear's offline bars, adopted: a glyph, one word for the state, the
 * countdown to the next attempt and one action, on the sidebar's quiet tone; it sits in the page's flow, so it pushes
 * the layout down instead of covering it. Back online, it says so once and fades.
 *
 * It draws from the shell's Model only and lives in the entry chunk: a bar fetched lazily could not load while the
 * server that serves the chunk is down.
 */

const noticeStyles = {
  bar: css.class({
    boxSizing: 'border-box',
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    minHeight: '36px',
    paddingInline: 1.5,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    backgroundColor: 'bg-sidebar',
    color: 'fg',
    fontSize: 'sm',
    animation: 'fade 160ms ease-out',
    '&[data-status="connected"]': { color: 'fg-muted', animation: 'fade 600ms ease-out 1.6s reverse forwards' },
    phone: { minHeight: '44px', paddingInline: 1 },
  }),
  spinner: css.class({
    flex: 'none',
    boxSizing: 'border-box',
    width: '12px',
    height: '12px',
    borderWidth: '1.5px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderTopColor: 'fg-muted',
    borderRadius: 'full',
    animation: 'spin 0.9s linear infinite',
  }),
  glyph: css.class({ display: 'inline-flex', flex: 'none' }),
  closedGlyph: css.class({ display: 'inline-flex', flex: 'none', color: 'danger-ink' }),
  connectedGlyph: css.class({ display: 'inline-flex', flex: 'none', color: 'success-ink' }),
  word: css.class({ flex: 'none', fontWeight: 'medium' }),
  detail: css.class({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'fg-muted', fontVariantNumeric: 'tabular-nums' }),
  spacer: css.class({ flex: '1 1 auto' }),
}

/** What the bar draws from: the shell's connection state and the clock its countdown reads. */
export interface ConnectionState {
  readonly status: string
  readonly nextAttempt: { readonly attempt: number; readonly at: number } | null
  readonly now: number
  readonly reconnected: boolean
  /** The connection dropped and came back since the page booted: a build it then cannot swap in place came from a restarted server. */
  readonly restarted: boolean
}

/** "retrying in 4s", or "retrying…" while the attempt dials or before the clock ticked. */
const retryWords = (state: ConnectionState) => {
  if (state.nextAttempt === null || state.now === 0) return 'Retrying…'
  const seconds = Math.max(0, Math.ceil((state.nextAttempt.at - state.now) / 1000))
  return seconds === 0 ? 'Retrying…' : `Retrying in ${seconds}s`
}

/** The bar for the connection's state, or nothing while it is up and settled. */
export const connectionNotice = <M>(h: Html.H<M>, state: ConnectionState, retry: M) => {
  const bar = (status: string) => h.div.attr('id', 'connection-notice').attr('data-status', status).attr('role', 'status').class(noticeStyles.bar)
  if (state.status === 'connected')
    return state.reconnected
      ? bar('connected').children(
          h.span.class(noticeStyles.connectedGlyph).attr('aria-hidden', 'true').children(h.span.class(iconMasks.check)),
          h.span.class(noticeStyles.word).children('Connected'),
        )
      : null
  // A newer build whose shell this page cannot swap in place (`build-skew.ts`): one word and the reload, the way Linear
  // and Slack offer their update. After a reconnect the page knows the process behind the socket changed, so the bar says
  // a new server took over with a build this page cannot run on, and its watches wait for the reload (`kernel-client.ts`).
  if (state.status === 'update')
    return bar('update').children(
      h.span.class(noticeStyles.glyph).attr('aria-hidden', 'true').children(h.span.class(iconMasks.refresh)),
      h.span.class(noticeStyles.word).children(state.restarted ? 'Server updated' : 'Update ready'),
      h.span.class(noticeStyles.spacer),
      h.button
        .attr('type', 'button')
        .attr('data-connection-retry', '')
        .class(buttonClasses.secondarySm)
        .on('click', retry)
        .children(state.restarted ? 'Reload to continue' : 'Reload to update'),
    )
  if (state.status === 'closed')
    return bar('closed').children(
      h.span.class(noticeStyles.closedGlyph).attr('aria-hidden', 'true').children(h.span.class(iconMasks.close)),
      h.span.class(noticeStyles.word).children('Disconnected'),
      h.span.class(noticeStyles.detail).children('Your draft stays on this page'),
      h.span.class(noticeStyles.spacer),
      h.button.attr('type', 'button').attr('data-connection-retry', '').class(buttonClasses.secondarySm).on('click', retry).children('Reload'),
    )
  return bar(state.status).children(
    h.span.class(noticeStyles.spinner).attr('aria-hidden', 'true'),
    h.span.class(noticeStyles.word).children(state.status === 'connecting' ? 'Connecting…' : 'Reconnecting…'),
    h.span.class(noticeStyles.detail).attr('data-connection-countdown', '').children(retryWords(state)),
    h.span.class(noticeStyles.spacer),
    h.button.attr('type', 'button').attr('data-connection-retry', '').class(buttonClasses.ghostSm).on('click', retry).children('Retry now'),
  )
}
