import { Option, Schema } from 'effect'
import { type DefaultTreeAdapterTypes, defaultTreeAdapter as tree, parse } from 'parse5'

/**
 * The video addresses a public page names in its own HTML, so a caller can download the file behind one of them
 * (`animations.save` in the tweet-context plugin does). No script runs, nothing is fetched: this reads the bytes the
 * server sent. parse5 (MIT, the WHATWG algorithm browsers use) repairs malformed markup the way a browser would, so a
 * tag a site forgot to close does not hide the video after it.
 *
 * Four places are read, in this order: a `<video src>`, a `<source src>` inside a `<video>`, an `og:video` meta tag, and
 * the `contentUrl` of a JSON-LD `VideoObject`. The same address named twice is answered once, at the first place it
 * appeared; the answer keeps page order otherwise.
 */

/** Where a page named a video: the address handed in was the file itself (`file`), or the element that named one. */
export const videoPlaces = ['file', '<video src>', '<source src>', 'og:video', 'VideoObject.contentUrl'] as const

/** What a page names: the address resolved against the page, and the place it came from. */
export interface PageVideo {
  readonly url: string
  readonly foundIn: (typeof videoPlaces)[number]
}

type Element = DefaultTreeAdapterTypes.Element
type Node = DefaultTreeAdapterTypes.Node

/** Deeper nesting than this is dropped: a hostile page cannot overflow the stack. */
const maxDepth = 200

const childrenOf = (node: Node): ReadonlyArray<Node> => ('childNodes' in node ? tree.getChildNodes(node) : [])

const attribute = (element: Element, name: string) => tree.getAttrList(element).find(attr => attr.name === name)?.value

const metaContent = (element: Element) => attribute(element, 'property') ?? attribute(element, 'name')

/** Every element of one name, in document order. `script` is read for JSON-LD, so it is not dropped here. */
const findAll = (node: Node, names: ReadonlySet<string>, depth = 0, found: Array<Element> = []): ReadonlyArray<Element> => {
  if (depth > maxDepth) return found
  for (const child of childrenOf(node)) {
    if (!tree.isElementNode(child)) continue
    if (names.has(tree.getTagName(child))) found.push(child)
    findAll(child, names, depth + 1, found)
  }

  return found
}

const textOf = (node: Node, depth = 0): string =>
  depth > maxDepth
    ? ''
    : childrenOf(node)
        .map(child => (tree.isTextNode(child) ? tree.getTextNodeContent(child) : textOf(child, depth + 1)))
        .join('')

const resolved = (raw: string | undefined, base: URL): string | undefined => {
  const value = raw?.trim()
  if (value === undefined || value === '') return undefined
  if (!URL.canParse(value, base)) return undefined
  const url = new URL(value, base)
  return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : undefined
}

/** A page's JSON-LD is untrusted text: it is decoded at this boundary, so nothing below branches on a raw value. */
const JsonLdDocument = Schema.fromJsonString(Schema.Json)
const decodeJsonLd = Schema.decodeUnknownOption(JsonLdDocument)
const isText = Schema.is(Schema.String)
const isTexts = Schema.is(Schema.Array(Schema.String))
const isJsonObject = Schema.is(Schema.JsonObject)
const isJsonArray = Schema.is(Schema.Array(Schema.Json))
/** Deeper nesting than this is dropped: a hostile document cannot overflow the stack. */
const jsonldDepth = 8

/**
 * The `contentUrl` values a decoded JSON-LD document names on its `VideoObject` nodes, through arrays and `@graph`. A
 * block that does not parse names none, and a `contentUrl` given as an object (a rare shape) is not read.
 */
const jsonldVideos = (scripts: ReadonlyArray<Element>): ReadonlyArray<string> => {
  const urls: Array<string> = []
  const walk = (value: typeof Schema.Json.Type, depth: number): void => {
    if (depth > jsonldDepth) return
    if (isJsonArray(value)) {
      for (const item of value) walk(item, depth + 1)
      return
    }
    if (!isJsonObject(value)) return
    const declared = value['@type']
    const types = isText(declared) ? [declared] : isTexts(declared) ? declared : []
    const address = value['contentUrl']
    if (types.includes('VideoObject') && isText(address)) urls.push(address)
    for (const nested of Object.values(value)) walk(nested, depth + 1)
  }
  for (const script of scripts) {
    if (attribute(script, 'type') !== 'application/ld+json') continue
    const decoded = decodeJsonLd(textOf(script))
    if (Option.isSome(decoded)) walk(decoded.value, 0)
  }

  return urls
}

/** Every video a page's own HTML names, page order kept, the same address answered once. */
export const pageVideos = (input: { readonly html: string; readonly base: string }): ReadonlyArray<PageVideo> => {
  const base = URL.canParse(input.base) ? new URL(input.base) : undefined
  if (base === undefined) return []
  const document = parse(input.html)
  const answers: Array<PageVideo> = []
  const seen = new Set<string>()
  const add = (raw: string | undefined, foundIn: PageVideo['foundIn']) => {
    const url = resolved(raw, base)
    if (url === undefined || seen.has(url)) return
    seen.add(url)
    answers.push({ url, foundIn })
  }

  for (const video of findAll(document, new Set(['video']))) {
    add(attribute(video, 'src'), '<video src>')
    for (const source of findAll(video, new Set(['source']))) add(attribute(source, 'src'), '<source src>')
  }
  for (const meta of findAll(document, new Set(['meta']))) {
    const property = metaContent(meta)
    if (property === 'og:video' || property === 'og:video:url' || property === 'og:video:secure_url') add(attribute(meta, 'content'), 'og:video')
  }
  for (const value of jsonldVideos(findAll(document, new Set(['script'])))) add(value, 'VideoObject.contentUrl')

  return answers
}

/** True when an address is a stream delivered in pieces, which is not one file: HLS and DASH playlists and segments. */
export const isStreamAddress = (url: string): boolean => {
  const path = URL.canParse(url) ? new URL(url).pathname.toLowerCase() : (url.toLowerCase().split('?')[0] ?? '')
  return ['.m3u8', '.m3u', '.mpd', '.ism', '.f4m'].some(extension => path.endsWith(extension))
}
