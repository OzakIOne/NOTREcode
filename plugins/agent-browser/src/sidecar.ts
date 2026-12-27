/* oxlint-disable notrecode/no-module-state -- the Playwright sidecar runs in its own child process, never in a reloaded server */
/**
 * The Playwright sidecar: one OS process owning one isolated Chromium profile and one page, driven by JSON lines on
 * stdin and answered on stdout. The supervisor (src/supervisor.ts) spawns it with the profile directory it made, and it
 * dies with the session's scope.
 *
 *   node --no-warnings sidecar.ts <profile directory>
 *   notre __browser-sidecar <profile directory>      (a shipped bundle, re-entering itself)
 *
 * Plain Node and Playwright on purpose — this file runs in a child, before any Effect runtime or kernel exists, which is
 * why it reads `process` directly. It never opens the user's browser profile: the directory is the one it is given.
 */
import { Schema } from 'effect'
import type { BrowserContext, Page } from 'playwright-core'
import { webHostOf } from './address.ts'
import { type SidecarReply, SidecarRequest } from './protocol.ts'

/** A chatty page cannot grow a snapshot's console or network buffer past this. */
const BUFFER_CAP = 100
/** Longest text kept for one console line or accessible name. */
const TEXT_CAP = 160

/** The last argument in both forms above: a bundle's command line has the hidden command before it. */
const profileDir = process.argv.slice(2).at(-1)
const consoleEntries: Array<{ kind: string; text: string }> = []
const networkEntries: Array<{ url: string; method: string; status: number }> = []

/** What one request can answer: the values the supervisor decodes again, never a payload of its own choice. */
type SnapshotNode = { readonly ref: string; readonly role: string; readonly name: string }
type SnapshotValue = { readonly generation: number; readonly url: string; readonly title: string; readonly nodes: ReadonlyArray<SnapshotNode> }
type SidecarValue =
  | null
  | SnapshotValue
  | { readonly base64: string }
  | ReadonlyArray<{ readonly kind: string; readonly text: string }>
  | ReadonlyArray<{ readonly url: string; readonly method: string; readonly status: number }>

let context: BrowserContext | undefined
let page: Page | undefined
let generation = 0
/** Hosts a `navigate` named: the guard asked a person about each one off this machine before the request came here. */
const named = new Set<string>()

const say = (frame: SidecarReply) => {
  process.stdout.write(`${JSON.stringify(frame)}\n`)
}

const clip = (text: string) => text.replaceAll(/\s+/gu, ' ').trim().slice(0, TEXT_CAP)

/** A failure no new snapshot helps with: it carries the step that does. */
class Refusal extends Error {
  readonly hint: string
  constructor(message: string, hint: string) {
    super(message)
    this.hint = hint
  }
}

/** Loaded when a browser opens: a build leaves the package outside itself, and a missing one is an answer, not a dead child. */
const loadPlaywright = () =>
  import('playwright-core').catch(() => {
    throw new Refusal(
      'this installation has no playwright-core package beside it, so it cannot open a browser',
      'Run `notre upgrade`, then restart the server.',
    )
  })

/**
 * Playwright's own answer names `npx playwright install`: another version than this one outside a checkout, and it removes
 * the browsers other projects use. This step installs exactly the version loaded here and keeps the others.
 */
const missingProgram = async (cause: unknown) => {
  const path = cause instanceof Error ? /Executable doesn't exist at ([^\r\n]+)/u.exec(cause.message)?.[1] : undefined
  if (path === undefined) return cause
  const { default: playwright } = await import('playwright-core/package.json', { with: { type: 'json' } })
  return new Refusal(
    `the browser program of this thread's browser is not installed: ${path.trim()}`,
    `With the person's yes, run \`npx --yes playwright-core@${playwright.version} install --no-remove chromium\` on the machine NOTREcode runs on, then navigate again.`,
  )
}

const openContext = async () => {
  if (profileDir === undefined) throw new Error('the sidecar needs the profile directory as its last argument')
  const { chromium } = await loadPlaywright()
  return chromium
    .launchPersistentContext(profileDir, {
      headless: true,
      viewport: { width: 1280, height: 800 },
      acceptDownloads: false,
      serviceWorkers: 'block',
    })
    .catch(async error => {
      throw await missingProgram(error)
    })
}

const currentPage = async () => {
  if (page !== undefined) return page
  context ??= await openContext()
  const opened = context.pages()[0] ?? (await context.newPage())
  page = opened
  opened.on('console', message => {
    consoleEntries.push({ kind: message.type(), text: clip(message.text()) })
    if (consoleEntries.length > BUFFER_CAP) consoleEntries.shift()
  })
  opened.on('pageerror', error => {
    consoleEntries.push({ kind: 'pageerror', text: clip(String(error)) })
    if (consoleEntries.length > BUFFER_CAP) consoleEntries.shift()
  })
  opened.on('response', response => {
    networkEntries.push({ url: response.url().slice(0, 2048), method: response.request().method(), status: response.status() })
    if (networkEntries.length > BUFFER_CAP) networkEntries.shift()
  })
  opened.on('requestfailed', request => {
    networkEntries.push({ url: request.url().slice(0, 2048), method: request.method(), status: 0 })
    if (networkEntries.length > BUFFER_CAP) networkEntries.shift()
  })
  return opened
}

/** Refs are minted per snapshot (`g<generation>e<n>`), so a ref from an older snapshot matches no element: it is stale. */
const readSnapshot = async () => {
  const open = await currentPage()
  generation += 1
  const nodes = await open.evaluate((current: number) => {
    const implicit = (tagName: string, type: string | null) => {
      if (tagName === 'input') return type === 'checkbox' ? 'checkbox' : 'textbox'
      if (tagName === 'a') return 'link'
      if (tagName === 'button') return 'button'
      if (tagName === 'select') return 'combobox'
      if (tagName === 'textarea') return 'textbox'
      return 'generic'
    }
    const selector = 'a[href], button, input, select, textarea, [role]'
    return Array.from(document.querySelectorAll(selector))
      .slice(0, 200)
      .map((element, index) => {
        const ref = `g${current}e${index + 1}`
        element.setAttribute('data-notrecode-ref', ref)
        const tag = element.tagName.toLowerCase()
        const role = element.getAttribute('role') ?? implicit(tag, element.getAttribute('type'))
        const labelled = element.getAttribute('aria-label')
        const text = element instanceof HTMLElement ? element.innerText : element.textContent
        const name = (labelled ?? text ?? element.getAttribute('placeholder') ?? '').replaceAll(/\s+/gu, ' ').trim().slice(0, 160)
        return { ref, role, name }
      })
  }, generation)
  return { generation, url: open.url(), title: await open.title(), nodes }
}

const targetOf = async (ref: string) => {
  if (!/^g\d+e\d+$/u.test(ref)) throw new Error(`ref ${ref} is not a ref a snapshot minted; take a new snapshot`)
  const open = await currentPage()
  const locator = open.locator(`[data-notrecode-ref="${ref}"]`).first()
  if ((await locator.count()) === 0) throw new Error(`ref ${ref} is stale or unknown: the page changed, take a new snapshot`)
  return locator
}

/** A redirect, a link or a script can take the page to another host: one that nobody approved is left again, and not shown. */
const checkPlace = async () => {
  const address = page?.url() ?? ''
  if (page === undefined || address === '' || /^(?:about|chrome-error):/u.test(address)) return
  const host = webHostOf(address)
  if (host !== undefined && (host.local || named.has(host.name))) return
  await page.goto('about:blank').catch(() => undefined)
  consoleEntries.length = 0
  throw new Refusal(
    `the page went to ${address.slice(0, 2048)}, which nobody approved, so the browser left it for an empty page`,
    'Open that address with `browser.navigate`: it asks a person first. Or navigate back to your own page.',
  )
}

const dispatch = async (request: SidecarRequest): Promise<SidecarValue> => {
  switch (request.method) {
    case 'navigate': {
      const host = webHostOf(request.url)
      if (host === undefined) throw new Refusal(`this browser does not open ${request.url}`, 'Give an address that starts with http:// or https://.')
      const open = await currentPage()
      named.add(host.name)
      // The page's own load event, never a timer: a caller whose navigate returned has a page it can snapshot.
      await open.goto(request.url, { waitUntil: 'load', timeout: 20_000 })
      return null
    }
    case 'snapshot':
      return readSnapshot()
    case 'click': {
      const target = await targetOf(request.ref)
      await target.click({ timeout: 10_000 })
      return null
    }
    case 'fill': {
      const target = await targetOf(request.ref)
      await target.fill(request.value, { timeout: 10_000 })
      return null
    }
    case 'screenshot': {
      const open = await currentPage()
      return { base64: (await open.screenshot({ type: 'png' })).toString('base64') }
    }
    case 'console':
      return [...consoleEntries]
    case 'network':
      return [...networkEntries]
    case 'close':
      return null
    default:
      throw new Error('unknown sidecar method')
  }
}

const close = async () => {
  const closing = context?.close()
  context = undefined
  page = undefined
  await closing
}

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(SidecarRequest))

let queue: Promise<void> = Promise.resolve()
let buffer = ''

const accept = (line: string) => {
  queue = queue.then(async () => {
    const decoded = decode(line)
    if (decoded._tag === 'None') {
      say({ id: 0, ok: false, error: 'the sidecar reads one JSON request per line; this line is not one' })
      return
    }
    const request = decoded.value
    try {
      const checked = request.method !== 'close'
      if (checked && request.method !== 'navigate') await checkPlace()
      const value = await dispatch(request)
      // Again after it: what was read from a page that has moved on since is not answered.
      if (checked) await checkPlace()
      if (request.method === 'close') {
        await close()
        say({ id: request.id, ok: true, value: null })
        process.exit(0)
      }
      say({ id: request.id, ok: true, value })
    } catch (error) {
      say({
        id: request.id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        ...(error instanceof Refusal ? { hint: error.hint } : {}),
      })
    }
  })
}

/** Serves the requests on stdin until they end. Exported, so a bundle re-enters it as `notre __browser-sidecar`. */
export const runSidecar = () => {
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', chunk => {
    buffer += chunk
    let at = buffer.indexOf('\n')
    while (at >= 0) {
      const line = buffer.slice(0, at).trim()
      buffer = buffer.slice(at + 1)
      if (line.length > 0) accept(line)
      at = buffer.indexOf('\n')
    }
  })

  // The parent is gone (a closed scope, a crash): take the browser down with it instead of orphaning Chromium.
  process.stdin.on('end', () => {
    void close().finally(() => process.exit(0))
  })
}

// A source checkout runs this file; a bundle loads it as an entry and calls `runSidecar` itself.
if (process.argv[1]?.endsWith('sidecar.ts') === true) runSidecar()
