import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path } from 'effect'
import { fill, openSession, platform, press, seeAttached, seeText, shootInto, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * A message nobody wrote as Markdown reads as the report it was: a Vibe agent's report, wrapped by hand at 118 columns with
 * its headings in capitals (thread `ae2be877`, message 98290, 2026-12-26), draws as prose instead of the narrow ragged
 * column of one line per margin (`joinHardWrapped`, `packages/runtime-contracts/src/markdown.ts`). At 1280 px and at
 * 390 px:
 *
 * 1. its five headings in capitals read as headings (`ROOT CAUSE`, `NOT A REGRESSION FROM …`, `FIX (…)`,
 *    `RED-FIRST, on the fleet`, `LANDED`);
 * 2. the prose carries no break of its own: it reads on across every margin it was cut at;
 * 3. the `state:` / `reason:` block indented under its paragraph keeps its lines and its indent, as code;
 * 4. nothing in the message runs past the right edge of its row or of the timeline, and a reply of three short lines still
 *    draws three.
 *
 * `NOTRECODE_SCREENSHOTS=1` writes `plugins/threads/artifacts/hard-wrapped-answer/<viewport>.webp`; the same text before
 * this reading, one written line per drawn line, is kept in `artifacts/before/hard-wrapped-answer/`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

/**
 * The report as the agent wrote it, one array entry per line so the fixture keeps every margin exactly as it arrived: the
 * headings in capitals, the `key: value` block indented under its paragraph, and the bullets.
 */
const report = [
  'order-handoff system red on main: FIXED, landed, main green. Not l-1278, not backlog.start.',
  '',
  'ROOT CAUSE',
  'The failing run is `agent.external.codex`, and it failed before the turn started. `runs.get` on the attempt:',
  '  state: failed',
  '  reason: "ExternalAgentFailure: notrecode could not read or record Codex\'s trust in its shell hook:',
  '           Codex refused hooks/list: fake codex app-server: unknown method hooks/list"',
  "The file's stand-in Codex (`plugins/agent-runtimes/test/fixtures/codex-app-server/fake-app-server.mjs`, reached through",
  'fake-cli.mjs --fake-codex) answers no `hooks/list`. A Codex launch whose guard hook is on (`agent-runtimes.shellHook`,',
  "default true) reads that hook's trust first (`plugins/agent-runtimes/src/codex-hook-trust.ts`), gets -32601, and the turn",
  "fails. So `run.state` was 'failed' instead of 'completed' at line 775, and the hand-back, enqueue and landing the case",
  'checks never ran. Nothing to do with the packet encoder, digest, plans.previewOrders or the handoff tool.',
  '',
  'NOT A REGRESSION FROM 28138b998cc5 / l-1278-live-views',
  "- The same assertion (line 775, 'failed' vs 'completed') was already red at 17:15 on the post-push run of 28138b998cc5",
  '  itself (m1 log `28138b998cc5-...order-handoff.system.test.ts.log.first`), before fabbe3d346d5.',
  '- The case was added 2026-12-02 (363184c060b); Codex hook trust became default-on on 2026-12-20 (9f64aa76b9a) and the',
  '  shell hook itself on 2026-12-18 (621cef0e7de). No fixture ever answered `hooks/list`, so the case has been latently',
  "  red since then: its file only entered the gate's system selection today, and that gate deferred it. Latent, not new.",
  '',
  'FIX (smallest edit, no product change)',
  "`tooling/fleet-lead/test/order-handoff.system.test.ts`: the scratch fleet's `agent-runtimes` plugin now runs with",
  '`config: { shellHook: false }`, with a comment naming where hook trust is proven',
  '(`codex-guard-hook.system.test.ts`). Same precedent as `apps/web/test/external-guarded-write.system.test.ts:88`.',
  '',
  'RED-FIRST, on the fleet',
  '- Before: cachyos run 73bbc56a21328fee, main fabbe3d346d5 \u2014 1 failed / 13 passed, the same assertion.',
  '- After: cachyos run 09a73ab8f480246f \u2014 14 passed.',
  '- handover on the final version: 7c04977635af0c07 green (typecheck, lint of changed files, tree rules).',
  '- Not host-dependent: my repro ran on cachyos, the original red was on m1.',
  '',
  'LANDED',
  'bookmark l-main-green-order-handoff, commit 3858ce50 -> pushed as 20ad8e7cdf9b075202a08e209221301af29b647c,',
  'ledger n=4264, gate 1m01s, 0 reds. The gate ran the file itself on the landed tree (system.files lists it, system.log',
  'shows the case green at 19.3 s, system.deferred empty), so main-check has no list to re-run: main is green at 20ad8e7c.',
  '',
  'IS THE backlog.start LINE (thread 0cb9d756) IMPLICATED?',
  'No. The failure is in the Codex launch, upstream of anything backlog.start judged: while red, backlog.start had already',
  'claimed the item, created the thread and the attempt workspace (step 3 of the case passed). Nothing to warn them about.',
  'If anything, do tell them which claims this case already makes on their subject, so their line keeps them green:',
  "`started.item.status === 'doing'`, `started.workspace` non-null, and the dispatch input carrying `id`, `base`,",
  '`project` with no `host`.',
  '',
  'One thing I did not touch, deliberately: the stand-in Codex still answers no `hooks/list`, so any *future* e2e that runs a',
  "Codex turn with default config hits the same wall. The repo's settled answer is the one I used (switch the hook off at the",
  'call site), so I left the fixture alone; say the word if you want it taught the method instead.',
].join('\n')

/** Three short lines: a reply a person reads as three, and the drawing keeps them. */
const reply = ['Done — the fix is in.', 'Want me to push it?', 'Or hold until tomorrow?'].join('\n')

/** The first words of a paragraph a margin cut into five lines, and of the block indented under another. */
const wrapped = "The file's stand-in Codex"
const block = 'state: failed'

/**
 * What the page drew for the report: the headings it holds, the line breaks the prose keeps (a `<br>`, so one inside
 * wrapped prose is the narrow column this test is about), the code a fenced block holds, what the report's row spills
 * past its own box, and how far that row reaches past the timeline's right edge.
 */
const measured = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(
      ({ wrapped: begins, block: indented }) => {
        const scroller = document.querySelector('[data-part="thread-scroll"]')
        if (!(scroller instanceof HTMLElement)) throw new Error('no timeline is drawn')
        const text = (element: Element | undefined) => (element?.textContent ?? '').trim()
        const paragraphs = [...scroller.querySelectorAll('p')]
        const prose = paragraphs.find(one => text(one).startsWith(begins))
        const reply = paragraphs.find(one => text(one).startsWith('Done — the fix is in.'))
        const code = [...scroller.querySelectorAll('pre')].find(one => (one.textContent ?? '').includes(indented))
        const row = prose?.closest('[data-message-id]') ?? null
        const box = scroller.getBoundingClientRect()
        return {
          headings: paragraphs.filter(one => one.hasAttribute('data-markdown-heading')).map(text),
          breaks: prose?.querySelectorAll('br').length ?? -1,
          prose: text(prose),
          indent: (code?.textContent ?? '').split('\n').slice(0, 2),
          replyBreaks: reply?.querySelectorAll('br').length ?? -1,
          spills: row instanceof HTMLElement ? row.scrollWidth - row.clientWidth : -1,
          outside: row === null ? -1 : Math.round(row.getBoundingClientRect().right - box.right),
        }
      },
      { wrapped, block },
    ),
  )

describe('a report wrapped by hand, and a reply of three lines', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the report draws its headings, its prose and its indented block inside the column, and a reply keeps three lines',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const fs = yield* FileSystem.FileSystem
          const project = path.resolve(import.meta.dirname, '..')
          const script = JSON.stringify(
            // A scripted thread is keyed by its first message and answers in file order, so both turns carry the same
            // match: the report, then the reply.
            viewports.flatMap(viewport => [
              { match: `Wrapped message ${viewport.name}`, text: [report] },
              { match: `Wrapped message ${viewport.name}`, text: [reply] },
            ]),
          )
          yield* fs.makeDirectory(path.join(project, 'artifacts', 'hard-wrapped-answer'), { recursive: true })
          const { open, pageErrors } = yield* openSession(script, { artifacts: path.join(project, 'artifacts') })
          const shoot = shootInto({ directory: path.join(project, 'artifacts', 'hard-wrapped-answer') })
          const records: Array<{ readonly viewport: Viewport; readonly drawn: Effect.Success<ReturnType<typeof measured>> }> = []
          for (const viewport of viewports) {
            // A cold Vite dev server on a loaded host can take over a minute to hand the page over.
            const page = yield* open(viewport, { navigationTimeout: 120_000 })
            yield* fill(page, '#message-draft', `Wrapped message ${viewport.name}`)
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'stand-in Codex')
            // The turn has to end before the composer takes the next message: it parks one written mid-answer.
            yield* seeAttached(page, '#run-state[data-state="completed"]')
            yield* fill(page, '#message-draft', `Short reply ${viewport.name}`)
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'Or hold until tomorrow?')
            yield* seeAttached(page, '#run-state[data-state="completed"]')
            // The picture shows the head of the report: that is the column the owner read.
            yield* Effect.promise(() =>
              page.evaluate(() => {
                const heading = [...document.querySelectorAll('[data-part="thread-scroll"] [data-markdown-heading]')].find(
                  one => (one.textContent ?? '').trim() === 'ROOT CAUSE',
                )
                heading?.scrollIntoView({ block: 'start' })
              }),
            )
            const drawn = yield* measured(page)
            yield* shoot(page, `${viewport.name}.webp`)
            records.push({ viewport, drawn })
            yield* Effect.promise(() => page.close())
          }
          for (const { viewport, drawn } of records) {
            const seen = `${viewport.name}: ${JSON.stringify(drawn).slice(0, 400)}`
            assert.deepStrictEqual(
              drawn.headings,
              [
                'ROOT CAUSE',
                'NOT A REGRESSION FROM 28138b998cc5 / l-1278-live-views',
                'FIX (smallest edit, no product change)',
                'RED-FIRST, on the fleet',
                'LANDED',
              ],
              `${viewport.name}: the report's five lines in capitals draw as headings\n${seen}`,
            )
            assert.strictEqual(drawn.breaks, 0, `${viewport.name}: the wrapped prose keeps no line break of its own\n${seen}`)
            assert.include(drawn.prose, 'reached through fake-cli.mjs', `${viewport.name}: the prose reads on across the margin it was cut at`)
            assert.deepStrictEqual(
              drawn.indent,
              ['  state: failed', '  reason: "ExternalAgentFailure: notrecode could not read or record Codex\'s trust in its shell hook:'],
              `${viewport.name}: the indented block keeps its lines and its indent, as code\n${seen}`,
            )
            assert.strictEqual(drawn.replyBreaks, 2, `${viewport.name}: the three-line reply draws three lines\n${seen}`)
            assert.isAtMost(drawn.spills, 4, `${viewport.name}: the report keeps its content inside its own row`)
            assert.isAtMost(drawn.outside, 4, `${viewport.name}: the report stays inside the timeline`)
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev server boot, Chromium, two viewports and two scripted turns each.
      240_000,
    )
  })
})
