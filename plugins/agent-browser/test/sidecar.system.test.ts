import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Cause, Effect, Exit, FileSystem, Option, Schema, Stream } from 'effect'
import { createServer, type Plugin } from 'vite'
import { BrowserRefused, browserSnapshot } from '../src/contracts.ts'
import { makeSidecarDriver } from '../src/driver.ts'
import { browserPlugin } from '../src/plugin.ts'
import { SidecarSnapshot } from '../src/protocol.ts'
import { makeBrowserSupervisor } from '../src/supervisor.ts'

/**
 * The claim these tests make: a thread's browser is a real Chromium, in a process this installation started and a
 * profile it made, that a caller drives over the plugin's own operations and that is gone when the thread is closed —
 * and that no browser is started at all when the plugin is off or the profile would be one a person signs in to.
 *
 * Nothing is mocked: the fixture page is served by Vite on an ephemeral port, the sidecar is the real child, and "gone"
 * is `ps` finding no such pid. Chromium is not sandboxed by these tests: OS sandbox, egress and portal grants are the
 * plan's remaining chunks.
 */

const profileMarker = 'notrecode-browser-'

/** Whether the OS still has this pid: `ps -p` exits non-zero for a pid that is gone. */
const alive = (pid: number) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(ChildProcess.make('ps', ['-p', String(pid)]))
    const [code, out] = yield* Effect.all([handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout))], { concurrency: 'unbounded' })

    return Number(code) === 0 && out.includes(String(pid))
  })

const slowPage = '<!doctype html><html lang="en"><head><title>Slow fixture</title></head><body><h1>Slow fixture</h1></body></html>'

/**
 * The fixture's slow route holds its answer until the test releases it, so a call to it runs past the supervisor's
 * bound and the sidecar answers it anyway. A hold rather than a delay: the test waits on the refusal it is testing,
 * never on a timer of its own.
 */
const slowHold = { open: true, waiting: Array<() => void>() }

const releaseSlowRoute = () => {
  slowHold.open = false
  for (const answer of slowHold.waiting.splice(0)) answer()
}

const slowRoute: Plugin = {
  name: 'slow-fixture-route',
  configureServer: server => {
    server.middlewares.use('/slow', (_request, response) => {
      const answer = () => {
        response.setHeader('content-type', 'text/html; charset=utf-8')
        response.end(slowPage)
      }
      if (slowHold.open) slowHold.waiting.push(answer)
      else answer()
    })
  },
}

/** A page that sends its reader to another host, by a redirect, a link and a script. Chromium resolves `*.localhost` to this machine. */
const elsewhere = (host: string | undefined) => `http://elsewhere.localhost:${host?.split(':')[1]}/`
const leavingRoute: Plugin = {
  name: 'leaving-fixture-route',
  configureServer: server => {
    server.middlewares.use('/redirect', (request, response) => {
      response.writeHead(302, { location: elsewhere(request.headers.host) })
      response.end()
    })
    server.middlewares.use('/links', (request, response) => {
      const target = elsewhere(request.headers.host)
      response.setHeader('content-type', 'text/html; charset=utf-8')
      response.end(`<!doctype html><title>Links</title><a href="${target}">Away</a><a href="/">Home</a>`)
    })
  },
}

const fixtureServer = Effect.acquireRelease(
  Effect.promise(async () => {
    const server = await createServer({
      root: `${import.meta.dirname}/fixture`,
      configFile: false,
      logLevel: 'silent',
      plugins: [slowRoute, leavingRoute],
      server: { host: '127.0.0.1', port: 0 },
    })
    await server.listen()
    const url = server.resolvedUrls?.local[0]
    if (url === undefined) throw new Error('the fixture server did not report a URL')
    return { server, url }
  }),
  ({ server }) => Effect.promise(() => server.close()),
)

describe('thread browser', () => {
  it.effect(
    'navigates, snapshots refs, clicks, reads the result and leaves no process behind, one browser per thread',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* fixtureServer
          const fs = yield* FileSystem.FileSystem
          const driver = yield* makeSidecarDriver()
          const url = new URL(fixture.url).origin
          try {
            yield* driver.navigate({ threadId: 'thread-a', url })
            const first = yield* driver.snapshot('thread-a')
            assert.strictEqual(first.url, `${url}/`, 'the page the fixture server serves')
            const button = first.nodes.find(node => node.role === 'button' && node.name === 'Say hello')
            assert.isDefined(button, `the snapshot names the button: ${JSON.stringify(first.nodes)}`)
            if (button === undefined) return yield* Effect.die('the snapshot did not contain the button')
            assert.isTrue(
              first.nodes.every(node => node.name !== 'Hello, Ada'),
              'the page has not changed before the click',
            )

            yield* driver.click({ threadId: 'thread-a', ref: button.ref })
            const after = yield* driver.snapshot('thread-a')
            assert.isTrue(
              after.nodes.some(node => node.role === 'status' && node.name === 'Hello, Ada'),
              `the click changed the page: ${JSON.stringify(after.nodes)}`,
            )
            assert.isAbove(after.generation, first.generation, 'each snapshot mints its own refs')
            assert.strictEqual(after.nodes.find(node => node.role === 'button')?.ref, `g${after.generation}e1`, 'a ref names the snapshot that minted it')

            const entries = yield* driver.console('thread-a')
            assert.isTrue(
              entries.some(entry => entry.text === 'greeted'),
              `the page logged through the sidecar: ${JSON.stringify(entries)}`,
            )
            const network = yield* driver.network('thread-a')
            assert.isTrue(
              network.some(entry => entry.url.startsWith(url) && entry.status === 200),
              `the request metadata names the fixture document: ${JSON.stringify(network)}`,
            )

            const session = yield* driver.describe('thread-a')
            assert.include(session.profileDir, profileMarker, 'the profile is one this installation made')
            assert.notInclude(session.profileDir, 'Application Support', 'never a profile a person is signed into')
            assert.isTrue(yield* fs.exists(session.profileDir), 'the profile exists while the browser runs')
            assert.isTrue(yield* alive(session.pid), 'the sidecar process is running')

            // A second thread gets its own sidecar: closing the first leaves the second untouched.
            yield* driver.navigate({ threadId: 'thread-b', url })
            const second = yield* driver.describe('thread-b')
            assert.notEqual(second.pid, session.pid, 'each thread owns its own sidecar process')
            assert.notEqual(second.profileDir, session.profileDir, 'each thread owns its own profile')

            yield* driver.close('thread-a')
            assert.isFalse(yield* alive(session.pid), 'closing a thread leaves no sidecar process behind')
            assert.isFalse(yield* fs.exists(session.profileDir), 'closing a thread removes its profile')
            assert.isTrue(yield* alive(second.pid), 'the other thread keeps its browser')
          } finally {
            yield* driver.closeAll
          }
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    { timeout: 120_000 },
  )

  it.effect(
    'checks where a redirect and a click end up, and stays on a host a person approved',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* fixtureServer
          const driver = yield* makeSidecarDriver()
          const url = new URL(fixture.url).origin
          const other = `http://elsewhere.localhost:${new URL(url).port}/`
          const threadId = 'thread-f'
          const follow = (name: string) =>
            Effect.gen(function* () {
              yield* driver.navigate({ threadId, url: `${url}/links` })
              const link = (yield* driver.snapshot(threadId)).nodes.find(node => node.name === name)
              yield* driver.click({ threadId, ref: link?.ref ?? 'missing' })

              return (yield* driver.snapshot(threadId)).url
            })
          try {
            for (const leaves of [driver.navigate({ threadId, url: `${url}/redirect` }), follow('Away')]) {
              const refused = yield* Effect.flip(leaves)
              assert.include(refused.message, other, 'the refusal names where the page went')
              assert.include(refused.hint, 'browser.navigate', 'the hint names the next step')
              assert.strictEqual((yield* driver.snapshot(threadId)).url, 'about:blank', 'the page is not shown')
            }
            assert.strictEqual(yield* follow('Home'), `${url}/`)

            const scheme = yield* Effect.flip(driver.navigate({ threadId, url: `file://${import.meta.dirname}/fixture/index.html` }))
            assert.include(scheme.message, 'file:')

            // The guard asks a person before the driver sees an address off this machine: from then on its host is approved.
            yield* driver.navigate({ threadId, url: other })
            assert.strictEqual((yield* driver.snapshot(threadId)).url, other)
            assert.strictEqual(yield* follow('Away'), other)
          } finally {
            yield* driver.closeAll
          }
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    { timeout: 120_000 },
  )

  it.effect(
    'never opens a profile a person signs in to, and a worker browser that cannot run refuses instead of borrowing one',
    () =>
      Effect.gen(function* () {
        const driver = yield* makeSidecarDriver({ profileRoot: `${import.meta.dirname}/fixture/Library/Application Support/Google/Chrome` })
        const refused = yield* driver.navigate({ threadId: 'thread-c', url: 'http://127.0.0.1:1/' }).pipe(Effect.flip)
        try {
          assert.instanceOf(refused, BrowserRefused)
          assert.include(refused.message, 'browser people sign in to', 'the refusal names what was refused')
          assert.include(refused.hint, 'profileRoot', 'the hint names the setting to change')
        } finally {
          yield* driver.closeAll
        }
      }).pipe(Effect.provide(NodeServices.layer)),
    { timeout: 30_000 },
  )

  it.effect(
    'is off by default: every operation refuses and names how to turn it on',
    () =>
      Effect.gen(function* () {
        const kernel = yield* makeKernel([browserPlugin({})])
        const refused = yield* kernel.invoke(browserSnapshot, { threadId: 'thread-d' }).pipe(Effect.flip)
        assert.instanceOf(refused, BrowserRefused)
        assert.include(refused.hint, 'agent-browser.enabled', 'the hint names the setting to turn on')
      }).pipe(Effect.provide(NodeServices.layer)),
    { timeout: 30_000 },
  )

  // `it.live`: the bound these calls pass is wall-clock time the frozen test clock would never reach.
  it.live(
    'a call that runs past its timeout does not shift every later answer: the next call reads its own reply',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* fixtureServer
          const supervisor = yield* makeBrowserSupervisor({ callTimeout: '3 seconds' })
          const threadId = 'thread-e'
          try {
            // A warm browser, so the bound below measures the slow route rather than the first Chromium launch.
            const warmed = yield* supervisor.call({ threadId, body: { method: 'console' } })
            assert.deepStrictEqual(warmed, [], 'the browser is up and answers an empty console')

            // The route holds its answer, so this call is refused at its bound and the sidecar answers it afterwards.
            const outcome = yield* supervisor.call({ threadId, body: { method: 'navigate', url: `${new URL(fixture.url).origin}/slow` } }).pipe(Effect.exit)
            const refusedNow = Exit.isFailure(outcome) ? Cause.findErrorOption(outcome.cause) : Option.none()
            assert.isTrue(Option.isSome(refusedNow), 'the call ran past its 3 s bound and was refused')
            if (Option.isNone(refusedNow)) return yield* Effect.die('the call answered although it ran past its bound')
            const timedOut = refusedNow.value
            assert.instanceOf(timedOut, BrowserRefused)
            assert.include(timedOut.message, 'did not answer within 3s', 'the refusal names the bound it passed')
            assert.include(timedOut.hint, 'browser.close', 'the hint names the next step')

            // Let the refused call's page answer: its reply reaches the wire first, and the next call must drop it.
            yield* Effect.sync(releaseSlowRoute)
            const answered = yield* supervisor.call({ threadId, body: { method: 'snapshot' } })
            const snapshot = Schema.decodeUnknownOption(SidecarSnapshot)(answered)
            assert.isTrue(Option.isSome(snapshot), `the snapshot call got a snapshot, not the refused call's answer: ${JSON.stringify(answered)}`)
            if (Option.isNone(snapshot)) return yield* Effect.die('the snapshot call did not answer a snapshot')
            assert.strictEqual(snapshot.value.title, 'Slow fixture', 'the page the slow route served, as this call saw it')

            const again = yield* supervisor.call({ threadId, body: { method: 'snapshot' } })
            const second = Schema.decodeUnknownOption(SidecarSnapshot)(again)
            assert.isTrue(Option.isSome(second), 'the calls after it stay in step')
            if (Option.isNone(second)) return yield* Effect.die('the second snapshot call did not answer a snapshot')
            assert.isAbove(second.value.generation, snapshot.value.generation, 'each call is answered once, in order')
          } finally {
            yield* supervisor.closeAll
          }
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    { timeout: 120_000 },
  )
})
