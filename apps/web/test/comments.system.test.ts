import { assert, describe, it } from '@effect/vitest'
import * as NodeSocketServer from '@effect/platform-node/NodeSocketServer'
import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { Effect, FileSystem, Option, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { platform, type Viewport } from './dev-session.ts'
import { servedBundle } from './served-app.ts'

/**
 * Multiplayer M7 on the real app (plans/work/multiplayer.md): people's comments on a message, between two browsers. One
 * real `mao serve`; the owner (Sam) at 1280 px and a commenter invitation (Lee) at 390 px on one thread. Lee comments on
 * Sam's message with `@Sam`; Sam's message shows the open comment without hover, his inbox lists the mention, he resolves
 * the discussion, and Lee's sheet reads "Resolved by Sam". Lee never gets a composer: a commenter does not send to the agent.
 * `NOTRECODE_SCREENSHOTS=1` writes `apps/web/artifacts/comments/{phone-01-commented,desktop-01-mention,desktop-02-resolved,phone-02-resolved}.png`.
 */

const screenshots = globalThis.process?.env.NOTRECODE_SCREENSHOTS === '1'

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

/** The page is signed in and live; a miss says what the page drew instead. */
const connected = (page: Page) =>
  Effect.promise(() =>
    page
      .locator('#connection[data-status="connected"]')
      .waitFor({ state: 'attached', timeout: 60_000 })
      .catch(async (cause: unknown) => {
        const drew = await page
          .locator('body')
          .innerText({ timeout: 1_000 })
          .catch(() => 'unreadable')
        throw new Error(
          `waiting for a connected page: ${cause instanceof Error ? cause.message.split('\n')[0] : String(cause)} — page drew: ${drew.slice(0, 600)}`,
        )
      }),
  )

/** The invitation link must name the address `mao serve` answers on, and `invites.create` refuses a loopback origin. */
const tailnetHost = 'mates.tail1234.ts.net'
const browserArgs = [`--host-resolver-rules=MAP ${tailnetHost} 127.0.0.1`] as const

const reservePort: Effect.Effect<number> = Effect.scoped(
  NodeSocketServer.make({ host: '127.0.0.1', port: 0 }).pipe(Effect.map(server => (server.address._tag === 'InetAddressV4' ? server.address.port : 0))),
).pipe(Effect.orDie)

/** `mao serve` from the run's shared bundle (`served-app.ts`); stdout carries its address, stderr is kept for a refusal. */
const startServe = (options: { readonly bundle: string; readonly home: string; readonly outside: string; readonly env: Readonly<Record<string, string>> }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const child = yield* spawner.spawn(
      ChildProcess.make(globalThis.process.execPath, [options.bundle, 'serve'], {
        cwd: options.outside,
        env: {
          ...options.env,
          PATH: globalThis.process.env['PATH'] ?? '',
          HOME: options.home,
          NOTRECODE_HOME: options.home,
          NOTRECODE_PROJECT: options.outside,
          NOTRECODE_OPEN: '0',
        },
        extendEnv: false,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      }),
    )
    const said: Array<string> = []
    yield* child.stderr.pipe(
      Stream.decodeText,
      Stream.runForEach(text => Effect.sync(() => said.push(text))),
      Effect.forkScoped,
    )
    const line = yield* child.stdout.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.filter(candidate => candidate.startsWith('http://')),
      Stream.runHead,
    )
    if (Option.isNone(line))
      return yield* Effect.die(new Error(`mao serve exited ${yield* child.exitCode} before printing its address: ${said.join('').slice(-1500)}`))
    return { child, url: line.value }
  })

/** One call on the server's HTTP channel as the owner's token: the fixture is prepared without a browser. */
const callOk = (options: { readonly url: string; readonly token: string; readonly operation: string; readonly body: typeof Schema.Json.Type }) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise(() =>
      fetch(`${options.url}/invoke/${options.operation}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${options.token}`, 'content-type': 'application/json' },
        body: JSON.stringify(options.body),
      }),
    )
    const body = yield* Effect.tryPromise(() => response.text())
    if (response.status !== 200) return yield* Effect.die(new Error(`${options.operation} answered ${response.status}: ${body}`))
    return body
  })

const Created = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))
const MintedLink = Schema.fromJsonString(Schema.Struct({ link: Schema.String }))
const Inbox = Schema.fromJsonString(
  Schema.Struct({ items: Schema.Array(Schema.Struct({ kind: Schema.String, title: Schema.String, thread: Schema.NullOr(Schema.String) })) }),
)

const openThread = (page: Page, viewport: Viewport, title: string, threadId: string) =>
  Effect.promise(async () => {
    if (viewport.touch === true) await page.locator('[data-wb-switch]', { hasText: /^Threads$/u }).click()
    const row = page.locator('#threads li[data-thread]', { hasText: title })
    await row.waitFor({ state: 'attached', timeout: 30_000 })
    await row.locator('button').first().click()
    await page.locator(`[data-thread-panel="${threadId}"]`).waitFor({ state: 'attached', timeout: 30_000 })
  })

describe('web: people’s comments on a message', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a commenter comments with @Sam on her phone; Sam reads the count and the mention, resolves, and she reads Resolved by Sam',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-comments-system-' })
          const serveHome = path.join(scratch, 'serve-home')
          const outside = path.join(scratch, 'outside')
          for (const directory of [serveHome, outside]) yield* fs.makeDirectory(directory, { recursive: true })
          const ownerToken = `owner-${crypto.randomUUID()}`
          const port = yield* reservePort
          yield* fs.writeFileString(
            path.join(serveHome, 'config.json'),
            `${JSON.stringify(
              {
                participant: { id: 'owner', kind: 'human' },
                server: {
                  host: '127.0.0.1',
                  port,
                  tokens: [{ token: 'secret:OWNER', participant: { id: 'owner', kind: 'human' } }],
                  expose: ['@default', '@ui', '@admin'],
                },
                plugins: {
                  builtin: {
                    'web-auth': { config: { publicUrl: `http://${tailnetHost}:${String(port)}` } },
                    inbox: { config: { directory: [{ id: 'owner', kind: 'human', name: 'Sam' }] } },
                  },
                },
              },
              null,
              2,
            )}\n`,
          )
          const serve = yield* Effect.acquireRelease(
            startServe({ bundle: path.join(yield* servedBundle, 'mao.mjs'), home: serveHome, outside, env: { NOTRECODE_SECRET_OWNER: ownerToken } }),
            ({ child }) => child.kill().pipe(Effect.ignore),
          )
          const owner = (operation: string, body: typeof Schema.Json.Type) => callOk({ url: serve.url, token: ownerToken, operation, body })

          yield* owner('participants.set', { name: 'Sam' })
          const title = 'Retries'
          const thread = Schema.decodeUnknownSync(Created)(yield* owner('threads.create', { title })).id
          yield* owner('messages.send', { thread, parts: [{ _tag: 'Text', text: 'Use a queue for the retries, capped at three.' }] })
          const invitation = Schema.decodeUnknownSync(MintedLink)(yield* owner('invites.create', { thread, target: 'person', name: 'Lee', role: 'commenter' }))

          const browser = yield* Effect.acquireRelease(
            Effect.promise(() => chromium.launch({ args: [...browserArgs] })),
            (instance: Browser) => Effect.promise(() => instance.close()),
          )
          const pageErrors: Array<string> = []
          const open = (viewport: Viewport, label: string) =>
            Effect.gen(function* () {
              const context: BrowserContext = yield* Effect.acquireRelease(
                Effect.promise(() =>
                  browser.newContext({
                    viewport: { width: viewport.width, height: viewport.height },
                    reducedMotion: 'reduce',
                    hasTouch: viewport.touch ?? false,
                    isMobile: viewport.touch ?? false,
                  }),
                ),
                (instance: BrowserContext) => Effect.promise(() => instance.close()),
              )
              const page = yield* Effect.promise(() => context.newPage())
              page.on('pageerror', error => pageErrors.push(`${label}: ${error.message}`))
              page.setDefaultTimeout(60_000)
              return page
            })
          const shoot = (page: Page, name: string) =>
            Effect.gen(function* () {
              if (!screenshots) return
              const directory = path.resolve(import.meta.dirname, '..', 'artifacts', 'comments')
              yield* fs.makeDirectory(directory, { recursive: true })
              yield* Effect.promise(() => page.screenshot({ path: path.join(directory, name), animations: 'disabled' }))
            })

          const sam = yield* open(desktop, 'sam desktop')
          const samLink = Schema.decodeUnknownSync(MintedLink)(yield* owner('web.login', {})).link
          yield* Effect.promise(() => sam.goto(samLink))
          yield* connected(sam)
          yield* openThread(sam, desktop, title, thread)

          const lee = yield* open(phone, 'lee phone')
          yield* Effect.promise(() => lee.goto(invitation.link))
          yield* connected(lee)
          yield* openThread(lee, phone, title, thread)

          // Lee, a commenter: no composer, and Comment beside the message's time (always shown on a phone).
          const leeComment = lee.locator('[data-comments="open"]').first()
          yield* Effect.promise(() => leeComment.waitFor({ state: 'visible', timeout: 30_000 }))
          assert.strictEqual(yield* Effect.promise(() => lee.locator('#message-draft').count()), 0, 'a commenter never gets the composer')
          assert.isAtLeast((yield* Effect.promise(() => leeComment.boundingBox()))?.height ?? 0, 44, 'Comment is a 44 px target on a phone')
          yield* Effect.promise(() => leeComment.click())
          const leeSheet = lee.locator('[data-comments="popover"]')
          yield* Effect.promise(() => leeSheet.waitFor({ state: 'visible' }))
          assert.include(yield* Effect.promise(() => leeSheet.locator('[data-comments-excerpt]').innerText()), 'Use a queue for the retries')
          yield* Effect.promise(() => lee.locator('[data-comments="field"]').fill('@Sam is a lock simpler here?'))
          yield* Effect.promise(() => lee.locator('[data-comments="field"]').press('Enter'))
          yield* Effect.promise(() =>
            leeSheet.locator('[data-comment-text]', { hasText: 'is a lock simpler here?' }).waitFor({ state: 'visible', timeout: 30_000 }),
          )
          // The sheet's entrance has settled before it is measured.
          yield* Effect.promise(() => leeSheet.evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished))))
          const sheetBox = yield* Effect.promise(() => leeSheet.boundingBox())
          assert.strictEqual(Math.round(sheetBox?.width ?? 0), phone.width, 'a sheet the phone’s width')
          yield* shoot(lee, 'phone-01-commented.png')

          // Sam: the open comment shows on his message without hover, and his inbox names Lee.
          const samCount = sam.locator('[data-comments="open"][data-open-count="1"]')
          yield* Effect.promise(() => samCount.waitFor({ state: 'visible', timeout: 30_000 }))
          const mention = 'Lee mentioned you in a comment'
          const inbox = Schema.decodeUnknownSync(Inbox)(yield* owner('inbox.list', { status: 'all' }))
          assert.deepInclude(
            inbox.items.map(item => ({ kind: item.kind, title: item.title, thread: item.thread })),
            { kind: 'mentioned', title: mention, thread },
            'the mention is in Sam’s inbox',
          )
          yield* Effect.promise(() => sam.locator('#open-notifications').click())
          yield* Effect.promise(() => sam.getByText(mention).first().waitFor({ state: 'visible', timeout: 30_000 }))
          yield* shoot(sam, 'desktop-01-mention.png')
          yield* Effect.promise(() => sam.keyboard.press('Escape'))

          // Sam resolves the discussion from the message's popover.
          yield* Effect.promise(() => samCount.click())
          const samPopover = sam.locator('[data-comments="popover"]')
          yield* Effect.promise(() => samPopover.waitFor({ state: 'visible' }))
          assert.include(
            yield* Effect.promise(() => samPopover.locator('[data-comment-author]').first().innerText()),
            'Lee',
            'the comment names Lee, never her id',
          )
          yield* Effect.promise(() => samPopover.locator('[data-discussion-resolve="resolve"]').click())
          yield* Effect.promise(() =>
            samPopover.locator('[data-discussion-resolved]', { hasText: 'Resolved by Sam' }).waitFor({ state: 'visible', timeout: 30_000 }),
          )
          yield* shoot(sam, 'desktop-02-resolved.png')

          // Lee's open sheet follows the same watch: resolved, and the count is gone from her message.
          yield* Effect.promise(() =>
            leeSheet.locator('[data-discussion-resolved]', { hasText: 'Resolved by Sam' }).waitFor({ state: 'visible', timeout: 30_000 }),
          )
          assert.strictEqual(yield* Effect.promise(() => lee.locator('[data-comments="open"][data-open-count]').count()), 0)
          yield* shoot(lee, 'phone-02-resolved.png')
          const overflow = yield* Effect.promise(() => lee.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
          assert.strictEqual(overflow, 0, 'the phone page does not scroll sideways')
          assert.deepStrictEqual(pageErrors, [], 'no page errors on either page')
        }).pipe(Effect.scoped),
      // A whole web build, a real `mao serve` and two Chromium contexts.
      240_000,
    )
  })
})
