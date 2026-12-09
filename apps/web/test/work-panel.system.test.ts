import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { jj } from '@maocode/kernel-test/child'
import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { writeScreenshotReported } from './screenshot-write.ts'
import { fill, openSession, platform, pressKey, seeAttached, seeText, type Viewport, waitStep } from './dev-session.ts'

/**
 * The Workstreams panel and the thread's Workstream card on the real dev app, at 1280 and 390 px
 * (docs/research/workstream-panel-2026-12-08.md), over a scratch jj repository whose trunk landed two items and an ask with
 * `Work-Done` and `Changelog:` trailers, with one built commit off trunk, a decision waiting for the person, two threads
 * working on it, and the repository's own 182-line open-work ledger (`**NOT STARTED** what — where` lines) so the list
 * is as long and as worded as the owner's.
 *
 * Before any thread exists the fresh installation already offers it: `workstream` ships on, and the plugin declares the
 * palette's "Open Workstreams" row next to the panel it opens (daily-driver report 2026-12-08, H2). After, the list
 * groups the rows by stage with each row's status in its own column and its title clean, a row opens its peek over the
 * list without narrowing it, j/k walk the rows and Escape closes the peek, Needs you narrows to the two asks the person
 * owes, the board draws a column per stage on a desktop, the changelog lists the landed lines, and the thread's card
 * shows its plan's items with their stage.
 *
 * Evidence: `plugins/workstream/artifacts/`, refreshed with `MAOCODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'
const cli = `${import.meta.dirname}/../../cli/src/main.ts`

const mao = (options: { readonly home: string; readonly cwd: string; readonly args: ReadonlyArray<string> }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const [code, stdout, stderr] = yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(globalThis.process.execPath, [cli, ...options.args], {
            cwd: options.cwd,
            env: { HOME: options.home, MAOCODE_HOME: options.home, MAOCODE_PROJECT: options.cwd, MAOCODE_OPEN: '0' },
            extendEnv: false,
            stdin: 'ignore',
          }),
        )
        return yield* Effect.all(
          [handle.exitCode, handle.stdout.pipe(Stream.decodeText, Stream.mkString), handle.stderr.pipe(Stream.decodeText, Stream.mkString)],
          { concurrency: 'unbounded' },
        )
      }),
    )
    if (Number(code) !== 0) return yield* Effect.die(new Error(`mao ${options.args.join(' ')} exited ${Number(code)}: ${stderr}`))
    return stdout
  })

const git = (args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(ChildProcess.make('git', [...args], { stdin: 'ignore' }))
      const code = Number(yield* handle.exitCode)
      if (code !== 0) return yield* Effect.die(new Error(`git ${args.join(' ')} exited ${code}`))
    }),
  )

const front = (lines: ReadonlyArray<string>) => ['---', ...lines, '---', ''].join('\n')

const asksFile = (landedRev: string) =>
  [
    front(['work: workstream', 'id: ws000003']),
    '# Asks',
    '',
    `- [ ] Reveal a file in Finder from its row ^ak000001 state:landed seen:#3 rev:${landedRev}`,
    '- [ ] Diffs: a folder tree or a flat list ^ak000002 state:decided seen:#7 answer:#9 owner:person',
    '- [ ] Thread titles are too long on a phone ^ak000003 state:answered seen:#4 answer:#5',
    '- [ ] Dark mode for diagrams ^ak000004 state:open seen:#11',
    '',
  ].join('\n')

const ThreadCreated = Schema.Struct({ id: Schema.String })
const decodeThread = Schema.decodeUnknownEffect(Schema.fromJsonString(ThreadCreated))

/** A jj repository whose `main` is trunk: two items and an ask landed with trailers, one item built off trunk. */
const seedRepository = (project: string, root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const work = path.join(project, 'plans', 'work')
    yield* fs.makeDirectory(work, { recursive: true })
    for (const name of ['maocode-roadmap.md', 'open-work-2026-12-07.md']) yield* fs.copyFile(path.join(root, 'plans', 'work', name), path.join(work, name))
    const run = (args: ReadonlyArray<string>) => jj({ args: [...args], cwd: project })
    yield* run(['git', 'init'])
    yield* fs.writeFileString(path.join(work, 'files.md'), `${front(['work: workstream', 'id: ws000001'])}# Files panel\n`)
    yield* fs.writeFileString(
      path.join(work, 'files-highlight.md'),
      `${front(['work: plan', 'id: pn000001', 'workstream: ws000001'])}# Highlighting\n\n- [ ] Highlighted lines stay lit while you scroll ^tm000001\n- [ ] Wrap long lines ^tm000002\n- [ ] A minimap beside the scrollbar ^tm000003\n- [ ] Sticky scroll headers ^tm000004\n`,
    )
    yield* fs.writeFileString(
      path.join(work, 'terminal.md'),
      `${front(['work: workstream', 'id: ws000002'])}# Terminal\n\n- [ ] Split panes ^tm000005\n- [ ] Copy a selection without a menu ^tm000006\n`,
    )
    yield* fs.writeFileString(path.join(work, 'asks.md'), asksFile('0000000'))
    yield* run(['commit', '-m', 'docs(plans): seed the work files'])
    yield* fs.writeFileString(path.join(project, 'highlight.txt'), 'lit\n')
    yield* run(['commit', '-m', 'feat(files): keep highlighted lines lit\n\nWork-Done: tm000001\nChangelog: Highlighted lines stay lit while you scroll'])
    yield* fs.writeFileString(path.join(project, 'terminal.txt'), 'copy\n')
    yield* run(['commit', '-m', 'feat(terminal): copy a selection without a menu\n\nWork-Item: tm000006\nChangelog: Selecting text in the terminal copies it'])
    yield* fs.writeFileString(path.join(project, 'finder.txt'), 'reveal\n')
    yield* run(['commit', '-m', "feat(files): reveal a file in Finder\n\nChangelog: Reveal a file in Finder from its row\nChangelog: Copy a file's path"])
    const landed = (yield* run(['log', '--no-graph', '-r', '@-', '-T', 'commit_id.short(12)'])).trim()
    yield* fs.writeFileString(path.join(work, 'asks.md'), asksFile(landed))
    yield* run(['commit', '-m', 'docs(work): record the landed ask\n\nChangelog: none'])
    yield* run(['bookmark', 'create', 'main', '-r', '@-'])
    // trunk() is `main@origin`: a bare remote holds the landed line, as a real repository's origin does.
    const remote = path.join(project, '..', 'origin.git')
    yield* git(['init', '--bare', '-q', remote])
    yield* run(['git', 'remote', 'add', 'origin', remote])
    yield* run(['git', 'push', '-b', 'main'])
    yield* fs.writeFileString(path.join(project, 'wrap.txt'), 'wrap\n')
    yield* run(['describe', '-m', 'feat(files): wrap long lines\n\nWork-Done: tm000002'])
    yield* run(['new', 'main'])
  })

const openWork = (page: Page) =>
  Effect.gen(function* () {
    yield* pressKey(page, `${modKey}+k`)
    yield* seeAttached(page, '#palette-input')
    yield* fill(page, '#palette-input', 'Open Workstreams')
    // One palette row whose words are the panel's own; its key follows the shell's action scheme.
    const row = page.locator('#palette-list [role="option"]', { hasText: 'Open Workstreams' }).first()
    yield* Effect.promise(() => row.waitFor({ timeout: 15_000 }))
    yield* Effect.promise(() => row.click())
    yield* seeAttached(page, '#work-panel [data-work-list]')
  })

const shoot = (options: { readonly fs: FileSystem.FileSystem; readonly path: Path.Path; readonly directory: string }) => (page: Page, name: string) =>
  Effect.gen(function* () {
    if (globalThis.process?.env.MAOCODE_SCREENSHOTS !== '1') return
    yield* options.fs.makeDirectory(options.directory, { recursive: true })
    // The pointer rests off the content, so no row shows a hover it was never given.
    yield* Effect.promise(() => page.mouse.move(0, 0))
    const bytes = yield* Effect.promise(() => page.screenshot({ fullPage: true, animations: 'disabled', style: '#foldkit-devtools { display: none }' }))
    yield* writeScreenshotReported({ file: options.path.join(options.directory, name), bytes })
  })

const click = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().click())

/** A filter or view control: in the toolbar on a desktop, behind the Filters bottom sheet on a phone, which closes after. */
const pick = (page: Page, selector: string) =>
  Effect.gen(function* () {
    const phone = (page.viewportSize()?.width ?? 1280) < 768
    if (!phone) return yield* click(page, selector)
    if ((yield* Effect.promise(() => page.locator('[data-work-filters-layer]').count())) === 0) yield* click(page, '[data-work-filters]')
    yield* click(page, `[data-work-filters-sheet="true"] ${selector}`)
    yield* click(page, '[data-work-filters-sheet="true"] [aria-label="Close filters"]')
  })

describe('web: the Workstreams panel and the thread Workstream card', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'shows every item and ask by stage, the person’s asks, the board, the changelog and the thread’s card',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const { open, pageErrors, home } = yield* openSession('[]')
          const project = path.join(home, '..', 'project')
          yield* fs.makeDirectory(project, { recursive: true })
          const root = path.resolve(import.meta.dirname, '..', '..', '..')
          yield* seedRepository(project, root)
          const at = { home, cwd: project }
          const workShot = shoot({ fs, path, directory: path.join(root, 'plugins', 'workstream', 'artifacts') })

          // A fresh installation: the panel is already there, one action away, before any thread or work file exists.
          const fresh = yield* open(viewports[0] ?? { name: 'desktop', width: 1280, height: 800 })
          yield* waitStep({ page: fresh, step: 'the plugins loaded', locator: fresh.locator('[data-plugins="loaded"]') })
          yield* pressKey(fresh, `${modKey}+k`)
          yield* fill(fresh, '#palette-input', 'Open Workstreams')
          const freshRow = fresh.locator('#palette-list [role="option"]', { hasText: 'Open Workstreams' }).first()
          yield* waitStep({ page: fresh, step: 'Open Workstreams on a fresh installation', locator: freshRow })
          yield* workShot(fresh, 'work-desktop-00-open-work.png')
          yield* pressKey(fresh, 'Escape')
          yield* Effect.promise(() => fresh.close())

          const sticky = (yield* decodeThread(yield* mao({ ...at, args: ['threads', 'new', 'Sticky scroll headers', '--json'] }))).id
          const highlight = (yield* decodeThread(yield* mao({ ...at, args: ['threads', 'new', 'Highlighting pass', '--json'] }))).id
          const wrap = (yield* decodeThread(yield* mao({ ...at, args: ['threads', 'new', 'Wrap long lines', '--json'] }))).id
          yield* mao({ ...at, args: ['workstream', 'link', '--thread', sticky, '--nodes', '["tm000004"]', '--root', project] })
          yield* mao({ ...at, args: ['workstream', 'link', '--thread', highlight, '--nodes', '["pn000001"]', '--root', project] })
          // A second item with a thread, so a sheet's Related rows can show the way into one (council round 8).
          yield* mao({ ...at, args: ['workstream', 'link', '--thread', wrap, '--nodes', '["tm000002"]', '--root', project] })

          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* openWork(page)
            yield* seeText(page, '[data-work-group="landed"]', 'Landed')
            yield* seeText(page, '[data-work-needs="close"]', 'You')
            // The plan most rows share is named once in the page header; a row from another plan keeps its own source.
            if (viewport.width >= 768) {
              yield* seeText(page, '[data-panel-header]', 'Open work ledger, 2026-12-07')
              assert.strictEqual(
                yield* Effect.promise(() => page.locator('[data-work-row="n3khr430"] [data-work-source]').count()),
                0,
                'a row on the shared plan does not repeat its name',
              )
              yield* seeText(page, '[data-work-row="ak000004"] [data-work-source]', 'Asks')
              // The plan label is packed right with the row's other cells, so no dead band opens beside it (council round 9).
              const fromRight = yield* Effect.promise(() =>
                page.locator('[data-work-row="ak000004"]').evaluate(row => {
                  const label = row.querySelector('[data-work-source]')
                  return label === null ? -1 : row.getBoundingClientRect().right - label.getBoundingClientRect().right
                }),
              )
              assert.ok(fromRight >= 0 && fromRight < 400, `the plan label sits in the right cluster (${String(fromRight)} px from the edge)`)
              // The thread holding a row is its owner: its mark and its name in the owner column (council round 11).
              yield* seeAttached(page, '[data-work-row="tm000004"] [data-work-owner] [data-work-avatar]')
            }
            // A landed row carries its commit's age; the seed's commits are minutes old at most, however slow the host.
            yield* seeAttached(page, '[data-work-row="tm000001"] [data-work-age]')
            const landedAge = yield* Effect.promise(() => page.locator('[data-work-row="tm000001"] [data-work-age]').innerText())
            assert.match(landedAge, /^(now|\d+m)$/u, `a landed row says its commit's age (${landedAge})`)
            // A queued row with no date says its place in the plan, so its right column is never blank.
            if (viewport.width >= 768) {
              const place = yield* Effect.promise(() => page.locator('[data-work-row="n3khr430"] [data-work-place]').innerText())
              assert.match(place, /^#\d+ in plan$/u, `a queued row says its place (${place})`)
            }
            // Beside its plan's name a queued row says `#4 in plan` (`Asks · #4 in plan` on a phone).
            yield* seeText(page, '[data-work-row="ak000004"] [data-work-place]', 'in plan')
            yield* seeText(page, '[data-work-more="queued"]', 'more')
            // The Filter field is as tall as the control beside it: the view switch on a desktop, the Filters button on a phone.
            const heights = yield* Effect.promise(() =>
              page.evaluate(phone => {
                const search = document.querySelector('[data-work-search]')
                const beside = phone ? document.querySelector('[data-work-filters]') : document.querySelector('[data-work-view="list"]')?.parentElement
                return [search?.getBoundingClientRect().height ?? 0, beside?.getBoundingClientRect().height ?? -1]
              }, viewport.width < 768),
            )
            assert.strictEqual(heights[0], heights[1], `the Filter field matches the control beside it (${heights.join(' vs ')})`)
            if (viewport.width < 768) {
              // A phone keeps its controls on one row: the Filter field and the Filters button (council round 10).
              const rows = yield* Effect.promise(() =>
                page.evaluate(() => {
                  const search = document.querySelector('[data-work-search]')?.getBoundingClientRect()
                  const button = document.querySelector('[data-work-filters]')?.getBoundingClientRect()
                  return search === undefined || button === undefined ? -1 : Math.abs(search.top - button.top)
                }),
              )
              assert.strictEqual(rows, 0, 'the Filter field and the Filters button share one row')
            }
            yield* seeAttached(page, '[data-work-row="tm000002"][data-work-stage="built"]')
            yield* seeAttached(page, '[data-work-row="tm000004"][data-work-stage="in-progress"]')
            // A ledger line reads `**NOT STARTED** Images reach … (B2) — queue C; no workspace`: the row shows its words
            // and never the author's status beside the stage.
            yield* seeText(page, '[data-work-row="n3khr430"] [data-work-text]', 'Images reach Claude Code and Codex turns (B2)')
            assert.strictEqual(
              yield* Effect.promise(() => page.locator('[data-work-row="n3khr430"] [data-work-status]').innerText()),
              '',
              'no row repeats the author status',
            )
            const raw = yield* Effect.promise(() => page.locator('[data-work-list]').innerText())
            assert.notInclude(raw, '**', 'no row shows the Markdown it was written in')
            assert.notInclude(raw, 'Not started', 'no row repeats the author status')
            yield* workShot(page, `work-${viewport.name}-01-list.png`)

            // The sheet docks at the body's right edge: the rows give it their right, so a long title stops before it.
            const title = page.locator('[data-work-row="p5b6ng1z"] [data-work-text]')
            yield* click(page, '[data-work-row="n3khr430"]')
            yield* seeAttached(page, '[data-work-detail="n3khr430"]')
            // The sheet keeps only the properties that have a value, and its note drops the title it repeats.
            yield* seeText(page, '[data-work-detail="n3khr430"] [data-work-fact="stage"]', 'Queued')
            // The page header already names the plan, so the sheet does not repeat it as a row.
            assert.strictEqual(
              yield* Effect.promise(() => page.locator('[data-work-detail="n3khr430"] [data-work-fact="plan"]').count()),
              0,
              'no Plan row when the header names the plan',
            )
            // Copy id is a small header action on every viewport, not the sheet's main verb (council round 9).
            assert.isTrue(yield* Effect.promise(() => page.locator('[data-work-detail="n3khr430"] [data-work-action="copy-id"]').isVisible()))
            yield* seeAttached(page, '[data-work-detail="n3khr430"] [data-work-props] [data-work-fact="stage"]')
            // Related rows fill the sheet with the plan it belongs to, at most three, each title given the row's full width
            // (council round 8: a 370 px sheet cut every title) and a way into the item's thread when it has one.
            assert.strictEqual(
              yield* Effect.promise(() => page.locator('[data-work-detail="n3khr430"] [data-work-related]').count()),
              3,
              'three related rows of the same plan',
            )
            // A Related row reads like a list row: one line, its title ellipsized before the stage (council round 10).
            const tall = yield* Effect.promise(() =>
              page
                .locator('[data-work-detail="n3khr430"] [data-work-related-title]')
                .evaluateAll(nodes => nodes.filter(node => node.getBoundingClientRect().height > 24).length),
            )
            assert.strictEqual(tall, 0, 'every related title keeps to one line')
            // Every labelled value keeps to one line: a long one ellipsizes inside its pair (council round 11).
            const tallProps = yield* Effect.promise(() =>
              page
                .locator('[data-work-detail="n3khr430"] [data-work-props] [data-work-fact]')
                .evaluateAll(nodes => nodes.filter(node => getComputedStyle(node).whiteSpace !== 'nowrap' || node.getBoundingClientRect().height > 48).length),
            )
            assert.strictEqual(tallProps, 0, 'every property value keeps to one line')
            assert.strictEqual(
              yield* Effect.promise(() => page.locator('[data-work-detail="n3khr430"] [data-work-fact="commits"]').count()),
              0,
              'no em dash row for a property the item lacks',
            )
            assert.strictEqual(
              yield* Effect.promise(() => page.locator('[data-work-detail="n3khr430"] [data-work-fact="age"]').count()),
              0,
              'no em dash row for an unknown age',
            )
            // Under the grid, the ledger line's own words without its title, as prose.
            yield* seeText(page, '[data-work-detail="n3khr430"] [data-work-detail-note]', 'queue C; no workspace')
            if (viewport.width >= 768) {
              // The row's own box runs to the sheet's edge: with the meta column folded there, a long title ellipsizes right
              // at the cut instead of a column short of it.
              const edge = yield* Effect.promise(() =>
                title.evaluate(node => {
                  const sheet = document.querySelector('[data-work-sheet="true"]')
                  const row = node.closest('[data-work-row]')
                  return sheet === null || row === null ? -1 : sheet.getBoundingClientRect().left - row.getBoundingClientRect().right
                }),
              )
              assert.ok(edge >= -1, `a row under the open sheet ends at its edge (${String(edge)} px past it)`)
              assert.ok(edge <= 24, `a row runs to the sheet edge, not a meta column short of it (${String(edge)} px)`)
              // The sheet never covers the meta: the rows keep a narrow one (owner's mark, age) left of its edge (council round 11).
              const metaPast = yield* Effect.promise(() =>
                page.locator('[data-work-row="n3khr430"] [data-work-row-meta]').evaluate(meta => {
                  const sheet = document.querySelector('[data-work-sheet="true"]')?.getBoundingClientRect().left ?? 0
                  return meta.getBoundingClientRect().right - sheet
                }),
              )
              assert.ok(metaPast <= 1, `the narrow meta ends before the sheet (${String(metaPast)} px past it)`)
            }
            yield* workShot(page, `work-${viewport.name}-02-peek.png`)
            yield* pressKey(page, 'j')
            yield* seeAttached(page, '[data-work-detail="p5b6ng1z"]')
            yield* pressKey(page, 'Escape')
            yield* waitStep({ page, step: 'the peek closed', locator: page.locator('[data-work-row="p5b6ng1z"][data-caret="true"]') })
            assert.strictEqual(yield* Effect.promise(() => page.locator('[data-work-detail]').count()), 0)

            // A Related row whose item has a thread offers the way into it, beside the stage it sits at.
            yield* click(page, '[data-work-row="tm000004"]')
            yield* seeAttached(page, '[data-work-detail="tm000004"] [data-work-related-thread]')
            assert.strictEqual(
              yield* Effect.promise(() => page.locator('[data-work-detail="tm000004"] [data-work-related-thread]').first().getAttribute('data-tip')),
              'Open in thread',
            )
            yield* pressKey(page, 'Escape')
            yield* waitStep({ page, step: 'the related sheet closed', locator: page.locator('[data-work-detail]'), state: 'detached' })

            if (viewport.width < 768) {
              yield* click(page, '[data-work-filters]')
              yield* seeAttached(page, '[data-work-filters-sheet="true"] [data-work-needs-filter]')
              yield* workShot(page, `work-${viewport.name}-07-filters.png`)
            }
            yield* pick(page, '[data-work-needs-filter]')
            yield* seeAttached(page, '[data-work-row="ak000002"]')
            yield* click(page, '[data-work-row="ak000001"]')
            yield* seeAttached(page, '[data-work-detail="ak000001"] [data-work-footer-action="close-ask"]')
            yield* seeText(page, '[data-work-detail="ak000001"] [data-work-on-trunk="true"]', 'on trunk')
            // The header never repeats the footer's verbs (council round 11): Close and Decline are words in the footer only.
            assert.strictEqual(yield* Effect.promise(() => page.locator('[data-work-detail="ak000001"] [data-work-action="close-ask"]').count()), 0)
            assert.isTrue(yield* Effect.promise(() => page.locator('[data-work-actions="footer"] [data-work-footer-action="close-ask"]').isVisible()))
            // Close ask and Decline share the footer's width: full-width targets.
            const footerWidths = yield* Effect.promise(() =>
              page
                .locator('[data-work-actions="footer"] [data-work-footer-action]')
                .evaluateAll(nodes => nodes.map(node => Math.round(node.getBoundingClientRect().width))),
            )
            assert.ok(Math.abs((footerWidths[0] ?? 0) - (footerWidths[1] ?? -9)) <= 1, `the footer's verbs share its width (${footerWidths.join(', ')})`)
            yield* workShot(page, `work-${viewport.name}-03-needs-you.png`)
            // A phone's peek leaves by its labelled Back; a desktop's by its ×.
            yield* click(page, viewport.width >= 768 ? '[data-work-action="close-detail"] button' : '[data-work-action="back"]')
            yield* pick(page, '[data-work-needs-filter]')

            if (viewport.width >= 768) {
              yield* click(page, '[data-work-view="board"]')
              yield* seeAttached(page, '[data-work-column="built"] [data-work-card="tm000002"]')
              // Each lane says what it waits on, and a card carries its own state only when it adds to the lane.
              yield* seeText(page, '[data-work-column="built"]', 'waits on the land')
              // A card's state is folded into its kind chip, the list's own language (council round 11).
              yield* seeText(page, '[data-work-card="ak000002"] [data-work-kind]', 'decided')
              assert.strictEqual(yield* Effect.promise(() => page.locator('[data-work-card="tm000002"] [data-work-kind]').count()), 0)
              // Every card has its owner slot at the same top-right spot.
              assert.strictEqual(
                yield* Effect.promise(() => page.locator('[data-work-card-owner]').count()),
                yield* Effect.promise(() => page.locator('[data-work-card]').count()),
              )
              // A lane's Show N more comes after its last card, in the cards' flow, never over one (council round 10).
              assert.strictEqual(
                yield* Effect.promise(() => page.locator('[data-work-cards] [data-work-more]').count()),
                yield* Effect.promise(() => page.locator('[data-work-board] [data-work-more]').count()),
                'every Show N more sits inside its lane’s cards',
              )
              // A lane the right edge cuts fades out over 24 px, instead of ending as a clipped card.
              yield* seeAttached(page, '[data-work-board-fade]')
              assert.strictEqual(yield* Effect.promise(() => page.locator('[data-work-board-fade]').evaluate(node => getComputedStyle(node).width)), '24px')
              // A card's own title sets its height inside one clamp, so no card ends on a blank foot (council round 8):
              // the heights differ with the title's one or two lines instead of every card padding an empty strip.
              const heights = yield* Effect.promise(() =>
                page.locator('[data-work-card]').evaluateAll(nodes => nodes.map(node => Math.round(node.getBoundingClientRect().height))),
              )
              assert.ok(
                heights.every(height => height > 0 && height <= 112),
                `every card inside the clamp (${heights.join(', ')})`,
              )
              assert.ok(new Set(heights).size > 1, `a short card draws shorter than a two-line one (${heights.join(', ')})`)
              const emptyFeet = yield* Effect.promise(() =>
                page.locator('[data-work-card-meta]').evaluateAll(nodes => nodes.filter(node => (node.textContent ?? '').trim() === '').length),
              )
              assert.strictEqual(emptyFeet, 0, 'no card ends on an empty foot line')
              // A lane with no item folds to a narrow header strip that keeps its name and count.
              yield* seeAttached(page, '[data-work-column="closed"][data-work-column-empty="true"]')
              yield* workShot(page, `work-${viewport.name}-04-board.png`)
              // The lane's end: scrolled to its Show N more, so the capture proves the rest is one click away.
              const laneMore = page.locator('[data-work-cards] [data-work-more]').first()
              if ((yield* Effect.promise(() => laneMore.count())) > 0) {
                yield* Effect.promise(() => laneMore.scrollIntoViewIfNeeded())
                assert.isTrue(yield* Effect.promise(() => laneMore.isVisible()))
                yield* workShot(page, `work-${viewport.name}-08-board-lane-end.png`)
              }
            } else {
              // A phone reaches the board too, as lanes that scroll sideways.
              yield* pick(page, '[data-work-view="board"]')
              yield* seeAttached(page, '[data-work-column="queued"]')
              yield* seeAttached(page, '[data-work-board-fade]')
              // A lane snaps to the viewport, so the first one is whole on screen and no card's state is cut.
              const overflow = yield* Effect.promise(() =>
                page.locator('[data-work-column="queued"]').evaluate(node => node.getBoundingClientRect().right - window.innerWidth),
              )
              assert.ok(overflow <= 0, `the first lane fits the phone (${String(overflow)} px past the edge)`)
              yield* workShot(page, `work-${viewport.name}-04-board.png`)
              yield* pick(page, '[data-work-view="list"]')
            }

            yield* pick(page, '[data-work-view="changelog"]')
            yield* seeText(page, '[data-work-changelog]', 'Highlighted lines stay lit while you scroll')
            yield* seeText(page, '[data-work-changelog]', "Copy a file's path")
            yield* workShot(page, `work-${viewport.name}-05-changelog.png`)
            yield* pick(page, '[data-work-view="list"]')

            // Both threads are drafts (nothing sent yet), folded in the list: the palette finds a thread by its title.
            yield* pressKey(page, `${modKey}+k`)
            yield* fill(page, '#palette-input', 'Highlighting pass')
            const threadRow = page.locator('#palette-list [role="option"]', { hasText: 'Highlighting pass' }).first()
            yield* waitStep({ page, step: 'the thread in the palette', locator: threadRow })
            yield* Effect.promise(() => threadRow.click())
            yield* seeText(page, '#thread-title', 'Highlighting pass')
            if (viewport.width >= 768) {
              yield* waitStep({ page, step: 'the Work card', locator: page.locator('[data-context-card="workstream.work"]').first() })
              yield* workShot(page, `work-${viewport.name}-06-card.png`)
            } else yield* workShot(page, `work-${viewport.name}-06-thread.png`)
          }
          assert.deepStrictEqual(pageErrors, [])
        }),
      300_000,
    )
  })
})
