import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@notrecode/kernel-test/child'
import type { Page } from '@playwright/test'
import { Effect, Schema } from 'effect'
import { fill, openSession, platform, pressKey, seeVisible, text, type Viewport } from '@notrecode/web-testing'

/**
 * V149's browser proof: two people and an agent edit one space page at once.
 *
 * Two browser contexts hold two participants of their own (the dev entry's `?as=` token, as the composer's cursor proof
 * does), open the same page in the Spaces panel and both type. Ada saves first; a scripted agent turn then appends
 * through `spaces.page.append`; Bea saves last, with the version she read before either write, so the panel refuses her
 * save instead of overwriting the newer page — the conflict it draws is what keeps Ada's line and the agent's line. Bea
 * reads again and saves on top, and all three edits end in one text in both browsers and in `spaces.page.read`, with a
 * history naming three authors.
 *
 * The fixtures and the agent's write are the app's own door (`spaces.create`, `spaces.page.create`,
 * `messages.send` + `agent.run`); the agent holds `spaces.page.append` because the dev session configures its one agent
 * with the demo tools alone, so the test grants the tool the way an installation does (`config.set`), then lets the
 * scripted turn call it. Nothing is clicked into a state a person would not reach.
 *
 * Screenshots under `apps/web/artifacts/` (desktop and phone) with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const baseText = '# Plan\n\nShip the launch.\n'
const adaLine = 'Ada: I wrote the checklist.'
const beaLine = 'Bea: I added a second step.'
const agentLine = 'Agent: risks listed.'

/** The space a run edits: one per viewport, so a run starts from a page the other run never touched. */
const spaceTitle = (viewport: Viewport) => `Launch ${viewport.name}`
/** Its slug, which the scripted turn below must name before the space exists: `launch-desktop`, `launch-phone`. */
const spaceSlug = (viewport: Viewport) => `launch-${viewport.name}`
const pagePath = (viewport: Viewport) => `${spaceSlug(viewport)}/plan`

/**
 * The scripted turns, one viewport's worth each: the agent appends to that run's page, then answers, as a real turn does
 * after a tool call.
 */
const script = JSON.stringify(
  viewports.flatMap(viewport => [
    { toolCalls: [{ name: 'spaces_page_append', params: { page: pagePath(viewport), text: agentLine } }] },
    { text: ['Appended the risks.'] },
  ]),
)

/**
 * The dev session's one agent carries the demo tools alone (`apps/web/src/server/profile.ts`); a page write is not one
 * of them. Granting it is a config write, the way an installation adds a tool, and the running runtime applies it.
 */
const grantPageAppend = (call: DoorCall) =>
  call('config.set', {
    key: 'agent-loop.agents',
    value: [{ id: 'default', tools: ['spaces.page.read', 'spaces.page.append'] }],
  })

/** The app's own door, as the page's connection calls it: every fixture is an operation, not simulated input. */
const door = (page: Page) =>
  Effect.gen(function* () {
    const server = yield* Effect.promise(() => page.locator('meta[name="notrecode-server"]').getAttribute('content'))
    const token = yield* Effect.promise(() => page.locator('meta[name="notrecode-token"]').getAttribute('content'))

    assert.isNotNull(server, 'the page carries its transport URL')
    assert.isNotNull(token, 'the page carries its token')
    return (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
  })

type DoorCall = (operation: string, input: Schema.Json) => ReturnType<typeof invokeOperation>

/** What the door answers, decoded at the call site with the contract's own Schema. */
const CreatedSpace = Schema.Struct({ space: Schema.Struct({ id: Schema.String, slug: Schema.String }) })
const PageView = Schema.Struct({ page: Schema.Struct({ path: Schema.String }), text: Schema.String, version: Schema.Int, rev: Schema.Int })
const PageHistory = Schema.Struct({
  revisions: Schema.Array(Schema.Struct({ rev: Schema.Int, author: Schema.String, kind: Schema.String, at: Schema.Int })),
})
const CreatedThread = Schema.Struct({ id: Schema.String })
const RunStarted = Schema.Struct({ runId: Schema.String, started: Schema.Boolean, state: Schema.String })

const decode = <A>(schema: Schema.Codec<A, unknown>, body: string) => Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(body)

/** One space with one page, written through the app's door: what the two panels open. */
const seed = (call: DoorCall, viewport: Viewport) =>
  Effect.gen(function* () {
    const created = yield* decode(CreatedSpace, yield* call('spaces.create', { title: spaceTitle(viewport), scope: { kind: 'team' } }))
    assert.strictEqual(created.space.slug, spaceSlug(viewport), 'the space slug is the one the scripted turn addresses')
    yield* call('spaces.page.create', { space: created.space.slug, title: 'Plan', text: baseText })
  })

/**
 * The agent's edit: a person's message on a thread, then the turn it starts, waited on. It runs synchronously (`wait`),
 * so nothing here polls or sleeps: when the call returns, the append has landed.
 */
const agentAppends = (call: DoorCall, viewport: Viewport) =>
  Effect.gen(function* () {
    const thread = yield* decode(CreatedThread, yield* call('threads.create', { title: `Co-editing ${viewport.name}` }))
    yield* call('messages.send', {
      thread: thread.id,
      parts: [{ _tag: 'Text', text: `Append the risks to ${pagePath(viewport)}` }],
    })
    const run = yield* decode(RunStarted, yield* call('agent.run', { threadId: thread.id, wait: true }))
    assert.strictEqual(run.state, 'completed', `the scripted agent's turn completed (state ${run.state})`)
  })

const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'

/** The panel, from the palette: a plugin-contributed kind is opened through the generic panel opener. */
const openSpaces = (page: Page) =>
  Effect.gen(function* () {
    yield* pressKey(page, `${modKey}+k`)
    yield* seeVisible(page, '#palette-input', 20_000)
    // A cold dev server transforms the island chunk on the first open, so the row appears once the palette is filled.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      yield* fill(page, '#palette-input', 'Open Spaces')
      const row = page.locator('#palette-list [role="option"][data-value="action:panel.open:spaces"]')
      const present = yield* Effect.promise(() =>
        row
          .first()
          .waitFor({ timeout: 20_000 })
          .then(
            () => true,
            () => false,
          ),
      )
      if (present) {
        yield* Effect.promise(() => row.first().click())
        break
      }
      if (attempt === 2) {
        const names = yield* Effect.promise(() => page.locator('#palette-list [role="option"]').allTextContents())
        assert.fail(`the palette lists no "Open Spaces" row: ${names.join(' | ')}`)
      }
    }
    yield* seeVisible(page, '#spaces-panel', 60_000)
  })

const clickOn = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().click())

/** A page's body as the panel draws it: a `pre` keeps the newline a body ends with, so trailing whitespace is dropped. */
const pageText = (page: Page) => Effect.map(text(page, '[data-page-text]'), value => value.replace(/\s+$/u, ''))

/** The body the panel does not draw, for a failure report: never a thrown locator error in place of the assertion. */
const anyPageText = (page: Page) =>
  Effect.promise(() =>
    page
      .locator('[data-page-text]')
      .first()
      .innerText()
      .then(
        value => value.replace(/\s+$/u, ''),
        () => '(no page text)',
      ),
  )

/** Opens one page of the tree; an already-open page re-reads it, which is how a person picks up what changed. */
const openPage = (page: Page, path: string) =>
  Effect.gen(function* () {
    yield* clickOn(page, `[data-page-open="${path}"]`)
    yield* seeVisible(page, `[data-spaces-page="${path}"]`, 30_000)
  })

/** The panel's own readout: `Saved: the page is at revision N.`, whose N is the revision the read named. */
const savedRev = (page: Page) =>
  Effect.gen(function* () {
    const notice = page
      .locator('#spaces-notice')
      .filter({ hasText: /Saved: the page is at revision \d+\./u })
      .first()
    const shown = yield* Effect.promise(() =>
      notice.waitFor({ timeout: 20_000 }).then(
        () => true,
        () => false,
      ),
    )
    if (!shown) {
      const drawn = yield* Effect.promise(() =>
        page
          .locator('#spaces-notice')
          .innerText()
          .then(
            value => value,
            () => '(none)',
          ),
      )
      const error = yield* Effect.promise(() =>
        page
          .locator('[data-spaces-error]')
          .innerText()
          .then(
            value => value,
            () => '(none)',
          ),
      )
      assert.fail(`the save was never confirmed: notice "${drawn}", error "${error}"`)
    }
    const line = yield* Effect.promise(() => notice.innerText())

    const revision = /revision (?<rev>\d+)\./u.exec(line)?.groups?.['rev']
    assert.isDefined(revision, `the notice names the revision: ${line}`)
    return Number(revision)
  })

/**
 * The refusal a stale save earns. A save that went through instead is the failure this proof exists for: the panel would
 * have overwritten whoever wrote in between, so the message says so rather than timing out on a missing locator.
 */
const seeConflict = (page: Page) =>
  Effect.gen(function* () {
    const refusal = page.locator('[data-page-conflict]').first()
    const shown = yield* Effect.promise(() =>
      refusal.waitFor({ timeout: 20_000 }).then(
        () => true,
        () => false,
      ),
    )
    const notice = yield* Effect.promise(() =>
      page
        .locator('#spaces-notice')
        .innerText()
        .then(
          value => value,
          () => '(none)',
        ),
    )
    if (!shown) assert.fail(`the stale save was not refused (notice "${notice}"): it overwrote the newer page`)
    assert.include(yield* Effect.promise(() => refusal.innerText()), 'The page changed since you opened it')
  })

/** Waits for a page's body to hold a line, then reports what it held instead of a bare locator timeout. */
const seePageHolds = (page: Page, needle: string) =>
  Effect.gen(function* () {
    const seen = yield* Effect.promise(() =>
      page
        .waitForFunction(wanted => (document.querySelector('[data-page-text]')?.textContent ?? '').includes(wanted), needle, { timeout: 30_000 })
        .then(
          () => true,
          () => false,
        ),
    )
    if (seen) return
    assert.fail(`the panel never showed "${needle}": it still holds "${yield* anyPageText(page)}"`)
  })

/** A phone lifts every control to the 44 px touch target (`button-classes.ts`, `press.phone`). */
const seeTouchTarget = (page: Page, selector: string) =>
  Effect.gen(function* () {
    const box = yield* Effect.promise(() => page.locator(selector).first().boundingBox())
    assert.isNotNull(box, `${selector} is drawn before it is measured`)
    assert.isAtLeast(box.height, 44, `${selector} keeps a 44 px target on a phone (height ${box.height})`)
  })

describe('Spaces: two people and an agent edit one page at once', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'keeps all three edits, refuses the stale save and lists three authors, at 1280 and 390',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script, {
            // `spaces` is off by default and a page body lives in `drafts`: both are on for this session. The second
            // participant is the co-editing proof's other person, served through `?as=bea`.
            env: {
              NOTRECODE_WEB_ENABLE: 'spaces,drafts',
              NOTRECODE_WEB_SECOND_PARTICIPANT: 'bea',
              NOTRECODE_WEB_SECOND_TOKEN: 'web-test-bea',
            },
          })

          for (const viewport of viewports) {
            const ada = yield* open(viewport)
            const bea = yield* open(viewport, { as: 'bea' })
            const call = yield* door(ada)
            const beaCall = yield* door(bea)
            const adaToken = yield* Effect.promise(() => ada.locator('meta[name="notrecode-token"]').getAttribute('content'))
            const beaToken = yield* Effect.promise(() => bea.locator('meta[name="notrecode-token"]').getAttribute('content'))
            assert.notStrictEqual(adaToken, beaToken, 'the two browsers hold two participants of their own')

            yield* grantPageAppend(call)
            yield* seed(call, viewport)

            // Both people open the same page, and both type before either saves: two drafts of one page.
            yield* openSpaces(ada)
            yield* openPage(ada, pagePath(viewport))
            yield* openSpaces(bea)
            yield* openPage(bea, pagePath(viewport))
            yield* fill(ada, '[data-page-draft]', `${baseText}${adaLine}\n`)
            yield* fill(bea, '[data-page-draft]', `${baseText}${beaLine}\n`)
            yield* paths.shoot(ada, `spaces-coedit-${viewport.name}-01-ada-draft.png`)

            // Ada saves with the version her read returned: the page (created at revision 1) is now at revision 2.
            yield* clickOn(ada, '[data-page-save]')
            const adaRev = yield* savedRev(ada)
            assert.strictEqual(adaRev, 2, 'the first person to save writes the second revision of the page')
            assert.include(yield* pageText(ada), adaLine)

            // The agent appends through the operation, while Bea still holds the version she read.
            yield* agentAppends(call, viewport)
            const afterAgent = yield* decode(PageView, yield* call('spaces.page.read', { page: pagePath(viewport) }))
            assert.include(afterAgent.text, adaLine, 'the agent edits the page a person just wrote')
            assert.include(afterAgent.text, agentLine, 'the agent line is one append, not a rewrite')
            assert.notInclude(afterAgent.text, beaLine, 'nothing of Bea’s is on the page yet')
            assert.strictEqual(afterAgent.rev, adaRev + 1, 'the append is the revision after Ada’s save')

            // Bea saves last, carrying the version she read before either write: refused, and nothing is overwritten.
            yield* clickOn(bea, '[data-page-save]')
            yield* seeConflict(bea)
            assert.strictEqual(yield* pageText(bea), baseText.replace(/\s+$/u, ''), 'the text Bea read is what she still shows')
            yield* paths.shoot(bea, `spaces-coedit-${viewport.name}-02-bea-conflict.png`)

            // Bea reads again — the newer page, with Ada's line and the agent's — and saves her own line on top.
            yield* openPage(bea, pagePath(viewport))
            yield* seePageHolds(bea, agentLine)
            const reread = yield* pageText(bea)
            yield* fill(bea, '[data-page-draft]', `${reread}\n${beaLine}\n`)
            yield* clickOn(bea, '[data-page-save]')
            const beaRev = yield* savedRev(bea)
            assert.strictEqual(beaRev, adaRev + 2, 'the append is one revision and Bea’s save the next one after it')

            // Ada reads the page again: her line, the agent's and Bea's are all in it, once each, in the order taken.
            yield* openPage(ada, pagePath(viewport))
            yield* seePageHolds(ada, beaLine)
            const final = yield* pageText(ada)
            for (const line of [adaLine, agentLine, beaLine]) {
              assert.include(final, line, `${line} survives both other writers`)
              assert.strictEqual(final.split(line).length - 1, 1, `${line} is not doubled by the merge`)
            }
            assert.isBelow(final.indexOf(adaLine), final.indexOf(agentLine), 'the page keeps the order it took the edits in')
            assert.isBelow(final.indexOf(agentLine), final.indexOf(beaLine))
            // Bea's own panel holds the text she saved: both browsers end on one text.
            assert.strictEqual(yield* pageText(bea), final, 'both browsers hold one text')
            yield* paths.shoot(ada, `spaces-coedit-${viewport.name}-03-final-ada.png`)
            yield* paths.shoot(bea, `spaces-coedit-${viewport.name}-04-final-bea.png`)

            // The operation itself says the same thing, so the panel's claim is not the page's only witness.
            const read = yield* decode(PageView, yield* call('spaces.page.read', { page: pagePath(viewport) }))
            assert.strictEqual(read.text.replace(/\s+$/u, ''), final, 'spaces.page.read holds the text both browsers show')
            for (const line of [adaLine, agentLine, beaLine]) assert.strictEqual(read.text.split(line).length - 1, 1)
            const readByBea = yield* decode(PageView, yield* beaCall('spaces.page.read', { page: pagePath(viewport) }))
            assert.strictEqual(readByBea.text.replace(/\s+$/u, ''), final, 'the second participant reads the same page')

            // History: one revision per writer, so three authors — the two people and the agent.
            const history = yield* decode(PageHistory, yield* call('spaces.page.history', { page: pagePath(viewport) }))
            const authors = [...new Set(history.revisions.map(revision => revision.author))]
            assert.strictEqual(authors.length, 3, `three authors: ${authors.join(', ')}`)
            assert.include(authors, 'bea', 'one author is the second person')
            assert.isTrue(
              authors.some(author => author.startsWith('agent:')),
              `one author is the agent: ${authors.join(', ')}`,
            )
            assert.deepStrictEqual(
              history.revisions.map(revision => revision.kind),
              ['agent', 'agent', 'agent', 'agent'],
              'every writer here is a whole-body or append write, which the history files as an agent edit',
            )
            assert.strictEqual(history.revisions[0]?.rev, beaRev, 'the newest revision is Bea’s save')

            // The panel's history sheet names those authors too: the proof reads the page, not only the operation.
            yield* clickOn(ada, '[data-page-history-open]')
            yield* seeVisible(ada, '[data-history-list]', 30_000)
            const rows = yield* Effect.promise(() => ada.locator('[data-revision]').allInnerTexts())
            assert.strictEqual(rows.length, history.revisions.length, 'the sheet lists every revision')
            for (const author of authors) assert.include(rows.join('\n'), author, `the sheet names ${author}`)

            // A phone taps: the actions that change a page are 44 px targets there, and the page never scrolls sideways.
            if (viewport.touch === true) {
              yield* seeTouchTarget(bea, '[data-page-save]')
              yield* seeTouchTarget(ada, '[data-page-history-open]')
              const overflow = yield* Effect.promise(() =>
                bea.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth })),
              )
              assert.strictEqual(overflow.scroll, overflow.client, 'the page does not scroll sideways at 390 px')
            }

            yield* Effect.promise(() => bea.close())
            yield* Effect.promise(() => ada.close())
          }

          assert.deepStrictEqual(pageErrors, [], 'no page errors on any page')
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + kernel) and Chromium, then two viewports of two browsers, two saves, a conflict, a
      // few reads and a scripted turn each: the first palette open waits for Vite to transform the island chunk.
      240_000,
    )
  })
})
