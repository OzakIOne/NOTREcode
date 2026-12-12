import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Path, Schema, type Scope } from 'effect'
import { HttpServer, HttpServerResponse } from 'effect/http'
import { recordOutput, runCliIn, type Scratch, scratch, startCli } from './harness.ts'

/**
 * The capture-and-read pair a person verifies a page with, reached over `--remote`: `mao browser screenshot` (the
 * screenshot command) and `mao browser snapshot` (the read that says what the capture holds) — `mao shot` and `mao verify`
 * are not commands (`mao help shot` answers `unknown command … mao --help`, recorded in
 * `apps/cli/artifacts/remote-verify.txt`). Against a scratch `mao serve --port 0`, each answers from the server's home:
 * the thread, the page it read and the PNG are the server's, this home starts no browser, and the thread is not here. A
 * home where the plugin is off refuses with the one command that turns it on, never a dead end.
 */

const tokenVariable = 'NOTRECODE_SECRET_K18'
const tokenValue = 'k18-remote-verify-token'
/** The participant each home's `server.tokens` names; the value is the same, so the client's first token is the one the server accepts. */
const token = (participant: string) => ({ token: 'secret:K18', participant: { id: participant, kind: 'human' } })

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/** One installation's `config.json`: what the plugin holds, and the server section `--remote-url` reads it from. */
const writeConfig = (dirs: Scratch, config: Schema.Json) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.writeFileString(path.join(dirs.home, 'config.json'), `${JSON.stringify(config, null, 2)}\n`)
  })

const decodeOrDie = <A>(schema: Schema.Codec<A, unknown>, text: string, what: string) => {
  const decoded = Schema.decodeUnknownOption(schema)(JSON.parse(text))
  if (decoded._tag === 'None') throw new Error(`${what} is not the JSON this test expects: ${text.slice(0, 400)}`)
  return decoded.value
}

/** The page the server's browser opens: loopback, so the egress guard lets the navigation through. */
const page = '<!doctype html><html><head><title>k18 remote verify</title></head><body><h1>read on the server</h1><button>capture me</button></body></html>'
const fixture = Effect.gen(function* () {
  const context = yield* Layer.build(NodeHttpServer.layerTest)
  return yield* Effect.gen(function* () {
    yield* HttpServer.serveEffect(Effect.succeed(HttpServerResponse.text(page, { contentType: 'text/html; charset=utf-8' })))
    return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
  }).pipe(Effect.provideContext(context))
})

const ThreadCreated = Schema.Struct({ id: Schema.String })
const Screenshot = Schema.Struct({ base64: Schema.String })

describe('the verification and screenshot commands over --remote', () => {
  live(
    'capture and read the page of a server-side thread, leaving this home without a browser',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        // Two installations: the caller's, and the one `mao serve` runs with its own home, threads and browsers.
        const client = yield* scratch
        const served = yield* scratch
        const env = { [tokenVariable]: tokenValue }
        // Each home keeps the browsers it starts in a directory of its own, so "nothing ran here" is one listing.
        for (const dirs of [client, served]) yield* fs.makeDirectory(path.join(dirs.root, 'profiles'), { recursive: true })
        yield* writeConfig(client, {
          plugins: { builtin: { 'agent-browser': { enabled: true, config: { profileRoot: path.join(client.root, 'profiles') } } } },
          server: { tokens: [token('client')] },
        })
        yield* writeConfig(served, {
          plugins: { builtin: { 'agent-browser': { enabled: true, config: { profileRoot: path.join(served.root, 'profiles') } } } },
          server: {
            host: '127.0.0.1',
            port: 0,
            tokens: [token('server')],
            // A server serves only what it exposes: the capture pair and the thread's life, never the browser writes a person asks for.
            expose: ['@default', '@ui', 'browser.navigate', 'browser.snapshot', 'browser.screenshot', 'browser.close', 'threads.archive'],
          },
        })
        const site = yield* fixture

        const server = yield* startCli({ home: served.home, project: served.project, args: ['serve', '--port', '0'], env })
        const url = yield* server.nextLine
        const there = (args: ReadonlyArray<string>) => runCliIn({ home: client.home, project: client.project, args: [...args, '--remote-url', url], env })

        // The thread exists on the server's home only: created there, as a person's client would, then looked for here.
        const created = yield* runCliIn({ home: served.home, project: served.project, args: ['threads', 'new', 'k18 remote verify', '--json'], env })
        assert.isTrue(created.success, `mao threads new in the server's home: ${created.output}`)
        const thread = decodeOrDie(ThreadCreated, created.stdout, 'mao threads new --json').id
        const notHere = yield* runCliIn({ home: client.home, project: client.project, args: ['threads', 'show', thread, '--json'], env })
        assert.isFalse(notHere.success, 'the server made the thread, so this home does not have it')
        assert.notInclude(notHere.output, 'k18 remote verify', 'the local read never sees the server-side thread')

        // `--help` reads the cached table and never boots (`exposed/load.ts`), so completion fills it once for this home.
        yield* runCliIn({ home: client.home, project: client.project, args: ['__complete', '--', 'browser', 'screenshot', ''] })

        // The screenshot command takes the remote trio, so a person can point it at the installation that has the page.
        const help = yield* runCliIn({ home: client.home, project: client.project, args: ['browser', 'screenshot', '--help'] })
        for (const flag of ['--remote', '--remote-url', '--server'])
          assert.include(help.output, flag, `mao browser screenshot --help lists ${flag}: ${help.output}`)

        const opened = yield* there(['browser', 'navigate', thread, site])
        assert.isTrue(opened.success, `mao browser navigate --remote-url: ${opened.output}${opened.failure?.message ?? ''} / ${opened.failure?.hint ?? ''}`)
        assert.include(opened.stdout, `opened ${thread}`, 'the server opened the page in its thread browser')

        // The read: the title and heading come from the page the server's own browser loaded, over loopback.
        const read = yield* there(['browser', 'snapshot', thread])
        assert.isTrue(read.success, `mao browser snapshot --remote-url: ${read.output}`)
        assert.include(read.stdout, site, 'the snapshot names the page the server opened')
        assert.include(read.stdout, 'capture me', `the snapshot names what the server's page holds: ${read.stdout}`)

        // The capture: a real PNG, made by the server's Chromium, answered to a home that never started one.
        const captured = yield* there(['browser', 'screenshot', thread, '--json'])
        assert.isTrue(captured.success, `mao browser screenshot --remote-url: ${captured.output}`)
        const png = decodeOrDie(Screenshot, captured.stdout, 'mao browser screenshot --json').base64
        // A PNG's first eight bytes are fixed: base64 of them starts with the same seven characters every time.
        assert.isTrue(png.startsWith('iVBORw0KGgo'), `the answer is a PNG: ${png.slice(0, 16)}`)
        assert.isAbove(png.length, 4_000, 'the capture holds a page, not an empty image')

        // Nothing ran here: the caller's profile root stayed empty, the server owns the browser that answered.
        assert.deepStrictEqual(yield* fs.readDirectory(path.join(client.root, 'profiles')), [], 'this home started no browser')

        yield* recordOutput({
          name: 'remote-verify',
          command: 'mao browser screenshot --thread-id <thread> --remote-url <url> --json',
          text: [
            `$ mao help shot`,
            `error: unknown command "shot"`,
            `hint: To send it as a prompt: mao -p "shot" (one headless turn, prints the answer) or mao chat "shot" (a turn on a new thread); mao repl opens a session. Run mao --help for every command; a plugin's own commands appear once its plugin is installed and enabled (mao plugins list).`,
            `$ mao help verify`,
            `error: unknown command "verify"`,
            `hint: To send it as a prompt: mao -p "verify" (one headless turn, prints the answer) or mao chat "verify" (a turn on a new thread); mao repl opens a session. Run mao --help for every command; a plugin's own commands appear once its plugin is installed and enabled (mao plugins list).`,
            `$ mao browser screenshot --help`,
            help.output
              .split('\n')
              .filter(line => line.includes('--remote') || line.includes('--server') || line.trim() === 'Capture the thread browser page as a PNG.')
              .join('\n'),
            `$ mao threads show <thread>          # this home: the thread the server made is not here`,
            `error: ${notHere.failure?.message ?? notHere.output.trim()}`,
            `$ mao browser navigate <thread> <page> --remote-url <url>`,
            opened.stdout.trim(),
            `$ mao browser snapshot <thread> --remote-url <url>`,
            read.stdout.trim(),
            `$ mao browser screenshot <thread> --remote-url <url> --json`,
            `{ "base64": "<~${Math.round(png.length / 4) * 4} base64 characters of PNG, starting iVBORw0KGgo…>" }`,
          ].join('\n'),
          replace: [
            [client.root, '<client-home>'],
            [served.root, '<server-home>'],
            [site, '<page>'],
            [url, '<url>'],
            [thread, '<thread>'],
          ],
        })

        yield* there(['browser', 'close', thread])
        yield* server.stop
      }).pipe(Effect.provide(NodeServices.layer)),
    // Justified: two real CLI boots, a `mao serve`, a Chromium start and a page load — the agent-browser sidecar's budget.
    300_000,
  )

  live(
    'a home where the plugin is off refuses the screenshot command with the one command that turns it on',
    () =>
      Effect.gen(function* () {
        const bare = yield* scratch
        const off = yield* runCliIn({ home: bare.home, project: bare.project, args: ['browser', 'screenshot', '--thread-id', 'thread-1'] })
        assert.isFalse(off.success, 'off: the command is refused')
        assert.include(off.failure?.message ?? '', 'the agent-browser plugin is built in and disabled')
        assert.include(off.failure?.hint ?? '', 'mao plugins enable agent-browser', 'the refusal names the next step')
      }).pipe(Effect.provide(NodeServices.layer)),
    // One real CLI boot on a fresh home.
    60_000,
  )
})
