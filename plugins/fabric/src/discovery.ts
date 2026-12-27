/** The address a `Link` header gives for `rel="fabric"`: `<…>; rel="fabric"`, among others. */
const fromHeader = (header: string): string | undefined => {
  for (const [, target, parameters = ''] of header.matchAll(/<([^>]*)>((?:\s*;\s*[\w*-]+(?:\s*=\s*(?:"[^"]*"|[^\s",;]+))?)*)/gu)) {
    const rel = /;\s*rel\s*=\s*(?:"([^"]*)"|([^\s",;]+))/iu.exec(parameters)
    if (relIsFabric(rel?.[1] ?? rel?.[2])) return target
  }
  return undefined
}

const relIsFabric = (rel: string | undefined) => rel?.toLowerCase().split(/\s+/u).includes('fabric') === true

const attribute = (tag: string, name: string) => {
  const found = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'iu').exec(tag)
  return (found?.[1] ?? found?.[2] ?? found?.[3])?.replaceAll('&amp;', '&')
}

/** Longer than any real `<link>`; a longer one is passed over. */
const maxTag = 8_192
const hidden = /<!--|<(script|style|template)\b|<link\b/giu

/**
 * The same from the page: `<link rel="fabric" href="…">`, outside comments and scripts. One pass that only moves forward:
 * the page is untrusted, and a pattern over the whole of it could be made to run for minutes.
 */
const fromPage = (html: string): string | undefined => {
  const lower = html.toLowerCase()
  hidden.lastIndex = 0
  for (let found = hidden.exec(lower); found !== null; found = hidden.exec(lower)) {
    const [opening, element] = found
    if (opening === '<link') {
      const end = html.indexOf('>', found.index)
      if (end === -1) return undefined
      const tag = html.slice(found.index, end + 1)
      if (tag.length <= maxTag && relIsFabric(attribute(tag, 'rel'))) return attribute(tag, 'href')
      hidden.lastIndex = end + 1
      continue
    }
    const close = lower.indexOf(element === undefined ? '-->' : `</${element}`, hidden.lastIndex)
    // What is never closed hides the rest of the page.
    if (close === -1) return undefined
    hidden.lastIndex = close + 1
  }
  return undefined
}

/** Where a page says its app's `/_fabric` is; the header first. */
export const fabricLink = (page: { readonly link: string | null; readonly html: string }): string | undefined =>
  (page.link === null ? undefined : fromHeader(page.link)) ?? fromPage(page.html)
