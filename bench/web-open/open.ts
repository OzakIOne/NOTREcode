/**
 * The web page on a long thread: how long the page takes to draw its first frame, how long opening a 5 000-message
 * thread takes, and what the tab's JS heap holds after scrolling that timeline for a while.
 *
 *   node bench/web-open/open.ts [messages=5000] [scrolls=200]
 *
 * Seeds a scratch home in `/tmp` over the SDK (one thread with `messages` messages, each an agent step with a paragraph,
 * a tool call and its result), starts the real `apps/web/src/dev.ts` entry on that home, and drives Chromium through the
 * page's own `#select-<threadId>` row with Playwright (the browser and helper the web tests use).
 *
 * Reported:
 *
 * - `firstRenderMs`: navigation start → the frame that first has the composer and the timeline in the DOM.
 * - `openMs` / `openPaintedMs`: click on the thread → its last message is in the DOM / the next painted frame.
 * - `heapBeforeMb` / `heapAfterMb`: `performance.memory.usedJSHeapSize` before and after `scrolls` wheel events over the
 *   timeline, so a timeline that keeps every row it drew shows up.
 * - `domRows`: the children `#messages` holds after the open — the view's window, not the whole history.
 * - `deriveMs` / `windowMs`: in this process, `timelineItems` over the same `messages` and the `windowItems` slice of them
 *   (the rows the thread view derives and then windows, once per render).
 *
 * JSON line, no timing assertion. The page, the timeline and the thread panel are measured here, not edited.
 */
import { testOwnerEnv } from '@maocode/host'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Option, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { connectLocal } from '../../packages/sdk/src/index.ts'
import type { Message } from '@maocode/threads/contracts'
import { timelineItems, windowItems } from '../../apps/web/src/web/timeline.ts'

interface PageLike {
  readonly goto: (url: string) => Promise<void>
  readonly waitForSelector: (selector: string, options: { readonly state: 'attached'; readonly timeout: number }) => Promise<void>
  readonly evaluate: <A>(fn: () => A) => Promise<A>
  readonly mouse: { readonly wheel: (deltaX: number, deltaY: number) => Promise<void> }
  readonly close: () => Promise<void>
}
interface BrowserLike {
  readonly newPage: (options: { readonly viewport: { readonly width: number; readonly height: number } }) => Promise<PageLike>
  readonly close: () => Promise<void>
}
interface ChromiumModule {
  readonly chromium: { readonly launch: () => Promise<BrowserLike> }
}
interface OpenOutcome {
  readonly ok: boolean
  readonly openMs?: number
  readonly openPaintedMs?: number
  readonly domRows?: number
  readonly reason?: string
}

const round = (value: number) => Math.round(value * 10) / 10

/** Median milliseconds of `run` over `rounds` calls, after two discarded warm-ups. */
const perCall = (run: () => void, rounds = 7) => {
  run()
  run()
  const samples: Array<number> = []
  for (let round = 0; round < rounds; round++) {
    const started = performance.now()
    run()
    samples.push(performance.now() - started)
  }
  const sorted = samples.toSorted((left, right) => left - right)
  return round(sorted[Math.floor(sorted.length / 2)] ?? Number.NaN)
}

/** A thread's worth of messages, the shape the seed writes, without a kernel: what the view derives rows from. */
const threadMessages = (count: number): ReadonlyArray<Message> =>
  Array.from({ length: count }, (_, index): Message => {
    const seq = index + 1
    return {
      id: `m-${seq}`,
      thread: 'bench',
      seq,
      author: { id: 'agent:default', kind: 'agent', installation: null },
      onBehalfOf: null,
      correlationId: `c-${seq}`,
      at: 1_700_000_000_000 + seq,
      parts:
        seq % 3 === 0
          ? [
              {
                _tag: 'Text',
                text: `Paragraph ${seq}: the timeline draws a window, not the history, and this sentence is long enough to wrap on a narrow screen.`,
              },
              { _tag: 'ToolCall', callId: `call-${seq}`, tool: 'read_file', input: { path: `apps/web/src/web/step-${seq}.ts` } },
              { _tag: 'ToolResult', callId: `call-${seq}`, output: `export const step = ${seq}\n`, isError: false },
            ]
          : [{ _tag: 'Text', text: `Message ${seq} of the open bench.` }],
    }
  })
const megabytes = (bytes: number) => Math.round(bytes / 1024 / 102.4) / 10

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const messages = Number(globalThis.process?.argv[2] ?? '5000')
  const scrolls = Number(globalThis.process?.argv[3] ?? '200')
  const here = path.dirname(yield* path.fromFileUrl(new URL(import.meta.url)))
  const repo = path.resolve(here, '../..')
  const scratch = path.join('/tmp/mao-web-open', `open-${Date.now()}`)
  const home = path.join(scratch, 'home')
  yield* fs.makeDirectory(home, { recursive: true })
  yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(scratch, { recursive: true })))

  const seeded = yield* Effect.promise(async () => {
    const maocode = connectLocal({ home, project: null })
    const started = performance.now()
    try {
      const thread = await maocode.threads.create({ title: 'Web open bench: 5 000 messages' })
      for (let index = 1; index <= messages; index++)
        await maocode.messages.send({
          thread: thread.id,
          parts:
            index % 3 === 0
              ? [
                  {
                    _tag: 'Text',
                    text: `Paragraph ${index}: the timeline draws a window, not the history, and this sentence is long enough to wrap on a narrow screen.`,
                  },
                  { _tag: 'ToolCall', callId: `call-${index}`, tool: 'read_file', input: { path: `apps/web/src/web/step-${index}.ts` } },
                  { _tag: 'ToolResult', callId: `call-${index}`, output: `export const step = ${index}\n`, isError: false },
                ]
              : [{ _tag: 'Text', text: `Message ${index} of the open bench.` }],
        })
      return { thread: thread.id, seedMs: performance.now() - started, marker: `Message ${messages} of the open bench.` }
    } finally {
      await maocode.close()
    }
  })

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

  const navigationStart = performance.now()
  yield* Effect.promise(() => page.goto(ready.url))
  // The first frame that has both the composer and the timeline: the page's first render, not merely the first paint.
  const firstRenderMs = yield* Effect.promise(() =>
    page.evaluate(
      () =>
        new Promise<number>(resolve => {
          const deadline = performance.now() + 120_000
          const check = () => {
            if (document.querySelector('#messages') !== null && document.querySelector('#composer') !== null)
              return requestAnimationFrame(() => resolve(performance.now()))
            if (performance.now() > deadline) return resolve(-1)
            requestAnimationFrame(check)
          }
          check()
        }),
    ),
  )
  yield* Effect.promise(() => page.waitForSelector('#connection[data-status="connected"]', { state: 'attached', timeout: 120_000 }))
  yield* Effect.promise(() => page.waitForSelector(`#select-${seeded.thread}`, { state: 'attached', timeout: 120_000 }))
  const wallFirstRender = round(performance.now() - navigationStart)

  const open = yield* Effect.promise(() =>
    page.evaluate(
      () =>
        new Promise<OpenOutcome>(resolve => {
          const row = document.querySelector('[id^="select-"]')
          if (!(row instanceof HTMLElement)) return resolve({ ok: false, reason: 'no thread row' })
          const start = performance.now()
          row.click()
          const deadline = setTimeout(() => {
            observer.disconnect()
            resolve({ ok: false, reason: '20 s without the last message' })
          }, 20_000)
          const check = () => {
            const drawn = document.querySelector('#messages')
            if (drawn === null || drawn.children.length === 0) return false
            const openMs = performance.now() - start
            requestAnimationFrame(() => {
              clearTimeout(deadline)
              observer.disconnect()
              resolve({ ok: true, openMs, openPaintedMs: performance.now() - start, domRows: drawn.children.length })
            })
            return true
          }
          const observer = new MutationObserver(check)
          if (check()) return
          observer.observe(document.body, { childList: true, subtree: true })
        }),
    ),
  )
  if (!open.ok) return yield* Effect.die(new Error(`the thread never opened: ${open.reason ?? 'unknown'}`))

  const heapOf = () =>
    page.evaluate(() => {
      // SAFETY: Chromium exposes the non-standard `performance.memory` (usedJSHeapSize); the type covers only the field read here.
      const memory = (performance as { readonly memory?: { readonly usedJSHeapSize?: number } }).memory
      return memory?.usedJSHeapSize ?? 0
    })
  const heapBefore = yield* Effect.promise(heapOf)
  // Scroll up through the history and back to the tail, the way a reader hunts for something: every row drawn is a row
  // the view may have kept.
  const box = yield* Effect.promise(() =>
    page.evaluate(() => {
      const drawn = document.querySelector('#messages')
      const rect = drawn?.getBoundingClientRect()
      return rect === undefined ? null : { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) }
    }),
  )
  if (box !== null) {
    yield* Effect.promise(async () => {
      for (let step = 0; step < scrolls / 2; step++) await page.mouse.wheel(0, -1200)
      for (let step = 0; step < scrolls / 2; step++) await page.mouse.wheel(0, 1200)
    })
  }
  const heapAfter = yield* Effect.promise(heapOf)

  const derived = threadMessages(messages)
  const deriveMs = perCall(() =>
    timelineItems({ messages: derived, live: { runId: '', step: 0, text: '', calls: [] }, toolStatus: {}, me: 'bench', busy: false, steers: {} }),
  )
  const items = timelineItems({ messages: derived, live: { runId: '', step: 0, text: '', calls: [] }, toolStatus: {}, me: 'bench', busy: false, steers: {} })
  const windowMs = perCall(() => windowItems({ items, shown: 80 }))

  const result = {
    messages,
    deriveMs,
    windowMs,
    scrolls,
    seedMs: Math.round(seeded.seedMs),
    firstRenderMs: firstRenderMs < 0 ? null : round(firstRenderMs),
    firstRenderWallMs: wallFirstRender,
    openMs: round(open.openMs ?? Number.NaN),
    openPaintedMs: round(open.openPaintedMs ?? Number.NaN),
    domRows: open.domRows ?? 0,
    heapBeforeMb: megabytes(heapBefore),
    heapAfterMb: megabytes(heapAfter),
  }
  yield* Console.log(JSON.stringify(result))
  return result
})

program.pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.runPromise).catch(error => {
  console.error(error)
  globalThis.process.exitCode = 1
})
