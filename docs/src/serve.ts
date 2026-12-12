#!/usr/bin/env node
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { makeNodeHttpServer } from '@maocode/transport'
import { Host } from '@maocode/host'
import { Config, Console, Effect, FileSystem, Option, Path, Schema, Stdio } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { runDocs } from './main.ts'

const usage = `pnpm run docs:serve             serve docs/site/dist on http://127.0.0.1:4173 (builds it first when missing) and open it
                                in a browser when started from a terminal
  --port <n>                    listen on <n>; 0 picks a free port
  --host <h>                    bind <h> (default 127.0.0.1; put TLS in front of anything public)
  NOTRECODE_OPEN=0 | 1            never | always open the browser tab (default: only from a terminal, never under CI)
  BROWSER=<command>             open the URL with <command> instead of the system opener; BROWSER=none skips it`

class ServeFailed extends Schema.TaggedError<ServeFailed>()('ServeFailed', { message: Schema.String, hint: Schema.String }) {}

const contentTypes = new Map([
  ['.css', 'text/css; charset=utf-8'],
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.ico', 'image/x-icon'],
  ['.jpg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.woff2', 'font/woff2'],
  ['.wasm', 'application/wasm'],
  ['.pf_fragment', 'application/octet-stream'],
  ['.pf_index', 'application/octet-stream'],
  ['.pf_meta', 'application/octet-stream'],
  ['.xml', 'application/xml; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.md', 'text/markdown; charset=utf-8'],
  ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'],
  ['.txt', 'text/plain; charset=utf-8'],
])

const contentTypeOf = (file: string) => contentTypes.get(file.slice(file.lastIndexOf('.'))) ?? 'application/octet-stream'

/** The site file a request asks for, or `undefined` when it is malformed or tries to leave the site. */
const requestedFile = (url: string) => {
  const raw = url.split('?')[0] ?? ''
  let decoded: string
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    return undefined
  }
  const segments = decoded.split('/').filter(segment => segment !== '' && segment !== '.')
  if (segments.some(segment => segment === '..')) return undefined
  return (decoded.endsWith('/') ? [...segments, 'index.html'] : segments).join('/')
}

/**
 * The static site as an HTTP app: `GET /<path>` from `root`, `<path>/index.html` for a page route (`/catalog/goals`
 * and `/catalog/goals/`), read through the file system so no `HttpPlatform` layer is needed. Anything else is the
 * site's 404 page with status 404, never a directory listing.
 */
const makeDocsApp = Effect.fn('docs app')(function* (root: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const text = (status: number, body: string) => HttpServerResponse.text(body, { status, contentType: 'text/plain; charset=utf-8' })
  return Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    if (request.method !== 'GET') return text(405, 'only GET\n')
    const requested = requestedFile(request.url)
    if (requested === undefined) return text(400, 'bad request\n')
    const candidates = requested.endsWith('index.html') || /\.[a-z0-9_]+$/u.test(requested) ? [requested] : [`${requested}/index.html`.replace(/^\//u, '')]
    for (const candidate of candidates) {
      const bytes = yield* Effect.option(fs.readFile(path.join(root, candidate)))
      if (Option.isSome(bytes)) return HttpServerResponse.uint8Array(bytes.value, { contentType: contentTypeOf(candidate) })
    }
    const notFound = yield* Effect.option(fs.readFile(path.join(root, '404.html')))
    if (Option.isSome(notFound)) return HttpServerResponse.uint8Array(notFound.value, { status: 404, contentType: contentTypeOf('404.html') })
    return text(404, `not found: /${requested}\n`)
  }).pipe(Effect.catchCause(cause => Effect.as(Effect.logError(`${root} failed`, cause), text(500, 'internal error\n'))))
})

/** Binds the site on Node, `127.0.0.1` and a free port unless told otherwise; closing the scope stops it. */
const serveDocs = Effect.fn('docs serve')(function* (options: { readonly root: string; readonly port: number; readonly host: string }) {
  const app = yield* makeDocsApp(options.root)
  const server = yield* makeNodeHttpServer({ port: options.port, host: options.host })
  yield* server.serve(app)
  return { url: HttpServer.formatAddress(server.address) }
})

const portArgument = (value: string | undefined) =>
  Effect.gen(function* () {
    if (value === undefined) return yield* new ServeFailed({ message: '--port needs a value', hint: usage })
    const port = Number(value)
    if (!Number.isInteger(port) || port < 0 || port > 65_535)
      return yield* new ServeFailed({ message: `--port must be a port number, not ${value}`, hint: usage })
    return port
  })

/** The command that opens `url`: `BROWSER` when set, else the platform's opener by absolute path (PATH lookups can stall under Nix shims). */
export const browserCommand = (options: { readonly platform: string; readonly url: string; readonly browser: string | undefined }) => {
  if (options.browser !== undefined && options.browser !== '') return options.browser === 'none' ? undefined : { command: options.browser, args: [options.url] }
  if (options.platform === 'darwin') return { command: '/usr/bin/open', args: [options.url] }
  if (options.platform === 'win32') return { command: 'C:\\Windows\\System32\\cmd.exe', args: ['/c', 'start', '', options.url] }
  return { command: '/usr/bin/xdg-open', args: [options.url] }
}

/**
 * Opens the site in a browser tab when a person started the server in a terminal, never from a script or CI (stdout
 * is a pipe there): the same rule as `apps/web`'s dev server. `NOTRECODE_OPEN=0` keeps it closed, `NOTRECODE_OPEN=1` opens
 * it anyway; `BROWSER` picks the command (`none` skips it). Failing to open only says how to open it by hand.
 */
const openBrowser = Effect.fn('docs browser open')(function* (url: string) {
  const wanted = Option.getOrUndefined(yield* Config.option(Config.String('NOTRECODE_OPEN')))
  const ci = yield* Config.option(Config.String('CI'))
  const open = wanted === undefined ? (yield* (yield* Stdio.Stdio).stdoutIsTerminal) && Option.isNone(ci) : wanted !== '0' && wanted !== 'false'
  const browser = Option.getOrUndefined(yield* Config.option(Config.String('BROWSER')))
  const command = browserCommand({ platform: (yield* Host).platform, url, browser })
  if (!open)
    return yield* Console.log(`browser: not opened (${wanted === undefined ? 'not started from a terminal' : 'NOTRECODE_OPEN=0'}; NOTRECODE_OPEN=1 opens it)`)
  if (command === undefined) return yield* Console.log('browser: not opened (BROWSER=none)')
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const code = yield* Effect.scoped(
    Effect.flatMap(
      spawner.spawn(ChildProcess.make(command.command, command.args, { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })),
      handle => handle.exitCode,
    ),
  ).pipe(Effect.option)
  if (Option.isSome(code) && code.value === 0) return yield* Console.log(`browser: opened ${url} (NOTRECODE_OPEN=0 skips it)`)
  yield* Console.log(`browser: could not open it with ${command.command}: open ${url} yourself, or set BROWSER=<command> (NOTRECODE_OPEN=0 stops trying)`)
})

const program = Effect.gen(function* () {
  const args = (yield* (yield* Stdio.Stdio).args).filter(argument => argument !== '--')
  let port = 4173
  let host = '127.0.0.1'
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index]
    const value = args[index + 1]
    if (name === '--port') port = yield* portArgument(value)
    else if (name === '--host' && value !== undefined) host = value
    else return yield* new ServeFailed({ message: `unknown argument ${name ?? '(none)'}`, hint: usage })
  }
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const repo = path.resolve(yield* path.fromFileUrl(new URL('../..', import.meta.url)))
  const root = path.join(repo, 'docs', 'site', 'dist')
  if (!(yield* fs.exists(path.join(root, 'index.html')))) {
    yield* Console.log('docs/site/dist is missing: building the site first (pnpm run docs:build)')
    yield* runDocs(['build'])
  }
  const served = yield* serveDocs({ root, port, host })
  yield* Console.log(`docs: ${served.url}`)
  yield* openBrowser(served.url)
  return yield* Effect.never
}).pipe(Effect.catchTag('ServeFailed', error => Console.error(`${error.message}\n${error.hint}`).pipe(Effect.andThen(Effect.fail(error)))))

if (import.meta.main) program.pipe(Effect.scoped, Effect.provide(NodeServices.layer), NodeRuntime.runMain)
