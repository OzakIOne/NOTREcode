import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@notrecode/kernel-test/child'
import type { Locator, Page } from '@playwright/test'
import { Effect, Path, Schedule, Schema } from 'effect'
import { fill, openSession, platform, press, pressKey, seeAttached, seeCount, seeText, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * A thread's summary read as meeting notes, in the real thread a person opens to catch up
 * (`plans/work/thread-notes-layout.md`): the compaction summary is drawn as Topics, Decisions and Follow-ups, and a point
 * that names its message opens that message wherever it sits in the thread.
 *
 * Two threads hold the same twelve messages, and each is compacted once, at the same place: one the way main compacts it
 * (an answer naming no heading, drawn as the one line "Context compacted"), one with the notes this change asks for. The
 * pairs of pictures are taken at that same place, scrolled to the marker, so before and after are one screen apart.
 *
 * Every answer and both summaries come from the scripted model: each compaction is the app's own `context.compact`,
 * forced through the page's own connection, over the turns the composer sent.
 *
 * `NOTRECODE_SCREENSHOTS=1` writes `summary-notes/<viewport>-0{1-before,2-notes,3-sections,4-point}.webp` into this
 * plugin's `artifacts/`: the line main draws, the folded row the notes fold to, the notes opened, and the message a
 * point opened.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop-light', width: 1280, height: 900, colorScheme: 'light' },
  { name: 'desktop-dark', width: 1280, height: 900, colorScheme: 'dark' },
  { name: 'phone-light', width: 390, height: 844, colorScheme: 'light', touch: true },
  { name: 'phone-dark', width: 390, height: 844, colorScheme: 'dark', touch: true },
]

/** A made-up thread about exporting invoices, twelve messages, the same in both threads. */
const questions = [
  'Finance keeps asking for a CSV export of the invoices list. Can we add one?',
  'It has to work offline and add no dependency. And it must export only the rows the filters leave.',
  'Client names have commas and quotes, and the Windows people open the file in Excel.',
  'What happens when the filters match nothing at all?',
  'Will a 20k-row export block the UI while it builds?',
  'Where do we stand, and what is left?',
]

const answers = [
  [
    'Yes. The filters already end in a plain array of rows, so the export can take exactly what the list shows.',
    'I would keep the file writing in a module of its own and let the toolbar call it, so the CLI you will want next reads the same code.',
  ].join('\n\n'),
  [
    'No dependency: the format is quoting and line endings, which is a page of code.',
    'Offline costs nothing either, the download is a blob the browser saves. The filters stay the source of the rows.',
  ].join('\n\n'),
  [
    'Then a value is wrapped in double quotes when it holds a comma, a quote, a newline or a leading space, and an inner quote is doubled.',
    'Line endings are CRLF, which is what Excel expects on Windows. A byte-order mark would help with accents and hurts nothing else, so I left it out until someone asks.',
  ].join('\n\n'),
  [
    'The header row is written even then, so the file opens on the column names instead of nothing.',
    'That is three lines in the writer and one test, and it keeps the toolbar from having to ask whether the result was empty.',
  ].join('\n\n'),
  [
    'It builds one string in memory on the click: about 4 MB for 20k rows, and a timing script measured 38 ms to build it and 12 ms to hand it to the download helper.',
    'That is a tenth of a frame budget at 60 Hz, so no worker, no progress bar.',
  ].join('\n\n'),
  [
    'Done: a pure module under src/export, a toolbar button that names the file from the browser clock, and tests for quoting, line endings and the header-only case.',
    'Left: the CLI command, which needs the filters out of the web app first; and the file name, which can be a day off on a laptop set to another time zone.',
  ].join('\n\n'),
]

/** What main's summarizer writes: prose, no heading of the three, so its marker keeps the one line it always drew. */
const plain =
  'The thread asked for a CSV export of the invoices list and the agent built it: a pure module, a toolbar button and the tests that keep them honest.'

/** What the summarizer writes now: the same summary first, then the notes a person reads, ten points over three sections. */
const notes = [
  '## Topics',
  '- Finance wants a CSV export of the invoices list. [#1]',
  '- The export must work offline, with no new dependency. [#3]',
  '- Client names carry commas and quotes, and Excel wants CRLF. [#5]',
  '- What an empty filter result should produce. [#7]',
  '## Decisions',
  '- A pure CSV module under src/export, the toolbar a thin caller. [#4]',
  '- Quote on a comma, quote, newline or edge space; CRLF line endings. [#6]',
  '- No worker: the build measured 38 ms for 20k rows. [#8]',
  '## Follow-ups',
  '- The CLI export waits on the filters moving out of the web app.',
  '- The file-name date comes from the browser clock, a day off in another time zone. [#8]',
  '- Watch Excel with accents before adding a BOM.',
].join('\n')

const script = JSON.stringify([
  ...answers.map(answer => ({ text: [answer] })),
  { text: [plain] },
  ...answers.map(answer => ({ text: [answer] })),
  { text: [`${plain}\n\n--- notes ---\n\n${notes}`] },
])

const box = '#message-draft'
const Created = Schema.Struct({ id: Schema.String })

/** The page's own connection, as the app calls it: the fixture is written through operations, never through input. */
const door = (page: Page) =>
  Effect.gen(function* () {
    const server = yield* Effect.promise(() => page.locator('meta[name="notrecode-server"]').getAttribute('content'))
    const token = yield* Effect.promise(() => page.locator('meta[name="notrecode-token"]').getAttribute('content'))
    assert.isNotNull(server, 'the page carries its transport URL')
    assert.isNotNull(token, 'the page carries its token')

    return (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
  })

type DoorCall = (operation: string, input: Schema.Json) => ReturnType<typeof invokeOperation>

/** The thread by the page's own URL state (`?thread=`): the timeline that mounts is the thread it names. */
const openThread = (page: Page, threadId: string) =>
  Effect.gen(function* () {
    const here = yield* Effect.sync(() => page.url())
    yield* Effect.promise(() => page.goto(`${here.split('?')[0] ?? here}?thread=${encodeURIComponent(threadId)}`))
    yield* seeAttached(page, '#connection[data-status="connected"]')
  })

/** One turn as a person runs it: the composer sends, and the answer is in the timeline once its first line is drawn there. */
const asked = (page: Page, turn: number) =>
  fill(page, box, questions[turn]!)
    .pipe(Effect.andThen(press(page, box, 'Enter')))
    .pipe(Effect.andThen(seeText(page, '#messages', answers[turn]!.split('\n\n')[0]!)))

/** A compaction the app itself runs, forced: the same operation and the same one model call a threshold would spend. */
const compacted = (call: DoorCall, thread: string) => call('context.compact', { threadId: thread, force: true })

/** Whether `where` sits whole inside the pane the reader scrolls: read from the boxes, because a picture is not the claim. */
const inPane = (page: Page, where: Locator) =>
  Effect.gen(function* () {
    const pane = yield* Effect.promise(() => page.locator('[id^="thread-scroll"]').boundingBox())
    const box = yield* Effect.promise(() => where.first().boundingBox())

    return pane !== null && box !== null && box.y >= pane.y - 1 && box.y + box.height <= pane.y + pane.height + 1
  })

/** Waits for `where` to be in the pane, then says whether it got there: a jump that never happens fails instead of hanging. */
const settled = (page: Page, where: Locator) =>
  inPane(page, where).pipe(
    Effect.repeat({ until: (there: boolean) => there, schedule: Schedule.spaced('100 millis') }),
    Effect.timeout('10 seconds'),
    Effect.orElseSucceed(() => false),
  )

/** Waits for `where` to be drawn and visible: a page that never draws it fails, instead of hanging. */
const visible = (where: Locator) => Effect.promise(() => where.first().waitFor({ state: 'visible', timeout: 30_000 }))

/** Puts `where` in the middle of the pane, as a reader scrolling to it would: the app's own scroll handling follows it. */
const scrolledTo = (where: Locator) => Effect.promise(() => where.first().evaluate(node => node.scrollIntoView({ block: 'center' })))

/** How high the summary's own block is, and its row: the number the owner asked for, in px. */
const blockHeights = (page: Page) =>
  Effect.promise(() =>
    page.locator('[data-part="summary"]').evaluateAll(nodes =>
      nodes.map(node => ({
        row: node.querySelector('[data-part="summary-head"]')?.getBoundingClientRect().height ?? 0,
        block: node.getBoundingClientRect().height,
      })),
    ),
  )

const heights = (page: Page, selector: string) =>
  Effect.promise(() => page.locator(selector).evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height)))

describe('a thread’s summary as meeting notes', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'draws the notes folded with their counts, opens them on a press, and a point opens the message it came from',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const { paths, open, pageErrors } = yield* openSession(script, {
            artifacts: path.resolve(import.meta.dirname, '..', 'artifacts'),
          })

          // Two threads, the same twelve messages, each compacted once at the same place: one as main writes its summary,
          // one with the notes. Same title, so the pair of pictures reads as one thread seen twice.
          const threads = yield* Effect.gen(function* () {
            const first = yield* open(viewports[0]!)
            const call = yield* door(first)
            const built: Array<string> = []
            for (const title of ['Invoices CSV export', 'Invoices CSV export']) {
              const created = yield* Effect.flatMap(call('threads.create', { title }), body => Schema.decodeUnknownEffect(Schema.fromJsonString(Created))(body))
              yield* openThread(first, created.id)
              for (const turn of [0, 1, 2, 3, 4, 5]) yield* asked(first, turn)
              yield* compacted(call, created.id)
              built.push(created.id)
            }

            return built
          })

          for (const viewport of viewports) {
            const page = yield* open(viewport)

            // Before: the summary main writes, the one line a compacted thread has always shown, at the marker.
            yield* openThread(page, threads[0]!)
            const notice = page.locator('#messages p', { hasText: 'Context compacted' })
            yield* visible(notice)
            yield* scrolledTo(notice)
            assert.isTrue(yield* settled(page, notice), 'the one line main draws is in the pane')
            yield* paths.shoot(page, `summary-notes/${viewport.name}-01-before.png`)

            // After: the same place in the same thread, the notes as what they are, folded to a row that says what it holds.
            yield* openThread(page, threads[1]!)
            const head = page.locator('[data-part="summary-head"]')
            yield* visible(head)
            yield* scrolledTo(head)
            assert.isTrue(yield* settled(page, head), 'the notes and their row are in the pane')
            yield* seeCount(page, '[data-part="summary-section"]', 0)
            const row = yield* Effect.promise(() => head.innerText())
            assert.include(row, 'Context compacted')
            assert.match(row, /4 topics · 3 decisions · 3 follow-ups/u, `the folded row says what is inside (${row})`)
            if (viewport.touch === true) {
              // A phone's seats are 44 px (golden rule 5): the row that folds the notes.
              for (const height of yield* heights(page, '[data-part="summary-head"]')) assert.isAtLeast(height, 44, 'the row is 44 px on a phone')
            }
            const folded = yield* blockHeights(page)
            if (viewport.touch === true) {
              // Narrower than the picture (owner: nothing cut off at 390 or 360): the row reflows, it never spills sideways.
              yield* Effect.promise(() => page.setViewportSize({ width: 360, height: 740 }))
              const spilled = yield* Effect.promise(() => page.locator('[data-part="summary"]').evaluate(node => node.scrollWidth > node.clientWidth + 1))
              assert.isFalse(spilled, 'the folded row fits a 360 px phone')
              yield* Effect.promise(() => page.setViewportSize({ width: viewport.width, height: viewport.height }))
            }
            yield* paths.shoot(page, `summary-notes/${viewport.name}-02-notes.png`)

            // Opened by a press, at the same place: three sections, ten points, and no section left in without one.
            yield* Effect.promise(() => head.click())
            yield* seeCount(page, '[data-part="summary-section"]', 3)
            yield* seeCount(page, '[data-part="summary-point"]', 10)
            assert.deepStrictEqual(
              yield* Effect.promise(() =>
                page.locator('[data-part="summary-section"]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-section'))),
              ),
              ['topics', 'decisions', 'follow-ups'],
              'Topics, Decisions and Follow-ups, in that order',
            )
            // Line, then one edge for the heading and the bullets, then the words: measured, not eyeballed (peer review: the
            // bullets sat on the rule). A phone keeps 8 px of air between the rule and that edge.
            const edges = yield* Effect.promise(() =>
              page.locator('[data-part="summary-body"]').evaluate(node => {
                const rule = node.getBoundingClientRect().left
                return [...node.querySelectorAll('[data-part="summary-section"]')].map((section: Element) => ({
                  title: section.querySelector('[data-part="summary-title"]')?.getBoundingClientRect().left ?? -1,
                  bullet: section.querySelector('[data-part="summary-bullet"]')?.getBoundingClientRect().left ?? -1,
                  rule,
                }))
              }),
            )
            assert.strictEqual(edges.length, 3, 'three sections to measure')
            for (const edge of edges) {
              assert.closeTo(edge.bullet, edge.title, 1, `a bullet sits on its heading’s left edge (${String(edge.bullet)} against ${String(edge.title)})`)
              if (viewport.touch === true)
                assert.isAtLeast(edge.bullet - edge.rule, 8, `the edge keeps 8 px from the rule (${String(edge.bullet - edge.rule)})`)
            }
            if (viewport.touch === true) {
              for (const height of yield* heights(page, '[data-part="summary-point"] button')) {
                assert.isAtLeast(height, 44, 'a point is 44 px on a phone')
              }
            }
            yield* scrolledTo(head)
            const opened = yield* blockHeights(page)
            if (viewport.touch === true) {
              // Ten points, 44 px each, must not eat the phone: 577 px with their bullets, from 644 px before.
              assert.isBelow(opened[0]?.block ?? 0, 600, `the opened notes take ${String(opened[0]?.block)} px of a phone screen`)
              // No count splits across two lines: a number never ends a line without its word.
              const split = yield* Effect.promise(() =>
                page.locator('[data-part="summary-count"]').evaluateAll(nodes => nodes.filter(node => node.getClientRects().length !== 1).length),
              )
              assert.strictEqual(split, 0, 'every count stays on one line')
              assert.strictEqual(folded[0]?.row, 44, 'the folded row is one 44 px target')
            }
            yield* paths.shoot(page, `summary-notes/${viewport.name}-03-sections.png`)

            // A point that names its message opens it, from the keyboard: the first message of the thread, five screens up.
            const point = page.locator('[data-part="summary-point"] button[data-seq]').first()
            assert.strictEqual(
              yield* Effect.promise(() => point.innerText()),
              'Finance wants a CSV export of the invoices list.',
              'the first point reads its own words, without the seq it was written with',
            )
            yield* Effect.promise(() => point.focus())
            yield* pressKey(page, 'Enter')
            const inside = yield* settled(page, page.locator('#messages [data-message-id]', { hasText: questions[0]! }))
            assert.isTrue(inside, 'the message the first point names is in the pane after Enter')
            yield* paths.shoot(page, `summary-notes/${viewport.name}-04-point.png`)

            yield* Effect.promise(() => page.close())
          }

          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // One dev server, twelve turns, two compactions and every width drawn in a real browser: it measures boxes.
      180_000,
    )
  })
})
