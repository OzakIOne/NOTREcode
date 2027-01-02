import { assert, describe, it } from '@effect/vitest'
import { type Browser, chromium } from '@playwright/test'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { invokeOperation } from '@notrecode/kernel-test/child'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'
import { platform, servedPairedTools, setupLeft, shootInto, startOwnedServe, type Viewport } from '@notrecode/web-testing'
import { builtPage } from '@notrecode/web-testing/built-page'
import { checkout } from '@notrecode/web-testing/checkout'

/**
 * A built-in view a person changes, on the page they look at (plans/work/plugin-source.md, step 3.3): `plugins.edit.start`
 * copies the PR Cockpit package into a draft, one word in that draft has its pull requests open beside the focused tab
 * instead of filling the main area, `plugins.edit.apply` records the copy, and the next start of a real `notre serve` on
 * the same scratch home draws it that much narrower. `plugins.edit.undo` drops the record, and the start after it draws
 * what notrecode ships.
 *
 * The number is the proof, not only the picture: the pane holding the view reads some 900 px wide before the change and
 * some 450 px after the restart — half the main area, the split its kind now names, with the thread it opened beside
 * keeping the other half — and some 900 px again after the undo, at 1280 px. A built-in cannot be swapped while it
 * serves, so each state is its own server on the home the last one used, and the server runs from this checkout, because
 * a release carries no built-in source to copy.
 *
 * The scratch installation lives inside the checkout's ignored `.tmp`: a copy of a built-in imports the public API through
 * the shims a boot writes beside it, and the draft's own test resolves the packages of the checkout that made it, never a
 * home of the person's.
 *
 * `NOTRECODE_SCREENSHOTS=1 node --run test:remote -- system plugins/plugin-manager/test/builtin-edit-narrower.system.test.ts` writes
 * `plugins/plugin-manager/artifacts/builtin-edit-narrower/{shipped,edited,undone}-{1280,390}.webp`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: '1280', width: 1280, height: 800 },
  { name: '390', width: 390, height: 844, touch: true },
]

/** The view's own root: what says the panel is drawn at all. */
const view = '[data-pr-cockpit="pull-requests"]'
/** The panel bodies that hold this view, and how wide each is: the pane the person reads it in. */
const bodies = `[data-wb-body]:has(${view})`

/** The built-in whose view this changes, and the kind the page opens. */
const plugin = 'pr-cockpit'
const kind = 'pr-cockpit.pull-requests'

const ThreadId = Schema.Struct({ id: Schema.String })
const Sent = Schema.Struct({ seq: Schema.Int })
const Draft = Schema.Struct({ directory: Schema.String, base: Schema.String })
const Changed = Schema.Struct({ from: Schema.String, to: Schema.String, next: Schema.optionalKey(Schema.String) })
const Minted = Schema.Struct({ link: Schema.String })
/** The panel kind this test opens, in what `ui.contributions` answers the page. */
const entryOf = (entries: ReadonlyArray<Schema.Json>) =>
  entries.find(
    (entry): entry is Record<string, Schema.Json> => typeof entry === 'object' && entry !== null && !Array.isArray(entry) && 'id' in entry && entry.id === kind,
  )

const Listed = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    kind: Schema.String,
    status: Schema.String,
    diagnostics: Schema.optionalKey(Schema.Array(Schema.Json)),
  }),
)

/** One operation on the running server as the person whose credential the scratch home holds. */
const op = (options: { readonly server: string; readonly token: string; readonly operation: string; readonly input: Schema.Json }) =>
  invokeOperation({ server: options.server, token: options.token, operation: options.operation, input: options.input })

const decoded = <A>(body: string, schema: Schema.Codec<A, unknown>) => Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(body)

/** The one-use sign-in link a served page signs the owner in with (`notre web sign-in`): the panel is theirs to read. */
const mintedLink = (options: { readonly server: string; readonly token: string }) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise(() =>
      fetch(`${options.server}/invoke/web.signIn`, {
        method: 'POST',
        headers: { authorization: `Bearer ${options.token}`, 'content-type': 'application/json' },
        body: '{}',
      }),
    )
    const body = yield* Effect.tryPromise(() => response.text())
    if (response.status !== 200) return yield* Effect.die(new Error(`web.signIn answered ${response.status}: ${body}`))
    const minted = yield* decoded(body, Minted)

    return minted.link
  })

describe('a built-in view changed on the page a person reads', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the pull requests view opens beside the thread after apply and restart, and over the main area again after undo',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const checkoutPaths = yield* checkout
          const repo = checkoutPaths.root
          const cli = checkoutPaths.cliMain
          const scratchRoot = path.join(repo, '.tmp', 'builtin-edit-narrower')
          yield* fs.makeDirectory(scratchRoot, { recursive: true })
          const scratch = yield* fs.makeTempDirectoryScoped({ directory: scratchRoot, prefix: 'run-' })
          const home = path.join(scratch, 'home')
          const project = path.join(scratch, 'project')
          const draft = path.join(scratch, 'draft')
          yield* Effect.forEach([home, project], directory => fs.makeDirectory(directory, { recursive: true }), { discard: true })
          // The owner of this installation, by a credential of its own: a token whose participant is a person, so a change
          // to a built-in is their own call and nobody is asked (`callerIsPerson`).
          const owner = `owner-${WallClock.randomId()}`
          yield* fs.writeFileString(
            path.join(home, 'config.json'),
            `${JSON.stringify(
              setupLeft({
                participant: { id: 'owner', kind: 'human' },
                sharing: true,
                plugins: {
                  builtin: {
                    // A tab registers no tool until a person pairs it, and a panel opens through that pairing.
                    webmcp: { enabled: true },
                    // Off in the shipped profile: the person this installation belongs to keeps it on.
                    'pr-cockpit': { enabled: true },
                  },
                },
                server: {
                  host: '127.0.0.1',
                  port: 0,
                  tokens: [{ token: 'secret:OWNER', participant: { id: 'owner', kind: 'human' } }],
                  expose: ['@default', '@ui', '@admin', '@tools'],
                },
              }),
              null,
              2,
            )}\n`,
          )
          const env = {
            NOTRECODE_SECRET_OWNER: owner,
            // This checkout's page build, so the scratch server serves the app as `notre build` makes it: the built-in's
            // own view stays the bundled one, which is the point (only its server-side declaration changes).
            NOTRECODE_WEB_DIST: yield* builtPage,
            NOTRECODE_WEB_SETTINGS_OPENS_IN: 'overlay',
            NOTRECODE_WEB_SETUP_OPENS: 'never',
            NOTRECODE_WEB_AUTO_ARCHIVE: 'off',
            // A scratch home is removed under the still-shutting-down process: its compile cache would race that removal.
            NOTRECODE_COMPILE_CACHE: 'off',
            NOTRECODE_SHARED_SERVER: 'off',
            NOTRECODE_TEST_MACHINE_NAME: 'my-machine',
            USER: 'Robin',
            LOGNAME: 'Robin',
          }
          const boot = (port?: number) =>
            startOwnedServe({
              bundle: cli,
              home,
              cwd: project,
              env,
              ...(port === undefined ? {} : { port }),
            })
          const shoot = shootInto({ directory: path.join(repo, 'plugins', 'plugin-manager', 'artifacts', 'builtin-edit-narrower') })
          const browser = yield* Effect.acquireRelease(
            Effect.promise(() => chromium.launch({ args: ['--enable-blink-features=WebMCP'] })),
            (instance: Browser) => Effect.promise(() => instance.close()),
          )

          /**
           * The pull requests view of one state, at one width: opened through its kind's own command (the kind says where
           * it opens), measured, and pictured. A context of its own per state, so nothing of the state before it is kept.
           */
          const situation = (options: { readonly server: string; readonly viewport: Viewport; readonly state: 'shipped' | 'edited' | 'undone' }) =>
            Effect.gen(function* () {
              const address = yield* mintedLink({ server: options.server, token: owner })
              const page = yield* Effect.promise(async () => {
                const context = await browser.newContext({
                  viewport: { width: options.viewport.width, height: options.viewport.height },
                  colorScheme: 'light',
                  reducedMotion: 'reduce',
                  hasTouch: options.viewport.touch ?? false,
                  isMobile: options.viewport.touch ?? false,
                })
                const opened = await context.newPage()
                await opened.goto(address, { timeout: 120_000 })
                await opened.locator('#connection[data-status="connected"]').waitFor({ state: 'attached', timeout: 120_000 })
                return opened
              })
              const tools = yield* servedPairedTools(page, options.viewport, { url: options.server, token: owner })
              // The shell's own opener, with no place named: the kind's declaration decides where it goes.
              const opening = yield* tools.call('page.panel.open', { kind })
              assert.isFalse(opening.isError, `the ${kind} panel opens: ${opening.content.map(part => part.text).join('\n')}`)
              const measured = yield* Effect.promise(async () => {
                await page.locator(view).first().waitFor({ state: 'attached', timeout: 60_000 })
                return page.evaluate((selector: string) => {
                  const boxes = [...document.querySelectorAll(selector)].map(element => {
                    const box = element.getBoundingClientRect()

                    return { width: Math.round(box.width), left: Math.round(box.left), right: Math.round(box.right) }
                  })

                  return { boxes, widest: boxes.length === 0 ? 0 : Math.max(...boxes.map(box => box.width)) }
                }, bodies)
              })
              assert.isAbove(measured.boxes.length, 0, `the view is drawn in a panel of the page (${options.viewport.name} px)`)
              yield* shoot(page, `${options.state}-${options.viewport.name}.png`)
              yield* Effect.promise(() => page.context().close())

              return measured
            })

          const port = yield* Effect.scoped(
            Effect.gen(function* () {
              const server = yield* boot()
              const declared = entryOf(
                yield* decoded(yield* op({ server: server.url, token: owner, operation: 'ui.contributions', input: {} }), Schema.Array(Schema.Json)),
              )
              assert.strictEqual(
                declared?.['opensIn'],
                'main',
                `the built-in this build ships opens its pull requests in the main area: ${JSON.stringify(declared)}`,
              )
              for (const viewport of viewports) {
                const drawn = yield* situation({ server: server.url, viewport, state: 'shipped' })
                // A desktop gives the main area a wide pane; a phone has one column, so only that it draws is claimed.
                if (viewport.width > 1_000)
                  assert.isAtLeast(drawn.widest, 700, `the shipped view reads in the main area (${viewport.name} px): ${JSON.stringify(drawn)}`)
              }

              // A person asks for the change in a thread of their own, and the request an apply reads is that message.
              const thread = yield* decoded(
                yield* op({ server: server.url, token: owner, operation: 'threads.create', input: { title: 'Change the pull requests view' } }),
                ThreadId,
              )
              const asked = yield* decoded(
                yield* op({
                  server: server.url,
                  token: owner,
                  operation: 'messages.send',
                  input: { thread: thread.id, parts: [{ _tag: 'Text', text: 'open pull requests beside the thread, it takes the whole page' }] },
                }),
                Sent,
              )
              const started = yield* decoded(
                yield* op({ server: server.url, token: owner, operation: 'plugins.edit.start', input: { plugin, directory: draft } }),
                Draft,
              )
              // The change itself: one word of the copy's own declaration, so the panel it contributes opens in a split
              // beside the focused tab instead of over the whole main area.
              const declaration = yield* fs.readFileString(path.join(started.directory, 'src', 'ui-metadata.ts'))
              assert.include(declaration, "  opensIn: 'main',\n", 'the draft of the built-in is its package as this checkout holds it')
              yield* fs.writeFileString(
                path.join(started.directory, 'src', 'ui-metadata.ts'),
                declaration.replace("  opensIn: 'main',\n", "  opensIn: 'beside',\n"),
              )
              // A draft folder runs its own tests (`plugins.edit.apply`), and a copy of a package carries the package's:
              // this one check replaces them, saying what the change is, so nothing of this checkout's suite runs there.
              yield* fs.remove(path.join(started.directory, 'test'), { recursive: true, force: true })
              yield* fs.makeDirectory(path.join(started.directory, 'test'), { recursive: true })
              yield* fs.writeFileString(
                path.join(started.directory, 'test', 'sidebar.test.ts'),
                `import { assert, describe, it } from '@effect/vitest'\nimport { prCockpitUiContributions } from '../src/ui-metadata.ts'\n\ndescribe('${plugin}', () => {\n  it('opens its pull requests beside the focused tab', () => {\n    const kind = prCockpitUiContributions.find(entry => '_tag' in entry && entry._tag === 'PanelKind' && entry.id === '${kind}')\n    assert.strictEqual(kind === undefined || !('opensIn' in kind) ? undefined : kind.opensIn, 'beside')\n  })\n})\n`,
              )
              const applied = yield* decoded(
                yield* op({
                  server: server.url,
                  token: owner,
                  operation: 'plugins.edit.apply',
                  input: {
                    plugin,
                    directory: draft,
                    request: { thread: thread.id, seq: asked.seq },
                    summary: 'opened the pull requests view beside the thread instead of over the whole page',
                  },
                }),
                Changed,
              )
              assert.isDefined(applied.next, 'a built-in cannot be swapped while it serves: the apply names the restart its copy takes')
              assert.notStrictEqual(applied.from, applied.to, 'the copy that starts next is not the files that ran')

              return Number(new URL(server.url).port)
            }),
          )

          // The restart on the port the page before it knew: the same installation, the copy in place of the built-in.
          yield* Effect.scoped(
            Effect.gen(function* () {
              const server = yield* boot(port)
              // What the boot composed: the copy the record names, and why it is not serving when it is not.
              const record = yield* fs.readFileString(path.join(home, 'plugin-overrides.json')).pipe(Effect.orElseSucceed(() => 'no record'))
              const listed = yield* decoded(yield* op({ server: server.url, token: owner, operation: 'plugins.list', input: {} }), Listed)
              const row = listed.find(each => each.id === plugin)
              assert.strictEqual(row?.status, 'enabled', `the edited built-in serves (${JSON.stringify(row)} of ${record})`)
              assert.deepStrictEqual(row?.diagnostics ?? [], [], `the copy the record names loads (${JSON.stringify(row)} of ${record})`)
              const declared = entryOf(
                yield* decoded(yield* op({ server: server.url, token: owner, operation: 'ui.contributions', input: {} }), Schema.Array(Schema.Json)),
              )
              assert.strictEqual(declared?.['opensIn'], 'beside', `the copy's declaration is what the page reads (${JSON.stringify(declared)} of ${record})`)
              for (const viewport of viewports) {
                const drawn = yield* situation({ server: server.url, viewport, state: 'edited' })
                // The pane the edit asked for is a split's: half the main area it filled in the state before.
                if (viewport.width > 1_000)
                  assert.isAtMost(
                    drawn.widest,
                    500,
                    `the edited view opens in a split (${viewport.name} px): ${JSON.stringify(drawn)} of ${JSON.stringify(declared)} and ${record}`,
                  )
                if (viewport.width > 1_000)
                  assert.isAbove(drawn.widest, 300, `the split is drawn, not a sliver (${viewport.name} px): ${JSON.stringify(drawn)}`)
              }
              const undone = yield* decoded(yield* op({ server: server.url, token: owner, operation: 'plugins.edit.undo', input: { plugin } }), Changed)
              assert.isDefined(undone.next, 'the undo names the restart that runs the built-in again')
              assert.notStrictEqual(undone.to, undone.from, 'the version the next start runs is not the copy that ran')
            }),
          )

          // And the start after the undo serves what notrecode ships.
          yield* Effect.scoped(
            Effect.gen(function* () {
              const server = yield* boot(port)
              const listed = yield* decoded(yield* op({ server: server.url, token: owner, operation: 'plugins.list', input: {} }), Listed)
              assert.deepStrictEqual(listed.find(each => each.id === plugin)?.diagnostics ?? [], [], 'the built-in this build ships serves again')
              const declared = entryOf(
                yield* decoded(yield* op({ server: server.url, token: owner, operation: 'ui.contributions', input: {} }), Schema.Array(Schema.Json)),
              )
              assert.strictEqual(declared?.['opensIn'], 'main', `the undo drops the copy's declaration (${JSON.stringify(declared)})`)
              for (const viewport of viewports) {
                const drawn = yield* situation({ server: server.url, viewport, state: 'undone' })
                if (viewport.width > 1_000)
                  assert.isAtLeast(drawn.widest, 700, `the shipped view reads in the main area again (${viewport.name} px): ${JSON.stringify(drawn)}`)
              }
            }),
          )
        }).pipe(Effect.scoped),
      // Starts three servers from this checkout (the run's page build is shared), applies a change through the page's own
      // operations and draws six screens, on one fleet host.
      480_000,
    )
  })
})
