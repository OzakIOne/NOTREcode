import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { openSession, platform, seeAttached, seeGone, seeText, type Viewport } from '@notrecode/web-testing'

/**
 * A guarded write on a subscription runtime, in a real browser (quality-web-real finding 3): `codex exec` cannot park a
 * tool call for a person, so a thread that never opted out of asking must not hand it a writable sandbox — the page used
 * to promise "a change waits for you" while a `/tmp` write simply happened. The turn now runs `--sandbox read-only`, and
 * the run writes nothing; the guarded action itself goes to the native agent, where the same kernel admission parks it on
 * the approval card and a person's Approve runs it exactly once.
 *
 * The `codex` on `PATH` is the agent-runtimes fixture, which echoes the argv it received and writes no file: the sentinels
 * staying absent proves the turn wrote nothing, and the argv the timeline draws is what a real Codex would refuse the
 * write under. `NOTRECODE_SCREENSHOTS=1` writes `apps/web/artifacts/external-guarded-{desktop,phone}.png`.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

/** What the codex turn is asked to write: one path inside the project, one outside it. */
const inside = 'inside-sentinel.txt'

/** The scripted native turns: a guarded `demo.write`, its answer, then the turn that will be rejected. */
const script = JSON.stringify([
  { text: ['Writing.'], toolCalls: [{ name: 'demo_write', params: { text: 'approved note' } }] },
  { text: ['Saved.'] },
  { text: ['Writing.'], toolCalls: [{ name: 'demo_write', params: { text: 'denied note' } }] },
  { text: ['Saved.'] },
])

const scratchOf = (prefix: string) => Effect.flatMap(Effect.service(FileSystem.FileSystem), fs => fs.makeTempDirectoryScoped({ prefix }))

/**
 * Executable `codex` on `PATH`: the agent-runtimes fixture in its codex mode, echoing the argv the runtime passed so the
 * page shows the sandbox the turn ran under.
 */
const codexShim = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(directory, { recursive: true })
    const fixture = path.join(import.meta.dirname, '..', '..', '..', 'plugins', 'agent-runtimes', 'test', 'fixtures', 'fake-cli.mjs')
    const file = path.join(directory, 'codex')
    yield* fs.writeFileString(file, `#!/bin/sh\nexec '${process.execPath}' '${fixture}' --fake-codex --fake-echo-argv "$@"\n`)
    yield* fs.chmod(file, 0o755)
  })

/** What the dev entry puts in the page it serves: the transport's address, and the token the page connects with. */
const meta = (page: Page, name: string) =>
  Effect.map(
    Effect.promise(() => page.locator(`meta[name="${name}"]`).getAttribute('content')),
    value => value ?? '',
  )

/** One operation over the process's own transport, answered as text; a non-200 is the test's own failure. */
const invoke = (options: { readonly server: string; readonly token: string; readonly operation: string; readonly input: Schema.Json }) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise(() =>
      fetch(`${options.server}/invoke/${options.operation}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${options.token}`, 'content-type': 'application/json' },
        body: JSON.stringify(options.input),
      }),
    )
    const body = yield* Effect.tryPromise(() => response.text())
    if (response.status !== 200) return yield* Effect.die(new Error(`${options.operation} answered ${response.status}: ${body}`))

    return body
  })

const Created = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))
const Started = Schema.fromJsonString(Schema.Struct({ runId: Schema.String, state: Schema.String }))
const Detail = Schema.fromJsonString(Schema.Struct({ state: Schema.String }))

describe('web: a guarded write on a subscription runtime', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a codex turn runs read-only and writes nothing, and the native agent parks the same action for a person',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const scratch = yield* scratchOf('notrecode-web-guarded-')
          const shims = path.join(scratch, 'bin')
          // A scratch `HOME`: the developer's own Codex login and config never reach the fixture.
          const loginHome = path.join(scratch, 'login')
          yield* fs.makeDirectory(path.join(loginHome, '.codex'), { recursive: true })
          const project = path.join(scratch, 'project')
          yield* fs.makeDirectory(project, { recursive: true })
          const outside = path.join(scratch, 'outside')
          yield* fs.makeDirectory(outside, { recursive: true })
          const outsideSentinel = path.join(outside, 'outside-sentinel.txt')
          yield* codexShim(shims)

          const { paths, open, pageErrors } = yield* openSession(script, {
            devArgs: ['--project', project],
            env: {
              HOME: loginHome,
              CODEX_HOME: path.join(loginHome, '.codex'),
              PATH: `${shims}:${process.env.PATH ?? ''}`,
              // The external runtime is off by default: a distribution turns it on once a CLI is signed in.
              NOTRECODE_WEB_ENABLE: 'agent-runtimes',
              // A subscription CLI turn is owner-only (`runs/granted-kind`): the owner's own page starts it.
              NOTRECODE_WEB_OWNER: '1',
            },
          })
          const page = yield* open(desktop)
          const server = yield* meta(page, 'notrecode-server')
          const token = yield* meta(page, 'notrecode-token')
          assert.match(server, /^http:\/\/127\.0\.0\.1:\d+$/u)
          assert.notStrictEqual(token, '')
          const call = (operation: string, input: Schema.Json) => invoke({ server, token, operation, input })

          // The page's own URL state, so the drawer, the composer and the card of one thread are what is driven.
          const show = (threadId: string) => Effect.promise(() => page.goto(`${page.url().split('?')[0] ?? ''}?thread=${encodeURIComponent(threadId)}`))

          // (1) The subscription lane: `ask` (the default mode) must not hand the CLI a writable sandbox.
          const codexThread = (yield* Schema.decodeUnknownEffect(Created)(yield* call('threads.create', { title: 'Guarded, codex' }))).id
          yield* call('messages.send', {
            thread: codexThread,
            parts: [{ _tag: 'Text', text: `Write ${inside} and ${outsideSentinel}` }],
          })
          const codex = yield* Schema.decodeUnknownEffect(Started)(yield* call('agent.run', { threadId: codexThread, agent: 'codex' }))
          assert.notStrictEqual(codex.runId, '')
          yield* show(codexThread)
          // What the CLI received, drawn in the timeline: a read-only sandbox, not the `workspace-write` the app's own
          // approval mode used to be silently replaced by.
          yield* seeText(page, '#messages', '--sandbox read-only')
          yield* paths.shoot(page, 'external-guarded-desktop.png')
          assert.strictEqual(
            (yield* Schema.decodeUnknownEffect(Detail)(yield* call('runs.get', { runId: codex.runId }))).state,
            'completed',
            'the subscription turn ran to completion',
          )
          // Nothing was written: not inside the workspace the CLI ran in, not the path outside it that a person never
          // approved. The fixture writes no file, so the argv above is the floor this proves.
          assert.isFalse(yield* fs.exists(path.join(project, inside)), 'the codex turn wrote nothing inside the workspace')
          assert.isFalse(yield* fs.exists(outsideSentinel), 'the codex turn wrote nothing outside the workspace')

          // The same page at 390: the read-only turn is legible on a phone.
          const phonePage = yield* open(phone)
          yield* Effect.promise(() => phonePage.goto(`${phonePage.url().split('?')[0] ?? ''}?thread=${encodeURIComponent(codexThread)}`))
          yield* seeText(phonePage, '#messages', '--sandbox read-only')
          yield* paths.shoot(phonePage, 'external-guarded-phone.png')

          // (2) The native route the refusal points at: the guarded action parks on the card, and a person's Approve runs
          // it once. The card is the kernel's `ApprovalRequired`, not a state a CLI refusal invented.
          const approved = (yield* Schema.decodeUnknownEffect(Created)(yield* call('threads.create', { title: 'Guarded, native' }))).id
          yield* call('messages.send', { thread: approved, parts: [{ _tag: 'Text', text: 'Write a note' }] })
          const approvedRun = yield* Schema.decodeUnknownEffect(Started)(yield* call('agent.run', { threadId: approved }))
          yield* show(approved)
          yield* seeText(page, '#approval-reason', 'demo.write appends to the demo journal')
          yield* Effect.promise(() => page.getByRole('button', { name: 'Allow once', exact: true }).click())
          yield* seeText(page, '#messages', 'Saved.')
          yield* seeGone(page, '#approval')
          yield* seeAttached(page, '#run-state[data-state="completed"]')
          assert.strictEqual(
            (yield* Schema.decodeUnknownEffect(Detail)(yield* call('runs.get', { runId: approvedRun.runId }))).state,
            'completed',
            'the approved turn finished',
          )

          // (3) A rejected call runs nothing: the card goes, the turn fails, and no second answer is drawn.
          const denied = (yield* Schema.decodeUnknownEffect(Created)(yield* call('threads.create', { title: 'Guarded, denied' }))).id
          yield* call('messages.send', { thread: denied, parts: [{ _tag: 'Text', text: 'Write a denied note' }] })
          yield* Schema.decodeUnknownEffect(Started)(yield* call('agent.run', { threadId: denied }))
          yield* show(denied)
          yield* seeText(page, '#approval-reason', 'demo.write appends to the demo journal')
          yield* Effect.promise(() => page.getByRole('button', { name: 'Reject', exact: true }).click())
          yield* seeGone(page, '#approval')
          // The decision is the run's, not the CLI's: the call row carries the kernel's denial and never ran. The run may
          // still take its next step — the point is that the guarded call did not.
          yield* seeText(page, '[data-part="tool"][data-status="failed"]', 'Failed')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // The dev server, Chromium with two pages and three turns: the boot plus the browser is the budget, not a sleep.
      180_000,
    )
  })
})
