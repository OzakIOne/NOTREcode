import { assert, describe, it } from '@effect/vitest'
import { chromium, type Page } from '@playwright/test'
import { Effect, FileSystem, Path } from 'effect'
import { platform } from '@notrecode/web-testing'

/**
 * The Operations frame's Graph view (owner round 30), drawn by the frame's own files in a sandboxed iframe whose host
 * answers the frame protocol the way the page does (`notre.init`, `notre.invoke` → `notre.result`) with a realistic plan:
 * Table | Graph for the panel (kept by the page as `notre.url`), the graph's script fetched only when Graph is picked, phases as columns at 1280 px and
 * stacked at 390 px, one tab stop with arrow keys, and a card opening its plugin's page (`notre.open`).
 * `NOTRECODE_SCREENSHOTS=1` writes `apps/web/artifacts/operations-graph-<viewport>.png`.
 */

const origin = 'http://operations.test'

const step = (contribution: string, phase: string, placedBy: ReadonlyArray<string>) => ({
  contribution,
  plugin: contribution.slice(0, contribution.indexOf('/')),
  phase,
  scope: 'installation',
  placedBy,
})
const guard = ['unordered: verdicts combine as Deny > Ask > Defer > Allow']

const plans = {
  'agent.context.inject': {
    operationId: 'agent.context.inject',
    generation: 4,
    planHash: 'p1',
    direct: false,
    steps: [
      step('agent-loop/running-step-only', 'admit', guard),
      step('members/admit-agent.context', 'admit', guard),
      step('memory/recall-notes', 'prepare', ['band:default', 'tie:authority,id']),
      step('traces/span', 'around', ['band:outer']),
      step('budgets/meter', 'around', ['band:default', 'after:traces/span']),
      step('agent-loop/snapshot', 'impl', ['winner']),
      step('skills/slash-skills', 'finalize', ['band:default', 'tie:authority,id']),
      step('backlog/backlog-mentions', 'finalize', ['band:default', 'tie:authority,id']),
      step('self-improve/friction', 'observe', ['band:default']),
    ],
    impl: { winner: 'agent-loop/snapshot', shadowed: [{ contribution: 'dsh-compat/context', lostBecause: 'lower strength (fallback < default)' }] },
    skipped: [{ contribution: 'relay/forward-context', why: 'scope peer: this caller is local' }],
  },
  'agent.children': {
    operationId: 'agent.children',
    generation: 4,
    planHash: 'p2',
    direct: false,
    steps: [step('members/admit-agent.children', 'admit', guard), step('delegation/threads', 'impl', ['winner'])],
    impl: { winner: 'delegation/threads', shadowed: [] },
    skipped: [],
  },
}

const row = (id: string, kind: string, description: string, implementedBy: string, contributions: number) => ({
  id,
  kind,
  description,
  approval: false,
  implementedBy,
  contributions,
  direct: contributions === 1,
  unresolved: null,
})
const listing = {
  operations: [
    row('agent.children', 'query', 'The subagents a thread delegated to: their run state, whether they reply.', 'delegation/threads', 2),
    row('agent.context', 'query', 'The exact prompt the agent’s next model call on a thread would send.', 'agent-loop/native', 2),
    row('agent.context.inject', 'query', 'Collect this model step’s current runtime context. Plugin finalizers add theirs.', 'agent-loop/snapshot', 10),
    row('agent.delegate', 'mutation', 'Starts subagents: one child thread and agent turn per task, in the background.', 'delegation/threads', 3),
  ],
}

/** The page's side of the frame protocol, in the host document: each `notre.open` the frame sends lands as an `<output>`. */
const host = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%}</style></head><body>
<iframe sandbox="allow-scripts" src="${origin}/ui/operations.html"></iframe>
<script>
const plans = ${JSON.stringify(plans)}
const listing = ${JSON.stringify(listing)}
const frame = document.querySelector('iframe')
const theme = { scheme: 'light', name: 'default', tokens: { '--notre-color-bg': '#fafafa', '--notre-color-bg-raised': '#ffffff', '--notre-color-fg': '#171717' } }
const reply = data => frame.contentWindow.postMessage(data, '*')
frame.addEventListener('load', () => reply({ type: 'notre.init', input: {}, theme }))
addEventListener('message', event => {
  const data = event.data
  if (data.type === 'notre.url') {
    const kept = document.createElement('data')
    kept.value = data.values.view
    return document.body.append(kept)
  }
  if (data.type === 'notre.open') {
    const opened = document.createElement('output')
    opened.dataset.kind = data.kind
    opened.dataset.plugin = data.params.plugin
    return document.body.append(opened)
  }
  if (data.type !== 'notre.invoke') return
  const output = data.operation === 'operations.list' ? listing : plans[data.input.operation]
  reply({ type: 'notre.result', id: data.id, ok: true, output })
})
</script></body></html>`

const viewports = [
  { name: 'desktop', width: 1280, height: 800, touch: false },
  { name: 'phone', width: 390, height: 844, touch: true },
] as const

const screenshots = globalThis.process?.env.NOTRECODE_SCREENSHOTS === '1'

describe('Operations frame: the plan as a graph', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'Graph draws the phases as columns (stacked on a phone), loads only when picked, roams by arrow keys and opens a plugin',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const ui = path.resolve(import.meta.dirname, '..', '..', '..', 'plugins', 'compositions', 'ui')
          const artifacts = path.resolve(import.meta.dirname, '..', 'artifacts')
          const files = new Map<string, string>()
          for (const name of ['operations.html', 'operations.js', 'operations-view.js', 'operations-graph.js'])
            files.set(`/ui/${name}`, yield* fs.readFileString(path.join(ui, name)))
          const browser = yield* Effect.acquireRelease(
            Effect.promise(() => chromium.launch()),
            instance => Effect.promise(() => instance.close()),
          )
          const errors: Array<string> = []

          for (const viewport of viewports) {
            const page: Page = yield* Effect.promise(() =>
              browser.newPage({
                viewport: { width: viewport.width, height: viewport.height },
                hasTouch: viewport.touch,
                isMobile: viewport.touch,
                reducedMotion: 'reduce',
              }),
            )
            page.on('pageerror', error => errors.push(error.message))
            const fetched: Array<string> = []
            yield* Effect.promise(() =>
              page.route(`${origin}/**`, route => {
                const pathname = new URL(route.request().url()).pathname
                fetched.push(pathname)
                if (pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: host })
                const body = files.get(pathname)
                if (body === undefined) return route.fulfill({ status: 404, body: '' })
                return route.fulfill({ contentType: pathname.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8', body })
              }),
            )
            yield* Effect.promise(() => page.goto(`${origin}/`))
            const frame = page.frameLocator('iframe')
            yield* Effect.promise(() => frame.getByRole('button', { name: /agent/u }).first().click())
            yield* Effect.promise(() => frame.locator('li[data-operation="agent.context.inject"] > button.op').click())
            yield* Effect.promise(() => frame.locator('li[data-operation="agent.context.inject"] table').waitFor())
            assert.notInclude(fetched, '/ui/operations-graph.js', 'the table needs no graph script')

            yield* Effect.promise(() => frame.locator('li[data-operation="agent.context.inject"]').getByRole('button', { name: 'Graph', exact: true }).click())
            const graph = frame.locator('li[data-operation="agent.context.inject"] .graph')
            yield* Effect.promise(() => graph.waitFor())
            assert.include(fetched, '/ui/operations-graph.js')
            const phases = yield* Effect.promise(() => graph.locator('.lane').evaluateAll(lanes => lanes.map(lane => lane.getAttribute('data-phase'))))
            assert.deepStrictEqual(phases, ['admit', 'prepare', 'around', 'impl', 'finalize', 'observe', 'skipped'])
            const tops = yield* Effect.promise(() =>
              graph.locator('.lane-head').evaluateAll(heads => heads.map(head => Math.round(head.getBoundingClientRect().top))),
            )
            if (viewport.touch)
              assert.isTrue(
                tops.every((top, index) => index === 0 || top > (tops[index - 1] ?? 0)),
                `a phone stacks the phases: ${tops}`,
              )
            else assert.strictEqual(new Set(tops).size, 1, `a desktop lays the phases side by side: ${tops}`)
            assert.strictEqual(yield* Effect.promise(() => graph.locator('.node[data-state="wins"] .node-name').textContent()), 'snapshot')
            assert.strictEqual(yield* Effect.promise(() => graph.locator('.lane[data-phase="admit"] .lane-note').textContent()), 'Deny > Ask > Defer > Allow')

            // The choice is the panel's view, which the page keeps in the address bar: the next plan opens as a graph too.
            assert.deepStrictEqual(yield* Effect.promise(() => page.locator('body > data').evaluateAll(kept => kept.map(each => each.getAttribute('value')))), [
              'graph',
            ])
            yield* Effect.promise(() => frame.locator('li[data-operation="agent.children"] > button.op').click())
            yield* Effect.promise(() => frame.locator('li[data-operation="agent.children"] .graph').waitFor())

            if (screenshots) {
              yield* fs.makeDirectory(artifacts, { recursive: true })
              yield* Effect.promise(() => frame.locator('li[data-operation="agent.context.inject"]').scrollIntoViewIfNeeded())
              yield* Effect.promise(() => page.screenshot({ path: path.join(artifacts, `operations-graph-${viewport.name}.png`), animations: 'disabled' }))
            }

            // One tab stop: the first card takes focus, → (↓ when stacked) moves to the next phase, Enter opens its plugin.
            yield* Effect.promise(() => graph.locator('.node').first().focus())
            yield* Effect.promise(() => page.keyboard.press(viewport.touch ? 'ArrowDown' : 'ArrowRight'))
            const focused = yield* Effect.promise(() => graph.locator('.node:focus').getAttribute('data-plugin'))
            assert.strictEqual(focused, viewport.touch ? 'members' : 'memory')
            yield* Effect.promise(() => page.keyboard.press('Enter'))
            yield* Effect.promise(() => page.locator('body > output').waitFor({ state: 'attached' }))
            const opened = yield* Effect.promise(() =>
              page.locator('body > output').evaluateAll(asks => asks.map(ask => [ask.getAttribute('data-kind'), ask.getAttribute('data-plugin')])),
            )
            assert.deepStrictEqual(opened, [['plugin', focused]])
            assert.strictEqual(yield* Effect.promise(() => graph.locator('.node[tabindex="0"]').count()), 1)
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(errors, [])
        }).pipe(Effect.scoped),
      // Chromium, two viewports.
      60_000,
    )
  })
})
