import { assert, describe, it } from '@effect/vitest'
import { chromium, type Page } from '@playwright/test'
import { Deferred, Effect, FileSystem, Option, Path, Schema } from 'effect'
import { mintOwnerLink, platform, servedBundle, setupLeft, startServe } from '@notrecode/web-testing'

/**
 * The served page's boot on a kept session, on a real `notre serve` from the built bundle. The page used to prove the kept
 * session on a throwaway WebSocket (Welcome, then the 74 kB `ui.contributions`) before it opened the shell's own: one
 * extra connection and its round trips before the composer, 1 s of the 2.7 s a throttled phone waited
 * (`verification/bench/tti/README.md`). The shell now mounts on its own connection and the same check runs on it, so a reload opens
 * one socket; a session the server no longer accepts still ends on the sign-in screen that says so.
 */

const Stored = Schema.fromJsonString(Schema.Struct({ token: Schema.String, sessionId: Schema.String }))

const composer = (page: Page) => page.getByRole('combobox', { name: 'Message' })

describe('web: the served page boots on one connection', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a reload with a kept session opens one WebSocket before the composer, and a revoked session reloads to sign-in',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-served-boot-' })
          const home = path.join(scratch, 'home')
          const outside = path.join(scratch, 'outside')
          for (const directory of [home, outside]) yield* fs.makeDirectory(directory, { recursive: true })
          // The sign-in screen is the subject of the second half; this machine's page skips it by default.
          yield* fs.writeFileString(
            path.join(home, 'config.json'),
            `${JSON.stringify(setupLeft({ plugins: { builtin: { 'web-auth': { config: { localSignIn: true } } } } }), null, 2)}\n`,
          )
          const bundle = yield* servedBundle
          const serve = yield* Effect.acquireRelease(startServe({ bundle: path.join(bundle, 'notre.mjs'), home, cwd: outside, env: {} }), ({ child }) =>
            child.kill().pipe(Effect.ignore),
          )
          const browser = yield* Effect.acquireRelease(
            Effect.promise(() => chromium.launch()),
            instance => Effect.promise(() => instance.close()),
          )
          const page = yield* Effect.promise(() => browser.newPage({ viewport: { width: 1280, height: 800 } }))
          const link = yield* mintOwnerLink({ url: serve.url, home })
          yield* Effect.promise(() => page.goto(link))
          yield* Effect.promise(() => composer(page).waitFor({ state: 'visible', timeout: 0 }))

          const sockets: Array<string> = []
          // The session watch's own read, on whichever connection the page holds: it must not cost a socket.
          const checked = yield* Deferred.make<void>()
          let checks = 0
          page.on('websocket', socket => {
            sockets.push(socket.url())
            socket.on('framesent', frame => {
              const text = String(frame.payload)
              if (!text.includes('"operation":"threads.list"') || !text.includes('{"limit":1}')) return
              checks += 1
              if (checks === 2) Deferred.doneUnsafe(checked, Effect.void)
            })
          })
          yield* Effect.promise(() => page.reload())
          yield* Effect.promise(() => composer(page).waitFor({ state: 'visible', timeout: 0 }))
          assert.strictEqual(sockets.length, 1, `one connection before the composer, got ${sockets.length}: ${sockets.join(', ')}`)
          // Two of its intervals pass on that same connection and no second socket opens (it used to open one per check,
          // about every 5 s for as long as the page stayed open).
          const twoChecks = yield* Deferred.await(checked).pipe(Effect.timeoutOption('30 seconds'))
          assert.isTrue(Option.isSome(twoChecks), "the session watch checked twice on the page's connection")
          assert.strictEqual(sockets.length, 1, `the page holds its one connection, got ${sockets.length}: ${sockets.join(', ')}`)

          // The owner ends this browser's session from another client: the next load cannot enter the app.
          const stored = yield* Schema.decodeUnknownEffect(Stored)(
            yield* Effect.promise(() => page.evaluate(() => globalThis.localStorage.getItem('notrecode.session'))),
          )
          const owner = (yield* fs.readFileString(path.join(home, 'secrets', 'SERVER_OWNER'))).trim()
          const revoked = yield* Effect.promise(() =>
            fetch(`${serve.url}/invoke/web.revoke`, {
              method: 'POST',
              headers: { authorization: `Bearer ${owner}`, 'content-type': 'application/json' },
              body: JSON.stringify({ id: stored.sessionId, confirm: true }),
            }),
          )
          assert.strictEqual(revoked.status, 200, 'web.revoke ends the session')
          yield* Effect.promise(() => page.reload())
          yield* Effect.promise(() => page.locator('#login').waitFor({ state: 'visible', timeout: 0 }))
          const words = yield* Effect.promise(() => page.locator('#login').innerText())
          assert.include(words, 'no longer accepts this session', 'the sign-in screen says why')
          const kept = yield* Effect.promise(() => page.evaluate(() => globalThis.localStorage.getItem('notrecode.session')))
          assert.isNull(kept, 'the dead session is forgotten')
        }).pipe(Effect.scoped),
      // Builds the CLI bundle with the web UI inside (shared across the system run), boots a real `notre serve` and a
      // browser; cross-process on a possibly loaded machine.
      180_000,
    )
  })
})
