import { assert, describe, it } from '@effect/vitest'
import { chromium, expect, type Browser, type Page } from '@playwright/test'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { ChildProcess } from 'effect/process'
import { mintOwnerLink, platform, servedBundle, startServe } from '@notrecode/web-testing'

/**
 * The owner's own page, on a real `notre serve`, taking a thread workspace from nothing to queued: finding 7 of
 * the 2026-12-02 web quality session recorded that the create, the snapshot and the enqueue were all done in a
 * terminal, because the page named the commands and offered no way to run them. This proves the general way in:
 * the typed palette (`page.palette.tool` and the generated tool forms) runs the same operations, with the same input
 * Schema, the same confirmation and the same server authorization as `notre` and the MCP tool — no bespoke button, form
 * or panel, and no route around the transport.
 *
 * Red first: the palette row for `workspaces.snapshot` answered "this browser session may not run it" because the
 * operation was in no exposure group at all, so the owner's own session was refused the write its CLI performs. The fix
 * is one audience on its contract (`exposure`): the snapshot joins the owner's workspace-write group
 * beside create, integrate and remove.
 *
 * What is asserted, in order: the Workspaces empty state names the palette rows a person can run (with the CLI as the
 * fallback); the palette creates the thread and its workspace; the workspace's fixture is edited by hand; opening and
 * closing the snapshot and enqueue forms writes nothing (`workspaces.status` and `integrations.list` are unchanged);
 * the snapshot records exactly one revision with the typed message; the enqueue records exactly one entry, which the
 * Landing queue panel shows through its own watch; and a narrowed `@default` credential posting the same two ids is
 * refused, landing nothing.
 *
 * Two viewports run it: the desktop drives the whole flow, and a 390 px phone opens the same rows, opens the snapshot
 * form and backs out (still no write) and reads the queued entry. `NOTRECODE_SCREENSHOTS=1` writes
 * `apps/web/artifacts/served-workspace-palette-{desktop,phone}-0N-*.png`.
 */

const viewports = [
  { name: 'desktop', width: 1280, height: 800, touch: false },
  { name: 'phone', width: 390, height: 844, touch: true },
] as const

const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'

/** What the snapshot and status rows read: the described revision and the empty change above it. */
const Revision = Schema.Struct({ changeId: Schema.String, description: Schema.String, empty: Schema.Boolean })
const Status = Schema.Struct({ revisions: Schema.Array(Revision) })
const IntegrationEntry = Schema.Struct({ id: Schema.String, thread: Schema.String, target: Schema.String, status: Schema.String })
const ThreadCreated = Schema.Struct({ id: Schema.String })
const WorkspaceCreated = Schema.Struct({ path: Schema.String })

/** jj refuses to describe a change without an identity; the scratch repository has no user config of its own. */
const jjIdentity = { JJ_USER: 'Notrecode Test', JJ_EMAIL: 'test@notrecode.local' }

/** The throwaway repository a thread workspace branches from: a `main` bookmark over one base revision. */
const initProject = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(directory, { recursive: true })
    const jj = (args: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const child = yield* ChildProcess.make('jj', ['--no-pager', '--color', 'never', ...args], { cwd: directory, env: jjIdentity, extendEnv: true })
        const code = Number(yield* child.exitCode)
        if (code !== 0) return yield* Effect.die(new Error(`jj ${args.join(' ')} exited ${code}`))
      }).pipe(Effect.scoped)
    yield* jj(['git', 'init'])
    yield* fs.writeFileString(path.join(directory, 'README.md'), 'base\n')
    yield* jj(['describe', '-m', 'base'])
    yield* jj(['bookmark', 'create', 'main', '-r', '@'])
    yield* jj(['new'])
  })

/** One operation over the served origin, as any credential reaches it: JSON in, the raw status and body out. */
const invoke = (options: { readonly url: string; readonly token: string; readonly operation: string; readonly input: Schema.Json }) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise(() =>
      fetch(`${options.url}/invoke/${options.operation}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${options.token}`, 'content-type': 'application/json' },
        body: JSON.stringify(options.input),
      }),
    )
    const body = yield* Effect.tryPromise(() => response.text())

    return { status: response.status, body }
  })

/** The answer of an operation the caller is allowed: its decoded output, or the status and body that refused it. */
const readAs = <A>(
  schema: Schema.Codec<A, unknown>,
  options: { readonly url: string; readonly token: string; readonly operation: string; readonly input: Schema.Json },
) =>
  Effect.gen(function* () {
    const answer = yield* invoke(options)
    if (answer.status !== 200) return yield* Effect.die(new Error(`${options.operation} answered ${answer.status}: ${answer.body}`))
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(answer.body)
  })

const open = (browser: Browser, viewport: (typeof viewports)[number]) =>
  Effect.promise(() =>
    browser.newPage({
      viewport: { width: viewport.width, height: viewport.height },
      reducedMotion: 'reduce',
      hasTouch: viewport.touch,
      isMobile: viewport.touch,
    }),
  )

const screenshots = globalThis.process?.env.NOTRECODE_SCREENSHOTS === '1'

const shoot = (page: Page, name: string) =>
  Effect.gen(function* () {
    if (!screenshots) return
    const directory = yield* Path.Path.pipe(Effect.map(path => path.resolve(import.meta.dirname, '..', 'artifacts')))
    const fs = yield* FileSystem.FileSystem
    yield* fs.makeDirectory(directory, { recursive: true })
    yield* Effect.promise(() => page.screenshot({ path: `${directory}/${name}`, fullPage: true, animations: 'disabled' }))
  })

/** A bounded wait that names the selector: an open-ended one only stalls until the test's own deadline. */
const seen = (page: Page, selector: string, timeout = 30_000) => Effect.promise(() => page.locator(selector).first().waitFor({ state: 'attached', timeout }))

const countOf = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).count())
const textOf = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().innerText())
const clickOn = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().click())
const fillField = (page: Page, selector: string, value: string) => Effect.promise(() => page.fill(selector, value))

/**
 * One palette row, found and clicked by the key the palette ranks it under: the shell's own rows are
 * `action:<name>` and an exposed operation is `tool:<operation id>` (`views/palette.ts`).
 */
const paletteRow = (page: Page, row: { readonly query: string; readonly value: string }) =>
  Effect.gen(function* () {
    yield* Effect.promise(async () => {
      // ⌘K toggles: it is only pressed when the palette is not already open.
      if ((await page.locator('#palette-input').count()) === 0) await page.keyboard.press(`${modKey}+k`)
    })
    yield* seen(page, '#palette-input')
    yield* fillField(page, '#palette-input', row.query)
    const selector = `#palette-list [data-value="${row.value}"]`
    yield* seen(page, selector)
    yield* clickOn(page, selector)
  })

/** A tool's generated form, opened from its palette row: operation forms are listed only under the `>` tab since 9bdfc461e8. */
const openTool = (page: Page, operation: string) =>
  Effect.gen(function* () {
    yield* paletteRow(page, { query: `> ${operation}`, value: `tool:${operation}` })
    yield* seen(page, `#tool-form[data-operation="${operation}"]`)
  })

/**
 * The queued entry's row once the queue landed it on its own clock: the Landing queue folds landed entries behind its
 * "Done · n" disclosure since f70ac68dc9, so the row shows after this panel instance unfolds it.
 */
const landedRow = (page: Page, entry: string) =>
  Effect.gen(function* () {
    // Landing queue opens on All. Threads holds the workspace entries and their Done disclosure.
    yield* clickOn(page, '[data-landing-panel] [data-landing-section="threads"]')
    yield* seen(page, '#queue-panel [data-queue-done-toggle][aria-expanded="false"]', 120_000)
    yield* clickOn(page, '#queue-panel [data-queue-done-toggle]')
    yield* seen(page, `#queue-panel [data-queue-section="done"] [data-queue-entry="${entry}"][data-queue-state="landed"]`)
  })

/** Runs the form: a short form asks one field at a time, so Next moves through the steps left before Run. */
const submitForm = (page: Page) =>
  Effect.promise(async () => {
    for (let pressed = 0; pressed < 4; pressed++) {
      const step = page.locator('#tool-step')
      const [at, of] = (await step.count()) === 0 ? ['', ''] : (await step.innerText()).split('/')
      await page.locator('#tool-run').click()
      if (at === of) return
      await expect(step).not.toHaveText(`${at}/${of}`)
    }
  })

/** Back to the rows: Escape's button steps back through a short form first. */
const backOutOfForm = (page: Page) =>
  Effect.promise(async () => {
    for (let pressed = 0; pressed < 4 && (await page.locator('#tool-form').count()) > 0; pressed++) await page.locator('#tool-back').click()
    await page.locator('#tool-form').first().waitFor({ state: 'detached', timeout: 20_000 })
  })

/**
 * Fills a generated form as a person does: each field in turn (a short form asks one at a time, Next moving on to it),
 * a thread picked from the threads list, any other field typed.
 */
const fillForm = (page: Page, entries: ReadonlyArray<readonly [string, string]>) =>
  Effect.promise(async () => {
    for (const [name, value] of entries) {
      // The form draws its current field before this counts: a count taken earlier presses Next past the field.
      await page.locator('#tool-form [data-tool-field]').first().waitFor({ state: 'attached', timeout: 20_000 })
      const field = page.locator(`[data-tool-field="${name}"]`)
      for (let pressed = 0; pressed < 4 && (await field.count()) === 0; pressed++) {
        const step = await page.locator('#tool-step').innerText()
        await page.locator('#tool-run').click()
        await expect(page.locator('#tool-step')).not.toHaveText(step)
      }
      if (name !== 'thread') {
        await page.locator(`#tool-field-${name}`).fill(value)
        continue
      }
      // The form draws a text input until threads.list supplies the picker. Wait for the picker itself.
      await page.locator('#tool-field-thread[role="combobox"]').click()
      // A press that lands while the list is still opening is dropped, so the option is pressed once the popup settled.
      const option = page.locator(`[data-open]:not([data-starting-style]) [data-select-option="tool-field-${name}"][data-value="${value}"]`)
      await option.click()
      await option.waitFor({ state: 'hidden', timeout: 5_000 })
    }
  })

/**
 * The form's answer, once it is drawn: the render spec's lines. A refusal beside the form is the answer this proof must
 * never get — it says which id the session may not run, so it is reported as it stands instead of a wait timing out.
 */
const formResult = (page: Page) =>
  Effect.gen(function* () {
    yield* Effect.promise(() => page.locator('#tool-result pre, #tool-form [role="alert"]').first().waitFor({ state: 'attached', timeout: 30_000 }))
    if ((yield* countOf(page, '#tool-form [role="alert"]')) > 0)
      return yield* Effect.die(new Error(`the form refused the call: ${yield* textOf(page, '#tool-form [role="alert"]')}`))
    return yield* textOf(page, '#tool-result pre')
  })

/** A query a person could run from the palette, read over the page's own server: the operation, not the UI. */
const statusOf = (options: { readonly url: string; readonly token: string; readonly thread: string }) =>
  readAs(Status, { ...options, operation: 'workspaces.status', input: { thread: options.thread } })

const queueOf = (options: { readonly url: string; readonly token: string; readonly thread: string }) =>
  readAs(Schema.Array(IntegrationEntry), { ...options, operation: 'integrations.list', input: { thread: options.thread, limit: 50 } })

describe('web: the owner completes the existing workspace-to-queue flow from the palette', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'creates a thread workspace, edits it, snapshots it and enqueues it from the generated forms, and a @default token is refused the same calls',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-palette-landing-' })
          const home = path.join(scratch, 'home')
          const outside = path.join(scratch, 'outside')
          const project = path.join(scratch, 'project')
          for (const directory of [home, outside]) yield* fs.makeDirectory(directory, { recursive: true })
          yield* initProject(project)

          // The two credentials this proof needs on one server: the installation's owner, and a client the owner paired
          // with `@default` only. `notre serve` mints the owner itself when `server.tokens` is empty, so both are written
          // here — the same document and the same 0600 secret files a mint produces (`runtime/src/owner-token.ts`).
          yield* fs.makeDirectory(path.join(home, 'secrets'), { recursive: true, mode: 0o700 })
          const ownerToken = 'owner-token-for-the-palette-proof'
          const clientToken = 'default-client-token-for-the-palette-proof'
          yield* fs.writeFileString(path.join(home, 'secrets', 'SERVER_OWNER'), `${ownerToken}\n`, { mode: 0o600 })
          yield* fs.writeFileString(path.join(home, 'secrets', 'CLIENT'), `${clientToken}\n`, { mode: 0o600 })
          yield* fs.writeFileString(
            path.join(home, 'config.json'),
            `${JSON.stringify(
              {
                server: {
                  tokens: [
                    { token: 'secret:SERVER_OWNER', participant: { id: 'owner', kind: 'human' } },
                    { token: 'secret:CLIENT', participant: { id: 'client', kind: 'human' } },
                  ],
                },
                // The queue is off by default: landing thread workspaces through it is a workflow choice.
                plugins: { builtin: { 'integration-queue': { enabled: true } } },
              },
              null,
              2,
            )}\n`,
          )

          const bundle = yield* servedBundle
          const serve = yield* Effect.acquireRelease(
            startServe({
              bundle: path.join(bundle, 'notre.mjs'),
              home,
              cwd: outside,
              // `NOTRECODE_PROJECT` is the project the runtime acts on, which is what enables the workspace capability at
              // all (the dev profile turns `workspace` on only when a project is). `PATH` is what the runtime spawns
              // `jj` with, and the identity is what jj needs to describe a change.
              env: { ...jjIdentity, NOTRECODE_PROJECT: project, PATH: globalThis.process?.env.PATH ?? '' },
            }),
            ({ child }) => child.kill().pipe(Effect.ignore),
          )

          const browser = yield* Effect.acquireRelease(
            Effect.promise(() => chromium.launch()),
            instance => Effect.promise(() => instance.close()),
          )
          const pageErrors: Array<string> = []
          const owner = { url: serve.url, token: ownerToken }
          const narrowed = { url: serve.url, token: clientToken }
          const message = 'adds the landing fixture'

          const signIn = (page: Page, viewport: (typeof viewports)[number]) =>
            Effect.gen(function* () {
              // At this machine the bare address opens straight in; the desktop page signs in from a link all the same.
              const address = viewport.touch ? serve.url : yield* mintOwnerLink({ url: serve.url, home })
              yield* Effect.promise(() => page.goto(address))
              yield* seen(page, '#connection[data-status="connected"]')
            })

          // ---- desktop: the whole flow, from an empty installation to a queued entry ------------------------------
          const desktop = viewports[0]
          const page = yield* open(browser, desktop)
          page.on('pageerror', error => pageErrors.push(error.message))
          page.on('console', message => {
            if (message.type() === 'error') pageErrors.push(message.text())
          })
          yield* signIn(page, desktop)

          // The empty state names what a person can run, in the palette's own words, with the CLI as the fallback.
          yield* paletteRow(page, { query: 'Open Workspaces', value: 'action:panel.open:workspaces' })
          yield* seen(page, '#workspaces-empty')
          const emptyState = yield* textOf(page, '#workspaces-empty')
          assert.include(emptyState, 'Workspaces: Create', 'the empty state names the palette row that makes a workspace')
          assert.include(emptyState, 'notre workspaces create', 'and keeps the command a person can paste')
          yield* shoot(page, 'served-workspace-palette-desktop-01-empty-state.png')

          // `threads.create`, through its generated form: the same input Schema, the same operation as the CLI.
          const title = 'Palette landing proof'
          yield* openTool(page, 'threads.create')
          yield* fillForm(page, [['title', title]])
          yield* submitForm(page)
          const thread = (yield* Schema.decodeUnknownEffect(Schema.fromJsonString(ThreadCreated))(yield* formResult(page))).id
          yield* backOutOfForm(page)

          // `workspaces.create`: the required `project` is the absolute path a person types, never a guess.
          yield* openTool(page, 'workspaces.create')
          yield* fillForm(page, [
            ['thread', thread],
            ['project', project],
          ])
          yield* submitForm(page)
          const workspace = (yield* Schema.decodeUnknownEffect(Schema.fromJsonString(WorkspaceCreated))(yield* formResult(page))).path
          assert.isTrue(yield* fs.exists(workspace), `the workspace exists on disk: ${workspace}`)
          yield* backOutOfForm(page)

          // A harmless edit the snapshot will describe: the person's own change, made in the folder they were given.
          yield* fs.writeFileString(path.join(workspace, 'notes.txt'), 'the landing fixture\n')
          const before = yield* statusOf({ ...owner, thread })
          assert.deepStrictEqual(
            before.revisions.map(revision => revision.description),
            [''],
            'the fresh workspace holds one undescribed change above its base',
          )

          // Opening the snapshot form and backing out writes nothing: the form is inert until Run.
          yield* openTool(page, 'workspaces.snapshot')
          yield* fillForm(page, [
            ['thread', thread],
            ['message', message],
          ])
          yield* shoot(page, 'served-workspace-palette-desktop-02-snapshot-form.png')
          yield* backOutOfForm(page)
          assert.deepStrictEqual(yield* statusOf({ ...owner, thread }), before, 'opening and closing the snapshot form writes nothing')

          // The enqueue form, the same way: opening it queues nothing.
          yield* openTool(page, 'integrations.enqueue')
          yield* fillForm(page, [['thread', thread]])
          yield* backOutOfForm(page)
          assert.deepStrictEqual(yield* queueOf({ ...owner, thread }), [], 'opening and closing the enqueue form queues nothing')

          // The snapshot itself: one revision carrying the typed message, and a fresh empty change above it.
          yield* openTool(page, 'workspaces.snapshot')
          yield* fillForm(page, [
            ['thread', thread],
            ['message', message],
          ])
          yield* submitForm(page)
          const snapshotLine = yield* formResult(page)
          assert.include(snapshotLine, message, 'the form renders the snapshot it made')
          yield* backOutOfForm(page)
          const afterSnapshot = yield* statusOf({ ...owner, thread })
          assert.deepStrictEqual(
            afterSnapshot.revisions.map(revision => revision.description),
            ['', message],
            'the snapshot describes the edited change and starts an empty one on top',
          )
          assert.deepStrictEqual(yield* queueOf({ ...owner, thread }), [], 'a snapshot lands nothing: the queue is still empty')

          // The enqueue: one entry for this thread, and the queue panel shows it through its own watch.
          yield* openTool(page, 'integrations.enqueue')
          yield* fillForm(page, [['thread', thread]])
          yield* submitForm(page)
          assert.isNotEmpty(yield* formResult(page), 'the form renders the entry it queued')
          yield* backOutOfForm(page)
          const queued = yield* queueOf({ ...owner, thread })
          assert.strictEqual(queued.length, 1, 'exactly one entry was queued')
          assert.strictEqual(queued[0]?.thread, thread)
          assert.include(queued[0]?.target ?? '', '#main', 'the entry names the project base it lands on')

          yield* paletteRow(page, { query: 'Open Landing queue', value: 'action:panel.open:integration-queue' })
          yield* landedRow(page, queued[0]?.id ?? '')
          // The queue names an entry by its thread's title since f70ac68dc9; the thread id stays on the row.
          const entryThread = `[data-queue-entry="${queued[0]?.id ?? ''}"] [data-queue-thread="${thread}"]`
          assert.include(yield* textOf(page, entryThread), title, "the panel's own read shows the entry the palette queued")
          yield* shoot(page, 'served-workspace-palette-desktop-03-queued.png')

          // A narrowed credential typing the same ids from outside the page: refused, and it lands nothing. The landing
          // already replaced the snapshot revision, so the proof compares with the revisions the queue left.
          const beforeRefused = (yield* statusOf({ ...owner, thread })).revisions.map(revision => revision.description)
          for (const operation of ['workspaces.snapshot', 'integrations.enqueue']) {
            const input = operation === 'workspaces.snapshot' ? { thread, message: 'sneaky snapshot' } : { thread }
            const refused = yield* invoke({ ...narrowed, operation, input })
            assert.strictEqual(refused.status, 403, `${operation} on a @default token: ${refused.body}`)
            assert.include(refused.body, 'server.expose', 'the refusal says how the owner could allow it')
          }
          assert.deepStrictEqual(
            (yield* statusOf({ ...owner, thread })).revisions.map(revision => revision.description),
            beforeRefused,
            'the refused snapshot wrote no revision',
          )
          assert.strictEqual((yield* queueOf({ ...owner, thread })).length, 1, 'the refused enqueue queued nothing')

          // ---- phone, 390 px: the same rows, the same form, still no write ---------------------------------------
          const phone = viewports[1]
          const small = yield* open(browser, phone)
          small.on('pageerror', error => pageErrors.push(error.message))
          small.on('console', message => {
            if (message.type() === 'error') pageErrors.push(message.text())
          })
          yield* signIn(small, phone)

          // The queue may already have landed the entry, so the invariant is that the phone changes nothing at all.
          const beforePhone = yield* statusOf({ ...owner, thread })
          yield* openTool(small, 'workspaces.snapshot')
          yield* fillForm(small, [
            ['thread', thread],
            ['message', 'a phone that never submits'],
          ])
          yield* shoot(small, 'served-workspace-palette-phone-01-snapshot-form.png')
          yield* backOutOfForm(small)
          // The queue lands the entry on its own clock, which can drop the snapshot revision while the phone form is open:
          // the invariant is that the phone added no revision of its own, and never more revisions than before.
          const afterPhone = yield* statusOf({ ...owner, thread })
          assert.notInclude(
            afterPhone.revisions.map(revision => revision.description),
            'a phone that never submits',
            'the phone form writes nothing when it is opened and closed',
          )
          assert.isAtMost(afterPhone.revisions.length, beforePhone.revisions.length, 'and adds no revision')
          yield* Effect.promise(() => small.keyboard.press('Escape'))
          yield* paletteRow(small, { query: 'Open Landing queue', value: 'action:panel.open:integration-queue' })
          yield* landedRow(small, queued[0]?.id ?? '')
          yield* shoot(small, 'served-workspace-palette-phone-02-queued.png')

          assert.strictEqual(yield* countOf(small, '#tool-form [role="alert"]'), 0, 'no form refused a call the owner made')
          assert.deepStrictEqual(pageErrors, [], 'no page errors: no refused read, no unhandled throw')
        }).pipe(Effect.scoped),
      // Builds the whole web UI into the CLI bundle, boots a real `notre serve`, signs the owner in, creates a jj
      // workspace through the served page and queues it: cross-process work whose build takes the most time on a loaded
      // machine (measured 23-60 s when idle, and the shared checkout runs several agents' suites at once).
      420_000,
    )
  })
})
