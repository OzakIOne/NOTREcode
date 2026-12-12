/**
 * Cached thread switch, in the real web app: click a thread in the sidebar, measure from the click to the frame that
 * shows the thread's last message, in both directions (long thread, short thread).
 *
 *   node bench/perf-budgets-2026-11-25/thread-switch.ts [switches=6] [longThreadMessages=200]
 *
 * The budget is plans/03-harness.md "Performance budgets": cached thread switch (UI) < 50 ms, and plans/17 (W4) asks
 * for exactly this `bench/` script with a long thread. It seeds a scratch home in `/tmp` over the SDK (thread A with
 * `longThreadMessages` messages, thread B with a handful), starts the real `apps/web/src/dev.ts` entry on that home, and
 * drives Chromium through the app's own `#select-<threadId>` buttons with Playwright (the browser and helper the web
 * tests use). The first open of a thread is cold; reopening it is the cached switch the budget names. Both are reported.
 *
 * Three numbers per switch: `drawnMs` (the marker is in the DOM), `paintedMs` (the first frame after it, so that frame
 * carries the timeline) and `ms` (one frame later; kept for continuity with earlier runs). PASS/FAIL reads `paintedMs`:
 * the user sees the first painted frame, while `ms` adds a frame of pure scheduling on a click that lands at a frame
 * start. A switch that never draws fails after 10 s instead of hanging (the page's guard, not the script's).
 */
import { testOwnerEnv } from '@maocode/host'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Clock, Console, Effect, FileSystem, Option, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { connectLocal } from '../../packages/sdk/src/index.ts'

/** The one argument the row-click evaluate takes: which thread to open, and the text its last message carries. */
interface SwitchArgument {
  readonly threadId: string
  readonly marker: string
}
interface PageLike {
  readonly goto: (url: string) => Promise<void>
  readonly waitForSelector: (selector: string, options: { readonly state: 'attached'; readonly timeout: number }) => Promise<void>
  readonly evaluate: <A>(fn: (argument: SwitchArgument) => A, argument: SwitchArgument) => Promise<A>
  readonly close: () => Promise<void>
}
interface BrowserLike {
  readonly newPage: (options: { readonly viewport: { readonly width: number; readonly height: number } }) => Promise<PageLike>
  readonly close: () => Promise<void>
}
interface ChromiumModule {
  readonly chromium: { readonly launch: () => Promise<BrowserLike> }
}
interface SwitchOutcome {
  readonly ok: boolean
  readonly ms?: number
  /** The frame the timeline's last message was in the DOM at. */
  readonly drawnMs?: number
  /** The first frame after the DOM update: that frame carries the paint. */
  readonly paintedMs?: number
  readonly reason?: string
  readonly drawn?: number
}

const ordered = (values: ReadonlyArray<number>) => values.toSorted((left, right) => left - right)
const medianOf = (values: ReadonlyArray<number>) => {
  const sorted = ordered(values)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length === 0 ? Number.NaN : sorted.length % 2 === 0 ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2 : (sorted[middle] ?? Number.NaN)
}
const round = (value: number) => Math.round(value * 10) / 10

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const switches = Number(globalThis.process?.argv[2] ?? '6')
  const here = path.dirname(yield* path.fromFileUrl(new URL(import.meta.url)))
  const repo = path.resolve(here, '../..')
  const scratch = path.join('/tmp/mao-perf-budgets-2026-11-25', 'work', `thread-switch-${Date.now()}`)
  const home = path.join(scratch, 'home')
  yield* fs.makeDirectory(home, { recursive: true })
  yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(scratch, { recursive: true })))
  const longThreadMessages = Number(globalThis.process?.argv[3] ?? '200')

  // Seed over the SDK: two threads, one long enough that a full repaint matters (`plans/17` W4 asks for that).
  yield* Effect.promise(async () => {
    const maocode = connectLocal({ home, project: null })
    try {
      const long = await maocode.threads.create({ title: 'Switch bench: long thread' })
      for (let index = 1; index <= longThreadMessages; index++)
        await maocode.messages.send({ thread: long.id, parts: [{ _tag: 'Text', text: `long-${index} switch bench message` }] })
      const short = await maocode.threads.create({ title: 'Switch bench: short thread' })
      for (let index = 1; index <= 5; index++)
        await maocode.messages.send({ thread: short.id, parts: [{ _tag: 'Text', text: `short-${index} switch bench message` }] })
      return { long: long.id, short: short.id }
    } finally {
      await maocode.close()
    }
  }).pipe(
    Effect.flatMap(ids =>
      Effect.gen(function* () {
        // The dev entry owns the home's `config.json` (it writes the dev token); a config the SDK left would be refused.
        yield* Effect.ignore(fs.remove(path.join(home, 'config.json')))

        const started = yield* spawner.spawn(
          ChildProcess.make(process.execPath ?? 'node', [path.join(repo, 'apps/web/src/dev.ts'), '--port', '0', '--server-port', '0', '--home', home], {
            cwd: path.join(repo, 'apps/web'),
            env: { NOTRECODE_OPEN: '0', NODE_NO_WARNINGS: '1', ...(yield* testOwnerEnv) },
            extendEnv: true,
          }),
        )
        yield* Effect.addFinalizer(() => Effect.ignore(started.kill({ killSignal: 'SIGKILL' })))
        yield* Effect.forkScoped(Stream.runDrain(started.stderr))
        const readyLine = yield* started.stdout.pipe(
          Stream.decodeText(),
          Stream.splitLines,
          Stream.filter(line => line.startsWith('READY ')),
          Stream.runHead,
          Effect.timeoutOption('120 seconds'),
          Effect.map(Option.flatten),
        )
        if (readyLine._tag === 'None') return yield* Effect.die(new Error('the web dev server never printed READY'))
        // SAFETY: the dev entry prints exactly `READY {"url","wsUrl","home"}`, and the script only reads `url`.
        const ready = JSON.parse(readyLine.value.slice('READY '.length)) as { readonly url: string }

        const playwrightHref = import.meta.resolve('../../apps/web/node_modules/@playwright/test/index.mjs')
        // Dynamic import of the web tests' own Playwright build; the package has no root node_modules entry to resolve.
        // SAFETY: `playwrightHref` resolves the Playwright build the web tests use, whose only export this needs is `chromium`.
        const { chromium } = (yield* Effect.promise(() => import(playwrightHref))) as ChromiumModule
        const browser = yield* Effect.acquireRelease(
          Effect.promise(() => chromium.launch()),
          candidate => Effect.promise(() => candidate.close()),
        )
        const page = yield* Effect.acquireRelease(
          Effect.promise(() => browser.newPage({ viewport: { width: 1280, height: 800 } })),
          candidate => Effect.promise(() => candidate.close()),
        )
        yield* Effect.promise(() => page.goto(ready.url))
        const waitForApp = Effect.promise(async () => {
          await page.waitForSelector('#connection[data-status="connected"]', { state: 'attached', timeout: 120_000 })
          await page.waitForSelector(`#select-${ids.long}`, { state: 'attached', timeout: 120_000 })
        })
        yield* waitForApp

        /** Click the row, then resolve on the frame that draws the thread's last message. */
        const switchTo = (threadId: string, marker: string) =>
          Effect.promise(() =>
            page.evaluate(
              ({ threadId, marker }: { readonly threadId: string; readonly marker: string }) =>
                new Promise<SwitchOutcome>(resolve => {
                  const row = document.querySelector(`#select-${threadId}`)
                  if (!(row instanceof HTMLElement)) return resolve({ ok: false, reason: 'no thread row' })
                  const start = performance.now()
                  row.click()
                  const drawn = () => document.querySelectorAll('#messages > *').length
                  const observer = new MutationObserver(() => {
                    if (check()) observer.disconnect()
                  })
                  const deadline = setTimeout(() => {
                    observer.disconnect()
                    resolve({ ok: false, reason: '10 s without the last message' })
                  }, 10_000)
                  const check = () => {
                    const messages = document.querySelector('#messages')
                    if (messages === null || !messages.textContent?.includes(marker)) return false
                    const drawnMs = performance.now() - start
                    requestAnimationFrame(() => {
                      const paintedMs = performance.now() - start
                      requestAnimationFrame(() => {
                        clearTimeout(deadline)
                        resolve({ ok: true, ms: performance.now() - start, paintedMs, drawnMs, drawn: drawn() })
                      })
                    })
                    return true
                  }
                  if (check()) return
                  observer.observe(document.body, { childList: true, subtree: true, characterData: true })
                }),
              { threadId, marker },
            ),
          )

        /** A Vite dependency re-optimization or an HMR reload destroys the page mid-evaluate: reattach and retry once. */
        const robustSwitch = (threadId: string, marker: string) =>
          switchTo(threadId, marker).pipe(
            Effect.catchDefect(() => waitForApp.pipe(Effect.andThen(switchTo(threadId, marker)))),
            Effect.catchDefect(() => waitForApp.pipe(Effect.andThen(switchTo(threadId, marker)))),
          )

        const longMarker = `long-${longThreadMessages} switch bench message`
        const shortMarker = 'short-5 switch bench message'
        // A discarded warm-up: the first page load may still be followed by Vite's dependency-optimizer reload.
        yield* robustSwitch(ids.long, longMarker)
        const cold: Record<string, number> = {}
        const reopen: Array<{
          readonly thread: 'long' | 'short'
          readonly ms: number
          readonly paintedMs: number
          readonly drawnMs: number
          readonly drawn: number
        }> = []
        for (let index = 0; index < switches; index++) {
          for (const [thread, id, marker] of [
            ['long', ids.long, longMarker],
            ['short', ids.short, shortMarker],
          ] as const) {
            const outcome = yield* robustSwitch(id, marker)
            if (!outcome.ok) return yield* Effect.die(new Error(`${thread} switch failed: ${outcome.reason ?? 'unknown'}`))
            if (outcome.ms === undefined || outcome.paintedMs === undefined || outcome.drawnMs === undefined)
              return yield* Effect.die(new Error(`${thread} switch returned no duration`))
            if (index === 0) cold[thread] = round(outcome.ms)
            else reopen.push({ thread, ms: round(outcome.ms), paintedMs: round(outcome.paintedMs), drawnMs: round(outcome.drawnMs), drawn: outcome.drawn ?? 0 })
          }
        }
        const reopenMs = reopen.map(sample => sample.ms)
        const perThread = (thread: 'long' | 'short') => {
          const values = reopen.filter(sample => sample.thread === thread)
          const medianOfSamples = (pick: (sample: (typeof values)[number]) => number) => round(medianOf(values.map(pick)))
          return {
            medianMs: medianOfSamples(sample => sample.ms),
            paintedMedianMs: medianOfSamples(sample => sample.paintedMs),
            drawnMedianMs: medianOfSamples(sample => sample.drawnMs),
            minMs: round(ordered(values.map(sample => sample.ms))[0] ?? Number.NaN),
            maxMs: round(ordered(values.map(sample => sample.ms))[values.length - 1] ?? Number.NaN),
            /** `#messages` children at the last sample: the window's rows plus the "Show earlier messages" row. */
            drawnAtLastSwitch: values[values.length - 1]?.drawn ?? 0,
            samplesMs: values.map(sample => sample.ms),
          }
        }
        const byDirection = { toLong: perThread('long'), toShort: perThread('short') }
        const budgetMs = 50
        const withinBudget = { toLong: byDirection.toLong.paintedMedianMs < budgetMs, toShort: byDirection.toShort.paintedMedianMs < budgetMs }
        const record = {
          at: new Date(yield* Clock.currentTimeMillis).toISOString(),
          entry: 'cached thread switch (UI): click → the frame drawing the last message',
          longThreadMessages,
          switches,
          coldOpenMs: cold,
          reopenMedianMs: round(medianOf(reopenMs)),
          reopenMinMs: round(ordered(reopenMs)[0] ?? Number.NaN),
          reopenMaxMs: round(ordered(reopenMs)[reopenMs.length - 1] ?? Number.NaN),
          reopenSamplesMs: reopenMs,
          byDirection,
          budgetMs,
          withinBudget,
          uptime: yield* spawner.string(ChildProcess.make('/usr/bin/uptime', [])).pipe(Effect.map(text => text.trim())),
        }
        const line = JSON.stringify(record)
        yield* Console.log(line)
        const passed = withinBudget.toLong && withinBudget.toShort
        yield* Console.log(
          `thread switch: to long ${byDirection.toLong.paintedMedianMs} ms, to short ${byDirection.toShort.paintedMedianMs} ms (painted, budget ${budgetMs} ms; drawn ${byDirection.toLong.drawnMedianMs}/${byDirection.toShort.drawnMedianMs} ms): ${passed ? 'PASS' : 'FAIL'}`,
        )
        if (!passed) yield* Effect.sync(() => (globalThis.process.exitCode = 1))
        yield* fs.makeDirectory(path.join(here, 'results'), { recursive: true })
        yield* fs.writeFileString(path.join(here, 'results', 'thread-switch.jsonl'), `${line}\n`, { flag: 'a' })
      }),
    ),
  )
}).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

await Effect.runPromise(program)
