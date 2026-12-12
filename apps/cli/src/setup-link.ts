/**
 * The web UI's setup page as a link: `<server>/?setup`, the full-page first run the served app draws (`apps/web`,
 * `setup-page.ts`). A login link's fragment stays where it is, after the query, so the one-use code never reaches a
 * server log or a `Referer`; any other query the link had is replaced.
 */
const url = (link: string): string => {
  const parsed = new URL(link)
  parsed.search = '?setup'
  return parsed.href
}

/**
 * What the terminal reads: the link (rooted and pasteable) on stdout, then the one action left as a diagnostic. `serving`
 * is the `mao serve` this command started, which stays up until Ctrl+C.
 */
const lines = (options: { readonly url: string; readonly opened: boolean; readonly serving: boolean }): ReadonlyArray<string> => [
  `setup: ${options.url}`,
  `${options.opened ? 'next: finish setup in the browser tab that opened (NOTRECODE_OPEN=0 skips opening it)' : 'next: open that link in a browser to finish setup'}${options.serving ? '; Ctrl+C stops the server' : ''}`,
]

export const setupLink = { url, lines }
