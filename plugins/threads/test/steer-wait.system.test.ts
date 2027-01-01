import { assert, describe, it } from '@effect/vitest'
import type { Page, WebSocketRoute } from '@playwright/test'
import { Console, Effect, FileSystem, Path } from 'effect'
import { fill, openSession, platform, press, seeGone, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * A queued steering message says what it waits for, and one press beside it takes it now (owner 2026-12-22: a steer sat
 * "queued for the next step" for an hour beside a command, and the page said nothing about either). Two turns in the real
 * app at 1280 and 390 px: one parked on an approval, whose steer's line reads `Waiting for your approval` at once, and one
 * in a command held open by a gate file, whose steer's line says which command it waits for and for how long once the
 * call has run a while. The press beside each line is the one press, at least 44 px high on a phone, and the speaker's own
 * row stays where it is while the clock moves under it.
 *
 * Then Send now against a server that answers late (owner 2026-12-23): the row says "Sending…" by the next frame, says why
 * once the answer is late, and takes its press back with the reason when the turn refuses, on one line that never moves.
 *
 * `NOTRECODE_SCREENSHOTS=1` writes `plugins/threads/artifacts/steer-wait/{approval,command,sending,slow,refused}-{desktop,phone}.png`.
 */

const artifacts = `${import.meta.dirname}/../artifacts`

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

/** What the wait line says, which call it names, and where the bubble holding it sits. */
interface WaitReading {
  readonly words: string
  readonly state: string | null
  readonly top: number
}

const readWait = (page: Page) =>
  Effect.promise(() =>
    page.evaluate((): WaitReading => {
      const wait = document.querySelector<HTMLElement>('[data-part="steer-detail"]')
      const row = wait?.closest<HTMLElement>('[data-turn="user"]') ?? null
      return {
        words: (wait?.textContent ?? '').trim(),
        state: wait?.getAttribute('data-wait') ?? null,
        top: row === null ? Number.NaN : Math.round(row.getBoundingClientRect().top),
      }
    }),
  )

/** The press beside the wait line, and how much of the page above and below it still presses it: a finger needs 44 px. */
const readPress = (page: Page) =>
  Effect.promise(async () => {
    const button = page.locator('[data-part="steer-send-now"]').first()
    const geometry = await button.evaluate(node => {
      const box = node.getBoundingClientRect()
      const line = node.closest('[data-part="steer-status"]')?.getBoundingClientRect()
      const x = box.left + box.width / 2
      const hits = (y: number) => node.contains(document.elementFromPoint(x, y))
      let top = Math.round(box.top) + 1
      let bottom = Math.round(box.bottom) - 1
      while (hits(top - 1)) top -= 1
      while (hits(bottom + 1)) bottom += 1
      return {
        height: bottom - top + 1,
        drawn: box.height,
        fits: line !== undefined && box.top >= line.top && box.bottom <= line.bottom && box.left >= line.left && box.right <= line.right,
      }
    })
    assert.isAtLeast(geometry.drawn, 28, 'Send now is at least 28 px high')
    assert.isTrue(geometry.fits, 'Send now stays inside the wait line')
    return { count: await button.count(), height: geometry.height, label: await button.getAttribute('aria-label') }
  })

/** Where the line and the slot at its end sit: every state keeps both. */
const readLine = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const line = document.querySelector<HTMLElement>('[data-part="steer-status"]')
      const slot = line?.lastElementChild ?? null
      const box = line?.getBoundingClientRect()
      return {
        words: (line?.textContent ?? '').trim(),
        width: Math.ceil(box?.width ?? 0),
        cut: Array.from(line?.querySelectorAll('[data-part="steer-detail"]') ?? []).some(node => node.scrollWidth > node.clientWidth),
        place: [box?.top, box?.height, slot?.getBoundingClientRect().right, line?.querySelector('[data-part="steer-detail"]')?.getBoundingClientRect().top].map(
          edge => Math.round(edge ?? Number.NaN),
        ),
      }
    }),
  )

/** Presses Send now twice in one go and reads the row at the next frame, with the time that took. */
const pressAndRead = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(
      () =>
        new Promise<{ readonly word: string; readonly presses: number; readonly millis: number }>(resolve => {
          const button = document.querySelector<HTMLElement>('[data-part="steer-send-now"]')
          const from = performance.now()
          button?.click()
          button?.click()
          requestAnimationFrame(() =>
            requestAnimationFrame(() =>
              resolve({
                word: document.querySelector('[data-part="steer-word"]')?.textContent ?? '',
                presses: document.querySelectorAll('[data-part="steer-send-now"]').length,
                millis: Math.round(performance.now() - from),
              }),
            ),
          )
        }),
    ),
  )

/** A server that answers late: Send now's call is held on the page's socket until `release`. */
interface LateServer {
  readonly held: Array<() => void>
}
const answerLate = (page: Page, late: LateServer) =>
  Effect.promise(() =>
    page.routeWebSocket(
      () => true,
      (ws: WebSocketRoute) => {
        const server = ws.connectToServer()
        if (ws.protocols().includes('vite-hmr')) return
        ws.onMessage(message => {
          if (String(message).includes('"operation":"agent.steer.deliver"')) late.held.push(() => server.send(message))
          else server.send(message)
        })
        server.onMessage(message => ws.send(message))
      },
    ),
  )

/** Waits for the wait line's own words to move on, as they do when its clock ticks (no fixed sleep). */
const seeWaitMove = (page: Page, from: string) =>
  Effect.promise(() =>
    page.waitForFunction(previous => (document.querySelector('[data-part="steer-detail"]')?.textContent ?? '').trim() !== previous, from, { timeout: 20_000 }),
  )

/** The thread the page shows, by its address. */
const threadOf = (page: Page) =>
  Effect.promise(() => page.waitForURL(url => url.searchParams.has('thread'), { timeout: 10_000 })).pipe(
    Effect.map(() => new URL(page.url()).searchParams.get('thread') ?? ''),
  )

describe('web: a queued steer says what it waits for', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'names the approval a turn is parked on, names the command a turn is in with its clock, and keeps one press of 44 px',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const fs = yield* FileSystem.FileSystem
          const project = path.resolve(import.meta.dirname, '..')
          const gates = yield* fs.makeTempDirectoryScoped({ prefix: 'steer-wait-' })
          // The command holds until the test writes this file, so a turn can sit in it as long as the reading needs.
          const gate = (viewport: Viewport) => path.join(gates, `${viewport.name}.gate`)
          const script = JSON.stringify(
            viewports.flatMap(viewport => [
              {
                match: `Parked on ${viewport.name}`,
                text: ['Waiting for you.'],
                toolCalls: [{ name: 'demo_write', params: { text: `${viewport.name} note` } }],
              },
              { match: `Parked on ${viewport.name}`, text: ['Wrote it.'] },
              {
                match: `Long on ${viewport.name}`,
                toolCalls: [
                  {
                    id: `${viewport.name}-command`,
                    name: 'shell_run',
                    params: { command: `while [ ! -e ${gate(viewport)} ] && [ -d ${gates} ]; do sleep 0.05; done` },
                  },
                ],
              },
              { match: `Long on ${viewport.name}`, text: ['The command finished.'] },
            ]),
          )
          yield* fs.makeDirectory(path.join(artifacts, 'steer-wait'), { recursive: true })
          const { invoke, open, paths, pageErrors } = yield* openSession(script, { artifacts, devArgs: ['--project', project] })
          // The demo tool's `ask` guard is the approval card; the turn's command is the one this app's shell runs.
          yield* invoke('config.set', { key: 'agent-loop.agents', value: [{ id: 'default', tools: ['demo.write', 'shell.run'] }] })
          // A command that may leave its turn goes on in the background 2 s after a person's message: nothing would wait here.
          yield* invoke('config.set', { key: 'tools.shellDetachAfterMs', value: 0 })

          // Both commands start first: their lines appear 10 s into the call, while the parked turns are read.
          const held = yield* Effect.forEach(viewports, viewport =>
            Effect.gen(function* () {
              // A turn in a command: the approval of `shell.run` first, then the command holds until the gate opens.
              const running = yield* open(viewport)
              const late: LateServer = { held: [] }
              yield* answerLate(running, late)
              yield* Effect.promise(() => running.reload())
              yield* seeVisible(running, '#message-draft', 30_000)
              yield* fill(running, '#message-draft', `Long on ${viewport.name}`)
              yield* press(running, '#message-draft', 'Enter')
              yield* seeVisible(running, '#approval', 30_000)
              // The approval answered, the command runs: its row is the group's own, with no head of its own to read.
              yield* Effect.promise(() => running.getByRole('button', { name: 'Allow once', exact: true }).click())
              yield* seeGone(running, '#approval')
              // For the turn's next step, as `notre` or another client of this person sends it: Alt+Enter would end the command.
              const thread = yield* threadOf(running)
              yield* invoke('agent.queue.add', { threadId: thread, text: 'Take it while the command runs' })
              yield* invoke('agent.queue.sendAll', { threadId: thread })

              return { viewport, running, late }
            }),
          )

          for (const viewport of viewports) {
            // A turn parked on a person: the steer beside it says so at once, with nothing to count.
            const parked = yield* open(viewport)
            yield* fill(parked, '#message-draft', `Parked on ${viewport.name}`)
            yield* press(parked, '#message-draft', 'Enter')
            yield* seeVisible(parked, '#approval', 30_000)
            yield* fill(parked, '#message-draft', 'Take the note while you wait')
            // Alt+Enter steers the running turn instead of queueing a message for after it.
            yield* press(parked, '#message-draft', 'Alt+Enter')
            yield* seeVisible(parked, '[data-part="steer-detail"][data-wait="approval"]', 20_000)
            const waiting = yield* readWait(parked)
            yield* Console.log(`steer-wait parked ${viewport.name}: ${waiting.words}`)
            assert.strictEqual(waiting.words, 'Waiting for your approval', 'a turn parked on a person says which person it waits for')
            const approvalPress = yield* readPress(parked)
            assert.strictEqual(approvalPress.count, 1, 'one press beside the wait line')
            assert.match(approvalPress.label ?? '', /^Send now: the agent reads this message/u, 'the press says what it does')
            if (viewport.touch === true)
              assert.isAtLeast(approvalPress.height, 44, `the press keeps a 44 px target on a phone (${String(approvalPress.height)} px)`)
            yield* paths.shoot(parked, `steer-wait/approval-${viewport.name}.png`)
            // The approval answers: the turn goes on and reads the message it was waiting for.
            yield* Effect.promise(() => parked.getByRole('button', { name: 'Allow once', exact: true }).click())
            yield* seeVisible(parked, '#messages [data-turn="agent"]:has-text("Wrote it.")', 30_000)
            yield* Effect.promise(() => parked.close())
          }

          for (const { viewport, running, late } of held) {
            // The line appears once the call has run a while (10 s), and its clock moves after that.
            yield* seeVisible(running, '[data-part="steer-detail"][data-wait="running"]', 40_000)
            const inCommand = yield* readWait(running)
            yield* Console.log(`steer-wait command ${viewport.name}: ${inCommand.words}`)
            assert.isTrue(inCommand.words.startsWith('Waiting for: a shell script, '), `the line names the command, never its raw line (${inCommand.words})`)
            assert.match(inCommand.words, /, \d+s$/u, 'and how long it has run')
            const commandPress = yield* readPress(running)
            assert.strictEqual(commandPress.count, 1, 'one press beside the line')
            if (viewport.touch === true)
              assert.isAtLeast(commandPress.height, 44, `the press keeps a 44 px target on a phone (${String(commandPress.height)} px)`)
            yield* paths.shoot(running, `steer-wait/command-${viewport.name}.png`)
            // The row the message is on stays where it is while the clock under it moves: the words change, the layout not.
            yield* seeWaitMove(running, inCommand.words)
            const ticked = yield* readWait(running)
            yield* Console.log(`steer-wait command ${viewport.name}: ${ticked.words}`)
            assert.notStrictEqual(ticked.words, inCommand.words, 'the clock moved on')
            assert.isAtMost(
              Math.abs(ticked.top - inCommand.top),
              1,
              `the bubble holds its place while its clock ticks (${String(inCommand.top)} → ${String(ticked.top)})`,
            )
            const waitingLine = yield* readLine(running)
            yield* Effect.promise(() => running.mouse.move(0, 0))
            const pressed = yield* pressAndRead(running)
            yield* Console.log(`steer-wait press ${viewport.name}: "${pressed.word}" after ${String(pressed.millis)} ms`)
            assert.deepStrictEqual([pressed.word, pressed.presses], ['Sending…', 0], 'the press is answered by the next frame, and is gone')
            const sendingLine = yield* readLine(running)
            assert.strictEqual(sendingLine.words, 'Not waiting for: a shell scriptSending…')
            assert.isFalse(sendingLine.cut, 'the whole reason reads without a hover')
            assert.deepStrictEqual(sendingLine.place, waitingLine.place, 'the line and its end stay where they were')
            yield* paths.shoot(running, `steer-wait/sending-${viewport.name}.png`)
            yield* seeVisible(running, '[data-part="steer-status"][data-taking="slow"]', 20_000)
            const slowLine = yield* readLine(running)
            yield* Console.log(`steer-wait slow ${viewport.name}: ${String(slowLine.width)} px wide`)
            assert.strictEqual(slowLine.words, 'Waiting for the server.Sending…')
            assert.isFalse(slowLine.cut, 'the whole reason reads without a hover')
            assert.deepStrictEqual(slowLine.place, waitingLine.place)
            yield* paths.shoot(running, `steer-wait/slow-${viewport.name}.png`)
            assert.strictEqual(late.held.length, 1, 'two presses sent one call')
            for (const release of late.held) release()
            yield* seeVisible(running, '[data-part="steer-detail"][data-tone="refused"]', 20_000)
            const refusedLine = yield* readLine(running)
            yield* Console.log(`steer-wait refused ${viewport.name}: ${String(refusedLine.width)} px wide`)
            assert.strictEqual(refusedLine.words, 'It waits for the turn’s end.Send now')
            assert.isFalse(refusedLine.cut, 'the whole reason reads without a hover')
            assert.deepStrictEqual(refusedLine.place, waitingLine.place)
            yield* paths.shoot(running, `steer-wait/refused-${viewport.name}.png`)
            // The command ends and the turn reads the message it waited with: one message, no copy.
            yield* fs.writeFileString(gate(viewport), '')
            yield* seeVisible(running, '#messages [data-turn="agent"]:has-text("The command finished.")', 40_000)
            assert.strictEqual(
              yield* Effect.promise(() => running.locator('#messages [data-turn="user"]:has-text("Take it while the command runs")').count()),
              1,
              'the steer is one message, posted once',
            )
            yield* Effect.promise(() => running.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Justified: one dev server and Chromium, then four pages — two parked turns and two held commands across two widths.
      240_000,
    )
  })
})
