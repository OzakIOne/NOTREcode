import { invoke } from '@notrecode/kernel/kernel-service'
import { webRequest } from '@notrecode/web-tools/contracts'
import { Effect, Option, Schema } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { type FabricApp, FabricFailed, type FabricFile, type FabricProblem, type Licence, Version } from './contracts.ts'
import { fabricLink } from './discovery.ts'
import { firstClash, safeName } from './safe-names.ts'

const megabyte = 1024 * 1024
/** The page a person pastes, the description and the list of files: text an app writes, never large. */
const maxTextBytes = 5 * megabyte

const problem = (reason: FabricProblem, message: string, hint: string) => new FabricFailed({ reason, message, hint })

const PathOnSite = Schema.String.check(Schema.isPattern(/^\/(?!\/)[^\\\s]*$/u))
const offered = Schema.optionalKey(Schema.NullOr(PathOnSite))

/** `GET /_fabric` as JSON. A name is missing or null when the app does not have it; a name we do not know is left alone. */
const Description = Schema.Struct({
  app: Schema.optionalKey(Schema.NullOr(Schema.String)),
  version: Schema.optionalKey(Schema.NullOr(Version)),
  source: offered,
  data: offered,
  pullRequests: offered,
  inbox: offered,
  fork: offered,
})

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)))
const decodeDescription = Schema.decodeUnknownOption(Description)
const names = Object.entries(Description.fields).map(([name, field]) => ({ name, fits: Schema.is(field) }))
const decodeFiles = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Record(Schema.String, Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/iu)))))
const decodePackage = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ license: Schema.String })))

const text = (body: Uint8Array) => new TextDecoder().decode(body)

/** An app found from one of its pages. */
export interface Found {
  /** Where its `/_fabric` is. */
  readonly at: URL
  readonly app: string
  readonly description: typeof Description.Type
}

export interface FileList {
  readonly version: string
  /** Where the files are: a file's own address is this and its path. */
  readonly at: string
  readonly files: ReadonlyArray<FabricFile>
}

const get = Effect.fn('fabric get')(function* (url: string, accept: string, maxBytes: number) {
  return yield* invoke(webRequest, { url, accept, maxBytes }).pipe(
    Effect.mapError(error => {
      if (error._tag === 'WebFetchFailed') return problem(error.reason === 'invalid-url' ? 'invalid-address' : 'could-not-check', error.message, error.hint)
      if (error._tag === 'ResolutionError' && error.kind === 'UnknownOperation')
        return problem('could-not-check', 'could not check: the web-tools plugin is off', 'Turn it on with `notre plugins enable web-tools`, then retry.')
      return problem('could-not-check', `could not check: ${error.message}`, 'Retry; `notre plugins info web-tools` shows the state of web requests.')
    }),
  )
})

const addressOf = (address: string) => {
  const whole = /^[a-z][\w+.-]*:\/\//iu.test(address) ? address : `https://${address}`
  const url = URL.canParse(whole) ? new URL(whole) : undefined
  if (url === undefined || (url.protocol !== 'https:' && url.protocol !== 'http:'))
    return Effect.fail(problem('invalid-address', `${JSON.stringify(address)} is not a web address`, 'Pass an address such as https://example.com/notes.'))
  if (url.username !== '' || url.password !== '')
    return Effect.fail(problem('invalid-address', 'the address holds a user name or a password', 'Pass it without them: only what everyone can read is read.'))
  // What follows `?` or `#` often holds a personal link; the app's address does not need it.
  url.search = ''
  url.hash = ''
  return Effect.succeed(url)
}

/** One answer of the app itself: another site answering for it is refused, and so is a half answer. */
const ask = Effect.fnUntraced(function* (input: { readonly url: URL; readonly accept: string; readonly what: string; readonly maxBytes: number }) {
  const answer = yield* get(input.url.toString(), input.accept, input.maxBytes)
  if (new URL(answer.finalUrl).origin !== input.url.origin)
    return yield* problem('not-the-protocol', `${input.what} is on another site (${new URL(answer.finalUrl).host})`, 'Ask the app’s owner; it is not followed.')
  if ([401, 403, 404, 410].includes(answer.status))
    return yield* problem(
      'not-offered',
      `${input.url.host} does not offer ${input.what} to visitors (it answered ${answer.status})`,
      'Run `notre fabric look` to see what the app offers.',
    )
  if (answer.status !== 200)
    return yield* problem('could-not-check', `could not check ${input.what}: ${input.url.host} answered ${answer.status}`, 'Retry later.')
  if (answer.truncated)
    return yield* problem(
      'too-large',
      `${input.what} is over ${Math.round(input.maxBytes / megabyte)} MB`,
      'Raise `fabric.maxFileMegabytes` or `fabric.maxMegabytes` if you trust the app.',
    )

  return answer
})

const notTheProtocol = (what: string) =>
  problem(
    'not-the-protocol',
    `${what} is not what the Fabric protocol describes`,
    'The app may be broken or newer; see https://fabric.stevekrouse.com/protocol.',
  )

/** Finds the app of a page: the page says where its `/_fabric` is, so nothing is guessed from the address. */
export const find = Effect.fn('fabric find')(function* (address: string) {
  const start = yield* addressOf(address)
  let at = start
  if (!start.pathname.endsWith('/_fabric')) {
    const page = yield* get(start.toString(), 'text/html,*/*;q=0.5', maxTextBytes)
    if (page.status !== 200)
      return yield* problem('could-not-check', `could not check: ${start.host} answered ${page.status} for this address`, 'Check the address in a browser.')
    const link = fabricLink({ link: page.link, html: text(page.body) })
    if (link === undefined)
      return yield* problem(
        'not-fabric',
        `${page.finalUrl} does not say it is a Fabric app`,
        'Try another page of the app, or the address of its /_fabric if you know it.',
      )
    const target = URL.canParse(link, page.finalUrl) ? new URL(link, page.finalUrl) : undefined
    if (target === undefined || target.origin !== new URL(page.finalUrl).origin)
      return yield* problem('not-the-protocol', 'the page points to a Fabric address on another site', 'Pass the address of that app itself if you meant it.')
    at = target
  }
  const answer = yield* ask({ url: at, accept: 'application/json', what: 'a Fabric description', maxBytes: maxTextBytes })
  const json = decodeJson(text(answer.body))
  // Only the kind of answer is repeated, never its text.
  if (Option.isNone(json))
    return yield* notTheProtocol(`the description (${/^[\w.+-]+\/[\w.+-]+/u.exec(answer.contentType)?.[0] ?? 'no content type'}, not a JSON object)`)
  const description = decodeDescription(json.value)
  if (Option.isNone(description)) {
    const wrong = names.filter(({ name, fits }) => name in json.value && !fits(json.value[name])).map(({ name }) => `\`${name}\``)
    return yield* notTheProtocol(`the description (${wrong.join(', ')})`)
  }
  // Without `app`, the app starts where its `/_fabric` is: an app below a site has its own.
  const app = description.value.app ?? new URL('.', `${at.origin}${at.pathname.replace(/\/$/u, '')}`).toString()
  if (!URL.canParse(app) || new URL(app).origin !== at.origin) return yield* notTheProtocol('the app’s own address')

  return { at, app: new URL(app).toString(), description: description.value } satisfies Found
})

/** The files of a version, every name checked before any of them is asked for. */
export const list = Effect.fn('fabric list')(function* (found: Found, asked: string | undefined) {
  const { source, version: live } = found.description
  if (source === undefined || source === null)
    return yield* problem('not-offered', `${found.app} does not offer its source`, 'Run `notre fabric look` to see what the app offers.')
  const version = asked ?? live
  if (version === undefined || version === null) return yield* notTheProtocol('the live version')
  const at = version === live ? new URL(source, found.at) : new URL(`${found.at.pathname.replace(/\/$/u, '')}/source/${version}`, found.at)
  const answer = yield* ask({ url: at, accept: 'application/json', what: `the files of version ${version}`, maxBytes: maxTextBytes })
  const stated = decodeFiles(text(answer.body))
  if (Option.isNone(stated)) return yield* notTheProtocol('the list of files')
  const files = Object.entries(stated.value).map(([path, sha256]) => ({ path, sha256: sha256.toLowerCase() }))
  const saved: Array<string> = []
  for (const { path } of files) {
    const name = safeName(path)
    if (name._tag === 'Unsafe')
      return yield* problem('unsafe-name', `the file name ${JSON.stringify(path.slice(0, 200))} ${name.why}`, 'Nothing was copied. Tell the app’s owner.')
    saved.push(name.savedAs)
  }
  const clash = firstClash(files.map(file => file.path)) ?? firstClash(saved)
  if (clash !== undefined)
    return yield* problem('unsafe-name', `two files would be saved as ${JSON.stringify(clash.slice(0, 200))}`, 'Nothing was copied. Tell the app’s owner.')

  return { version, at: at.toString().replace(/\/$/u, ''), files } satisfies FileList
})

const sha256 = (bytes: Uint8Array) =>
  Effect.flatMap(Digest.Digest, digest => digest.digestHex(Digest.sha256, Uint8Array.from(bytes))).pipe(Effect.provide(Digest.layerWebCrypto), Effect.orDie)

/** One file, only when its bytes are the ones the app stated. */
export const file = Effect.fnUntraced(function* (from: FileList, wanted: FabricFile, maxBytes: number) {
  const url = new URL(`${from.at}/${wanted.path.split('/').map(encodeURIComponent).join('/')}`)
  const answer = yield* ask({ url, accept: 'text/plain,*/*;q=0.5', what: wanted.path, maxBytes })
  if ((yield* sha256(answer.body)) !== wanted.sha256)
    return yield* problem(
      'checksum',
      `${wanted.path} is not the file the app states: its SHA-256 differs`,
      'Retry: the app may have changed meanwhile. If it happens again, tell its owner.',
    )

  return answer.body
})

/** The data a copy may have. The protocol states no checksum for it. */
export const data = Effect.fnUntraced(function* (found: Found, version: string, maxBytes: number) {
  const path = found.description.data
  if (path === undefined || path === null) return undefined
  const at = version === found.description.version ? path : `${found.at.pathname.replace(/\/$/u, '')}/data/${version}`
  const answer = yield* ask({ url: new URL(at, found.at), accept: 'application/json,*/*;q=0.5', what: 'its shared data', maxBytes })

  return { bytes: answer.body, name: /[/+]json\b/iu.test(answer.contentType) ? 'data.json' : 'data.txt', sha256: yield* sha256(answer.body) }
})

const licenceFile = /^(?:licen[cs]e|copying|unlicense)(?:[.-][\w.-]+)?$/iu

/** A licence file at the top that is not empty, or the `license` field of `package.json`. Whether it allows reuse is for a person to read. */
export const licenceOf = Effect.fn('fabric licence')(function* (from: FileList) {
  for (const each of from.files.filter(each => licenceFile.test(each.path)).slice(0, 5))
    if (text(yield* file(from, each, megabyte)).trim() !== '') return { state: 'stated', where: each.path } satisfies Licence
  const manifest = from.files.find(each => each.path === 'package.json')
  if (manifest === undefined) return { state: 'none', where: null } satisfies Licence
  const body = yield* file(from, manifest, megabyte)

  const field = Option.map(decodePackage(text(body)), each => each.license.trim())
  const says = Option.isSome(field) && field.value !== '' && !/^(?:unlicensed|see license in)/iu.test(field.value)
  return (says ? { state: 'stated', where: 'package.json' } : { state: 'none', where: null }) satisfies Licence
})

const has = (path: string | null | undefined) => path !== undefined && path !== null

export const look = Effect.fn('fabric look')(function* (address: string) {
  const found = yield* find(address)
  const { description } = found
  const unread: Pick<FabricApp, 'files' | 'licence'> = { files: null, licence: { state: 'unknown', where: null } }
  const seen = yield* Effect.gen(function* () {
    const files = yield* list(found, undefined)
    const licence = yield* licenceOf(files).pipe(Effect.orElseSucceed((): Licence => ({ state: 'unknown', where: null })))

    return { files: files.files.length, licence }
  }).pipe(Effect.orElseSucceed(() => unread))

  const app: FabricApp = {
    app: found.app,
    version: description.version ?? null,
    offers: { source: has(description.source), data: has(description.data), pullRequests: has(description.pullRequests), inbox: has(description.inbox) },
    files: seen.files,
    licence: seen.licence,
    fork: has(description.fork) ? new URL(description.fork ?? '', found.at).toString() : null,
    untrusted: true,
  }
  return app
})
