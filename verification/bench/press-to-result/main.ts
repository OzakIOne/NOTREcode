import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { chromium, type WebSocketRoute } from '@playwright/test'
import { Effect, Stdio } from 'effect'
import { productionServer } from '../tti/production.ts'

const devices = [
  { name: 'desktop', width: 1280, height: 800, mobile: false, cpu: 1 },
  { name: 'phone', width: 390, height: 844, mobile: true, cpu: 4 },
]
const links = [
  { name: 'baseline', latency: 0, down: 0, up: 0 },
  { name: 'impaired', latency: 150, down: (1638.4 * 1024) / 8, up: (750 * 1024) / 8 },
]
type Link = (typeof links)[number]
type Device = (typeof devices)[number]
interface Sample {
  paint: number | null
  confirmed: number | null
  upstream: number | null
  downstream: number | null
  failure: string | null
}

// Serialize payload bytes in each direction, then add half the RTT. Keep whole joined frames intact.
const wire = (link: Link, sample: Sample, prompt: string, reply: string) => {
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const encoder = new TextEncoder()
  let active = false
  const forward = (from: WebSocketRoute, to: WebSocketRoute, direction: 'upstream' | 'downstream') => {
    let tail = 0
    const rate = direction === 'upstream' ? link.up : link.down
    from.onMessage(message => {
      if (!active) return to.send(message)
      const start = performance.now()
      const bytes = typeof message === 'string' ? encoder.encode(message).length : message.length
      tail = Math.max(start, tail) + (rate === 0 ? 0 : (1000 * bytes) / rate)
      const due = tail + link.latency / 2
      const deliver = () => {
        const elapsed = performance.now() - start
        if (String(message).includes(direction === 'upstream' ? prompt : reply) && sample[direction] === null) {
          sample[direction] = elapsed
          if (elapsed + 1 < due - start) sample.failure = 'frame released early'
        }
        to.send(message)
      }
      if (rate === 0) return deliver()
      const timer = setTimeout(
        () => {
          timers.delete(timer)
          deliver()
        },
        Math.ceil(due - start),
      )
      timers.add(timer)
    })
  }
  return {
    connect: (client: WebSocketRoute) => {
      const server = client.connectToServer()
      forward(client, server, 'upstream')
      forward(server, client, 'downstream')
    },
    start: () => {
      active = true
    },
    close: () => {
      for (const timer of timers) clearTimeout(timer)
    },
  }
}

const visit = async (url: string, device: Device, link: Link, sample: Sample, prompt: string, reply: string) => {
  const browser = await chromium.launch()
  const route = wire(link, sample, prompt, reply)
  try {
    const page = await browser.newPage({
      viewport: { width: device.width, height: device.height },
      isMobile: device.mobile,
      hasTouch: device.mobile,
    })
    await page.routeWebSocket(() => true, route.connect)
    const session = await page.context().newCDPSession(page)
    await session.send('Emulation.setCPUThrottlingRate', { rate: device.cpu })
    await page.goto(url)
    await page.locator('#connection[data-status="connected"]').waitFor({ state: 'attached' })
    await page.locator('#message-draft').fill(prompt)
    const send = page.locator('#send')
    await send.waitFor()
    await send.evaluate(
      (button, markers) => {
        button.addEventListener(
          'pointerdown',
          () => {
            const start = performance.now()
            const visible = (turn: string, text: string) =>
              [...document.querySelectorAll<HTMLElement>('#messages [data-turn="' + turn + '"]')].some(row => {
                const box = row.getBoundingClientRect()
                return box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < innerHeight && row.innerText.includes(text)
              })
            const frame = () => {
              if (!performance.getEntriesByName('ptr-user').length && visible('user', markers.prompt)) performance.mark('ptr-user')
              if (visible('agent', markers.reply)) performance.mark('ptr-reply')
              else if (performance.now() - start < 30000) requestAnimationFrame(frame)
            }
            performance.mark('ptr-press')
            requestAnimationFrame(frame)
          },
          { once: true, capture: true },
        )
      },
      { prompt, reply },
    )
    route.start()
    if (device.mobile) await send.tap()
    else await send.click()
    await page
      .waitForFunction(() => performance.getEntriesByName('ptr-reply').length > 0, undefined, { timeout: 31000 })
      .catch(() => {
        sample.failure = 'reply not observed'
      })
    const times = await page.evaluate(() => {
      const at = (name: string) => performance.getEntriesByName(name)[0]?.startTime
      const start = at('ptr-press')
      const elapsed = (end: number | undefined) => (start === undefined || end === undefined ? null : end - start)
      return { paint: elapsed(at('ptr-user')), confirmed: elapsed(at('ptr-reply')) }
    })
    Object.assign(sample, times)
    if (sample.upstream === null || sample.downstream === null) sample.failure ??= 'WebSocket markers missing'
    if (sample.paint === null || sample.confirmed === null) sample.failure ??= 'visible result missing'
  } finally {
    route.close()
    await browser.close()
  }
}

const summary = (samples: Sample[], key: 'paint' | 'confirmed') => {
  const values = samples
    .flatMap(sample => {
      const value = sample[key]
      return sample.failure === null && value !== null ? [value] : []
    })
    .sort((a, b) => a - b)
  const percentile = (fraction: number) => values[Math.ceil(values.length * fraction) - 1] ?? null
  return { n: values.length, p50: percentile(0.5), p95: percentile(0.95) }
}

const main = Effect.gen(function* () {
  const [entry, count = '20'] = yield* (yield* Stdio.Stdio).args
  const runs = Number(count)
  if (!entry || !Number.isSafeInteger(runs) || runs < 1) return yield* Effect.fail(new Error('Supply the built CLI path and a positive sample count'))
  for (const device of devices) {
    const groups = links.map(link => ({ link, samples: new Array<Sample>() }))
    for (let index = 0; index < runs; index++) {
      for (const group of index % 2 === 0 ? groups : [...groups].reverse()) {
        const sample: Sample = { paint: null, confirmed: null, upstream: null, downstream: null, failure: null }
        const prompt = 'ptr-question-' + index
        const reply = 'ptr-answer-' + index
        const result = yield* Effect.scoped(
          Effect.gen(function* () {
            const state = yield* productionServer(entry, reply)
            yield* Effect.tryPromise(() => visit(state.url, device, group.link, sample, prompt, reply))
          }),
        ).pipe(Effect.exit)
        if (result._tag === 'Failure') sample.failure = 'scratch server or browser failed'
        group.samples.push(sample)
      }
    }
    for (const { link, samples } of groups) {
      const failures = samples.filter(sample => sample.failure !== null).length
      console.log(JSON.stringify({ device, link, unit: 'ms', samples, failures, paint: summary(samples, 'paint'), confirmed: summary(samples, 'confirmed') }))
    }
  }
})

main.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
