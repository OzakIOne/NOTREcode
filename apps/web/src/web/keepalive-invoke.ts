/**
 * One operation call that outlives the page: `POST /invoke/<id>` with `fetch`'s `keepalive`, for the last save a tab sends as
 * it goes (`pagehide`, `shell/unsent-layout.ts`), when the socket may close before its frame leaves. Only to the page's own
 * origin: a page connected through the relay never sends its credential anywhere else, and sends nothing this way.
 */
export class KeepaliveInvoke {
  static target: { readonly invoke: string; readonly token: string } | undefined = undefined

  /** The connection this page opened: the same origin as the page, or none. */
  static readonly configure = (options: { readonly url: string; readonly token: string }): void => {
    try {
      const page = globalThis.location
      KeepaliveInvoke.target = new URL(options.url).host === page.host ? { invoke: `${page.origin}/invoke/`, token: options.token } : undefined
    } catch {
      KeepaliveInvoke.target = undefined
    }
  }

  /** Sends and forgets: the page is going, so nothing waits on the answer (the next load reads what the server kept). */
  static readonly send = (call: { readonly operation: string; readonly body: string }): void => {
    const target = KeepaliveInvoke.target
    if (target === undefined) return
    try {
      fetch(`${target.invoke}${call.operation}`, {
        method: 'POST',
        keepalive: true,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${target.token}` },
        body: call.body,
      }).catch(() => undefined)
    } catch {
      // A body past the keepalive limit, or no fetch: the copy this tab kept is sent by the next load instead.
    }
  }
}
