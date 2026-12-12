import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@maocode/kernel-test/child'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { fill, openSession, platform, pressKey, seeVisible, type Viewport } from './dev-session.ts'

/**
 * The Best-of panel on the real dev app, at 1280 and 390 px: one task fanned out to three attempts, each in its own JJ
 * workspace branched from one base (work order N2). The batch is started through the app's own door (`bestof.start`,
 * authorized by the thread it belongs to), the panel opens from the palette, and the person reads the three attempts
 * side by side, the ranking and its reasons, then keeps one: the confirm names the two workspaces that go before
 * anything is removed, and `bestof.discard` removes exactly those.
 *
 * ⌘K opens the panel: a plugin-contributed kind is opened through the generic panel opener, and its island code is
 * fetched only then (nothing of it is in the page's entry chunk).
 *
 * Screenshots under `apps/web/artifacts/` (desktop and phone) with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'

/** Three attempts, each answering the same way: what makes them differ is the workspace and the run they leave. */
const script = JSON.stringify(Array.from({ length: 8 }, () => ({ text: ['done'] })))

/** The app's own door, as the page's connection calls it: the fixtures are written through operations, never input. */
const door = (page: Page) =>
  Effect.gen(function* () {
    const server = yield* Effect.promise(() => page.locator('meta[name="maocode-server"]').getAttribute('content'))
    const token = yield* Effect.promise(() => page.locator('meta[name="maocode-token"]').getAttribute('content'))
    assert.isNotNull(server, 'the page carries its transport URL')
    assert.isNotNull(token, 'the page carries its token')
    return (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
  })

const Created = Schema.Struct({ id: Schema.String })
const Started = Schema.Struct({ batch: Schema.Struct({ id: Schema.String }) })

const decode = <A>(schema: Schema.Codec<A, unknown>, body: string) => Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(body)

/** JJ has no identity on a fresh machine: the child process gets one explicitly instead of touching the user's config. */
const jjEnvironment = { JJ_USER: 'Maocode Test', JJ_EMAIL: 'test@maocode.local' }

/** `jj` for the repository this test prepares: workspace-jj has its own adapter, this one only makes a base to branch from. */
const jj = (args: ReadonlyArray<string>, cwd: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(ChildProcess.make('jj', [...args], { cwd, env: jjEnvironment, extendEnv: true, stdin: 'ignore' }))
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
          { concurrency: 'unbounded' },
        )
        if (exitCode !== 0) return yield* Effect.die(new Error(`jj ${args.join(' ')} failed in ${cwd}: ${stderr}`))
        return stdout
      }),
    )
  })

/** A scratch JJ project with a `main` bookmark: every attempt branches from it. */
const jjRepo = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-best-of-web-' })
  // A thread workspace defaults to the sibling `<root>-threads`, which the scoped temporary directory does not cover.
  yield* Effect.addFinalizer(() => fs.remove(`${root}-threads`, { recursive: true, force: true }).pipe(Effect.ignore))
  yield* jj(['git', 'init'], root)
  yield* fs.writeFileString(path.join(root, 'README.md'), 'base\n')
  yield* jj(['describe', '-m', 'base'], root)
  yield* jj(['bookmark', 'create', 'main', '-r', '@'], root)
  yield* jj(['new'], root)
  return root
})

/** Waits for an element to be drawn, bounded: a step that never arrives names its selector. */
const attachedWithin = (page: Page, selector: string, timeout: number) =>
  Effect.promise(() =>
    page
      .locator(selector)
      .first()
      .waitFor({ state: 'attached', timeout })
      .then(
        () => true,
        () => false,
      ),
  )

/** The palette, open and holding one row: a cold dev server answers the shortcut only once its shell is up. */
const paletteWith = (page: Page, row: { readonly query: string; readonly value: string }) =>
  Effect.gen(function* () {
    const selector = `#palette-list [data-value="${row.value}"]`
    for (let attempt = 0; attempt < 3; attempt += 1) {
      // ⌘K closes a sheet that is already open, so it is only pressed when the input is gone.
      if (!(yield* attachedWithin(page, '#palette-input', 20_000))) {
        yield* pressKey(page, `${modKey}+k`)
        continue
      }
      yield* fill(page, '#palette-input', row.query)
      if (yield* attachedWithin(page, selector, 20_000)) return selector
    }
    yield* seeVisible(page, selector, 60_000)
    return selector
  })

const clickOn = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().click())

/** The panel, from the palette: a plugin-contributed kind is opened through the generic panel opener. */
const openBestOf = (page: Page) =>
  Effect.gen(function* () {
    const selector = yield* paletteWith(page, { query: 'Open Best of', value: 'action:panel.open:best-of' })
    yield* Effect.promise(() => page.locator(selector).first().click())
    yield* seeVisible(page, '#best-of-panel', 60_000)
  })

const textOf = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().innerText())

/** A phone lifts every control to the 44 px touch target (`button-classes.ts`, `press.phone`). */
const seeTouchTarget = (page: Page, selector: string) =>
  Effect.gen(function* () {
    const box = yield* Effect.promise(() => page.locator(selector).first().boundingBox())
    assert.isNotNull(box, `${selector} is drawn before it is measured`)
    assert.isAtLeast(box.height, 44, `${selector} keeps a 44 px target on a phone (height ${box.height})`)
    assert.isAtLeast(box.width, 44, `${selector} keeps a 44 px target on a phone (width ${box.width})`)
  })

/** A phone stacks the attempts; a desk puts them side by side (the grid's own `auto-fit` does both, no media query). */
const seeStacked = (page: Page, selector: string) =>
  Effect.gen(function* () {
    const first = yield* Effect.promise(() => page.locator(`${selector} [data-candidate="0"]`).first().boundingBox())
    const second = yield* Effect.promise(() => page.locator(`${selector} [data-candidate="1"]`).first().boundingBox())
    assert.isNotNull(first, 'the first attempt is drawn before it is measured')
    assert.isNotNull(second, 'the second attempt is drawn before it is measured')
    assert.isAtLeast(
      second.y,
      first.y + first.height - 1,
      `on a phone the second attempt sits under the first (${first.y} + ${first.height} against ${second.y})`,
    )
  })

describe('Best-of panel', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'three attempts of one task compare side by side, and keeping one discards the other two after a confirm',
      () =>
        Effect.gen(function* () {
          const repo = yield* jjRepo
          const { paths, open, pageErrors } = yield* openSession(script, {
            // The workspace plugin branches from a project, so the dev session is started on the scratch repository.
            devArgs: ['--token', 'web-test-owner', '--project', repo],
            // `best-of` is off by default: a batch spends N model turns and N workspaces on one task.
            env: { NOTRECODE_WEB_ENABLE: 'best-of' },
          })

          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const call = yield* door(page)
            const coordinator = yield* decode(Created, yield* call('threads.create', { title: `Best of (${viewport.name})`, project: repo }))
            const started = yield* decode(
              Started,
              yield* call('bestof.start', {
                threadId: coordinator.id,
                project: repo,
                task: 'Fix the failing test in the parser.',
                candidates: [{ label: 'fast' }, { label: 'careful' }, { label: 'wide' }],
                stagger: { enabled: false },
              }),
            )
            const batch = started.batch.id

            yield* openBestOf(page)
            // The list names the fan-out it was started as, with every attempt under it.
            yield* seeVisible(page, `#best-of-list [data-batch="${batch}"]`, 60_000)
            yield* paths.shoot(page, `${viewport.name}-best-of-01-list.png`)

            yield* clickOn(page, `#best-of-list [data-batch="${batch}"] [data-best-of-action="open"]`)
            yield* seeVisible(page, `[data-best-of-detail="${batch}"] [data-candidate="2"]`, 60_000)
            // Three attempts side by side, and the ranking below them with the reason for its first step.
            const candidates = yield* Effect.promise(() => page.locator(`[data-best-of-detail="${batch}"] [data-candidate]`).count())
            assert.strictEqual(candidates, 3, 'the three attempts of the batch are drawn')
            const ranked = yield* textOf(page, '[data-best-of-detail] [data-ranking="0"]')
            assert.include(ranked, 'recommended', 'the ranking names the attempt it puts first')
            yield* paths.shoot(page, `${viewport.name}-best-of-02-compare.png`)

            if (viewport.touch === true) {
              yield* seeStacked(page, `[data-best-of-detail="${batch}"]`)
              yield* seeTouchTarget(page, '[data-best-of-keep-one="0"]')
            }

            // Keep asks first, in the page dialog: it names the two workspaces that would go, by path, and nothing is removed yet.
            yield* clickOn(page, '[data-best-of-keep-one="0"]')
            yield* seeVisible(page, '#page-dialog', 30_000)
            const confirm = yield* textOf(page, '#page-dialog')
            assert.include(confirm, 'Keep candidate 1', 'the question names the attempt it keeps')
            const loses = confirm.split('\n').filter(line => /^\d+\. /u.test(line.trim()))
            assert.strictEqual(loses.length, 2, `the question lists the two attempts whose workspaces go (${confirm})`)
            // A thread workspace is a directory of its own (`<project>-threads/thread-<id>`): the question names it, not "a workspace".
            for (const loser of loses) assert.include(loser, 'thread-', `the question names the workspace path that goes (${loser})`)
            yield* paths.shoot(page, `${viewport.name}-best-of-03-confirm.png`)

            // Answering Discard the others is what removes them, and each outcome is drawn.
            yield* clickOn(page, '#page-dialog-confirm')
            yield* seeVisible(page, '#best-of-notice', 60_000)
            const notice = yield* textOf(page, '#best-of-notice')
            assert.include(notice, 'Kept candidate 1', `the notice names what was kept (${notice})`)
            const removed = yield* Effect.promise(() => page.locator('[data-best-of-discards] [data-discard]').allTextContents())
            assert.strictEqual(removed.length, 2, 'one outcome per discarded attempt')
            for (const outcome of removed) assert.include(outcome, 'workspace removed', `the outcome says what happened (${outcome})`)
            yield* paths.shoot(page, `${viewport.name}-best-of-04-discarded.png`)

            yield* Effect.promise(() => page.close())
          }

          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then two viewports of a three-attempt fan-out in real JJ
      // workspaces: the first palette open waits for Vite to transform the island chunk.
      240_000,
    )
  })
})
