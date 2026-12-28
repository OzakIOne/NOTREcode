import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@notrecode/kernel-test/child'
import type { Page, WebSocketRoute } from '@playwright/test'
import { Effect, Fiber, FileSystem, Path, Schema } from 'effect'
import { notreCli, platform, seeAttached, seeVisible, type Viewport } from '@notrecode/web-testing'
import { liveTimeout } from '@notrecode/web-testing/live'
import { openLiveSession } from './fixtures/live-app.ts'

/**
 * Item 4 of the web reliability pass: after a reconnect, does a message another tab sent while this tab's socket was
 * down ever show? The transport resubscribes an open stream from the last cursor it received
 * (`packages/transport/src/client.ts`) and `messages.watch` answers every message after that cursor, so the gap must
 * close by itself. This drives it end to end: one tab whose socket the test cuts, and a post during the gap through the operation another tab's composer sends with.
 */
const desktop: Viewport = { name: 'desktop-light', width: 1280, height: 800, colorScheme: 'light' }

const ready = (page: Page) => Effect.promise(() => page.locator('#thread-view [data-wb-root]:not([data-wb-loading])').waitFor({ timeout: 30_000 }))

/** The page's own socket, proxied so the test can cut it. */
interface Link {
  down: boolean
  client: WebSocketRoute | undefined
}

const link: Link = { down: false, client: undefined }

const routesSockets = (page: Page) =>
  Effect.promise(() =>
    page.routeWebSocket(
      () => true,
      ws => {
        if (ws.protocols().includes('vite-hmr')) {
          ws.connectToServer()
          return
        }
        if (link.down) {
          void ws.close({ code: 1011, reason: 'the network is down' })
          return
        }
        link.client = ws
        const server = ws.connectToServer()
        ws.onMessage(message => server.send(message))
        server.onMessage(message => ws.send(message))
      },
    ),
  )

const sendFrom = (page: Page, text: string) =>
  Effect.promise(async () => {
    await page.locator('#message-draft').fill(text)
    await page.locator('#message-draft').press('Enter')
  })

const conversation = (page: Page) => page.getByRole('log', { name: 'Messages' })
/** The drawn bubble, not a collapsed turn rail's copy of the same words. */
const said = (page: Page, text: string) => conversation(page).getByText(text, { exact: true }).filter({ visible: true })
const seeText = (page: Page, text: string, timeout = 30_000) => Effect.promise(() => said(page, text).first().waitFor({ timeout }))

describe('what happened while this tab was offline', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a message sent meanwhile shows after the reconnect, with no failure row and no replay of what was already drawn',
      () =>
        Effect.gen(function* () {
          const session = yield* openLiveSession(JSON.stringify([{ text: ['First reply'] }, { text: ['Second reply'] }]))
          const page = yield* session.open(desktop)
          yield* routesSockets(page)
          yield* Effect.promise(() => page.reload())
          yield* ready(page)
          yield* sendFrom(page, 'First message')
          yield* seeText(page, 'First reply')
          const thread = new URL(page.url()).searchParams.get('thread') ?? ''
          const meta = (name: string) => Effect.promise(async () => (await page.locator(`meta[name="${name}"]`).getAttribute('content')) ?? '')
          const [server, token] = [yield* meta('notrecode-server'), yield* meta('notrecode-token')]

          // This tab's socket drops; another one posts while it is down.
          link.down = true
          yield* Effect.promise(async () => link.client?.close({ code: 1011, reason: 'the network is down' }))
          yield* seeVisible(page, '#connection-notice[data-status="reconnecting"]', 15_000)
          yield* invokeOperation({ server, token, operation: 'messages.send', input: { thread, parts: [{ _tag: 'Text', text: 'Sent while offline' }] } })
          yield* invokeOperation({ server, token, operation: 'agent.run', input: { threadId: thread, wait: true } })

          const { id } = yield* invokeOperation({ server, token, operation: 'threads.create', input: { title: 'Created while offline' } }).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({ id: Schema.String })))),
          )
          yield* invokeOperation({ server, token, operation: 'messages.send', input: { thread: id, parts: [{ _tag: 'Text', text: 'about it' }] } })

          link.down = false
          yield* seeAttached(page, '#connection[data-status="connected"]')
          yield* seeText(page, 'Second reply', 25_000)
          // The live reply is drawn before the stored messages are read again: what was drawn before the drop stays above it.
          const order = yield* Effect.promise(() => conversation(page).innerText())
          assert.isAtLeast(order.indexOf('First reply'), 0, `the reply drawn before the drop is still there: ${order}`)
          assert.isBelow(order.indexOf('First message'), order.indexOf('First reply'), `the message is above its reply: ${order}`)
          assert.isBelow(order.indexOf('First reply'), order.indexOf('Second reply'), `the newest reply comes last: ${order}`)
          // The one sent meanwhile comes with the stored messages.
          yield* seeText(page, 'Sent while offline', 25_000)
          // So does the thread another tab created meanwhile.
          yield* Effect.promise(() => page.getByText('Created while offline', { exact: true }).first().waitFor({ timeout: 25_000 }))
          // The message drawn before the drop stays exactly once, and nothing is drawn as a failure.
          for (const text of ['First reply', 'Sent while offline', 'Second reply'])
            assert.strictEqual(yield* Effect.promise(() => said(page, text).count()), 1, text)
          assert.strictEqual(
            yield* Effect.promise(() => page.getByText(/could not be read|was not saved/i).count()),
            0,
            'no read of the drop is drawn as a failure',
          )
          assert.deepStrictEqual(session.pageErrors, [], 'no page errors')
          yield* Effect.promise(() => page.close())
        }).pipe(Effect.scoped),
      liveTimeout,
    )

    it.effect(
      'a turn that ended or started, a thread marked done and the questions waiting show as they are, without a reload',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const gates = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-reconnect-status-' })
          const open = (gate: string) => fs.writeFileString(path.join(gates, gate), '')
          // Both turns end whatever the test does, so no command outlives it.
          yield* Effect.addFinalizer(() => Effect.ignore(Effect.all([open('ends'), open('starts')])))
          // Without a project the page's server turns the shell off, the command never runs and the turn ends at once.
          const project = path.join(gates, 'project')
          yield* fs.makeDirectory(project)
          /** A turn that works until its gate opens; its command leaves a file when it saw the gate. */
          const held = (gate: string) => [
            {
              match: gate,
              toolCalls: [
                {
                  id: gate,
                  name: 'shell_run',
                  params: {
                    command: `while [ ! -e ${path.join(gates, gate)} ] && [ -d ${gates} ]; do sleep 0.05; done; : > ${path.join(gates, `${gate}.held`)}`,
                  },
                },
              ],
            },
            { match: gate, text: ['Done.'] },
          ]
          link.down = false
          const session = yield* openLiveSession(JSON.stringify([...held('ends'), ...held('starts'), { match: 'answered', text: ['Noted.'] }]), {
            devArgs: ['--project', project],
            env: { NOTRECODE_WEB_OWNER: '1' },
          })
          for (const args of [
            ['config', 'set', 'agent-loop.agents', JSON.stringify([{ id: 'default', tools: ['shell.run'] }])],
            ['config', 'set', 'approvals.mode', 'full-access'],
            ['config', 'set', 'tools.shellDetachAfterMs', '0'],
          ])
            yield* notreCli(session.home, args)
          const page = yield* session.open(desktop)
          yield* routesSockets(page)
          yield* Effect.promise(() => page.reload())
          yield* ready(page)
          const meta = (name: string) => Effect.promise(async () => (await page.locator(`meta[name="${name}"]`).getAttribute('content')) ?? '')
          const [server, token] = [yield* meta('notrecode-server'), yield* meta('notrecode-token')]
          const call = (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
          const thread = (text: string) =>
            Effect.gen(function* () {
              const { id } = yield* call('threads.create', { title: `Thread ${text}` }).pipe(
                Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({ id: Schema.String })))),
              )
              yield* call('messages.send', { thread: id, parts: [{ _tag: 'Text', text }] })

              return id
            })
          const ask = (threadId: string, question: string) =>
            call('questions.ask', { threadId, wait: false, questions: [{ question, options: [{ label: 'Yes' }, { label: 'No' }] }] })
          const mark = (id: string, states: ReadonlyArray<string>) =>
            page.locator(states.map(state => `#threads [data-thread="${id}"] [data-state="${state}"]`).join(', ')).first()
          const working = (id: string) => mark(id, ['running', 'working'])
          const waiting = (count: number) =>
            page
              .locator('[data-badge="open-notifications"]')
              .filter({ hasText: new RegExp(`^${count}$`), visible: true })
              .first()
          const shows = (locator: ReturnType<typeof mark>) => Effect.promise(() => locator.waitFor({ timeout: 30_000 }))

          const [ends, starts, finished] = [yield* thread('ends'), yield* thread('starts'), yield* thread('finished')]
          // The questions wait in threads of their own: the bell counts one row per thread, and an answer wakes its agent.
          const [answered, asked, askedToo] = [yield* thread('answered'), yield* thread('asked'), yield* thread('asked too')]
          yield* ask(answered, 'Answered while offline?')
          const Questions = Schema.fromJsonString(Schema.Array(Schema.Struct({ id: Schema.String })))
          const [first] = yield* call('questions.list', { status: 'open' }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Questions)))
          const ending = yield* call('agent.run', { threadId: ends, wait: true }).pipe(Effect.forkScoped)
          yield* shows(working(ends))
          yield* shows(waiting(1))
          assert.strictEqual(yield* Effect.promise(() => working(starts).count()), 0, 'the second turn has not started')
          let loads = 0
          page.on('load', () => (loads += 1))

          link.down = true
          yield* Effect.promise(async () => link.client?.close({ code: 1011, reason: 'the network is down' }))
          yield* seeVisible(page, '#connection-notice[data-status="reconnecting"]', 15_000)
          yield* open('ends')
          yield* Fiber.join(ending)
          assert.isTrue(yield* fs.exists(path.join(gates, 'ends.held')), 'the first turn worked until the page was cut off')
          yield* call('agent.run', { threadId: starts, wait: false })
          yield* call('threads.mark', { thread: finished, done: true })
          yield* call('questions.answer', { id: first?.id ?? '', selected: ['Yes'] })
          yield* ask(asked, 'Asked while offline?')
          yield* ask(askedToo, 'Asked while offline too?')
          assert.strictEqual(yield* Effect.promise(() => working(ends).count()), 1, 'the page was cut off: it still shows the turn it last knew')

          link.down = false
          yield* seeAttached(page, '#connection[data-status="connected"]')
          yield* shows(working(starts))
          yield* Effect.promise(() => working(ends).waitFor({ state: 'detached', timeout: 30_000 }))
          yield* shows(mark(finished, ['done']))
          yield* shows(waiting(2))
          assert.strictEqual(loads, 0, 'the page did not reload')
          assert.deepStrictEqual(session.pageErrors, [], 'no page errors')
          yield* Effect.promise(() => page.close())
        }).pipe(Effect.scoped),
      liveTimeout,
    )
  })
})
