import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Schema } from 'effect'
import { Created, drawn, jjIdentity, makeProject, panelsOf, pluginsOffByDefault, stateOf, waitsFor } from './all-kinds-session.ts'
import { behindCheckout } from '@notrecode/web-testing'
import { notreCli, openSession, pairedTools, platform, seeAttached, seeText, type Viewport, webmcpBrowser } from '@notrecode/web-testing'

/**
 * Every panel kind the page registers opens, draws something and closes (owner round 9: "Agent messages" opened blank).
 * The session turns on every plugin that is off by default, so each view the launcher can list is here; a kind that
 * shows one thread opens on a thread with one message. Each body must leave its "Loading…" line, draw text or a frame
 * with text (a heading, a list, an empty state or an error with its recovery hint: never blank), raise no page or
 * console error, and leave the layout when closed. `NOTRECODE_SCREENSHOTS=1` writes
 * `apps/web/artifacts/panels/<kind>-<viewport>.png` for review.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

/** A sandboxed frame's own document cannot be read from the page: its body is reached through Playwright's frame. */
const frameDrawn = (page: Page, panel: string) =>
  Effect.promise(() =>
    page
      .frameLocator(`[data-wb-body="${panel}"] iframe`)
      .locator('body')
      .filter({ hasText: /\S/u })
      .waitFor({ timeout: 30_000 })
      .then(
        () => true,
        () => false,
      ),
  )

const textOf = (page: Page, panel: string) =>
  Effect.promise(() =>
    page
      .locator(`[data-wb-body="${panel}"]`)
      .innerText({ timeout: 2_000 })
      .catch(() => ''),
  )

describe('web: every panel kind', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'every registered panel kind opens, draws its view without errors and closes, on desktop and phone',
      () =>
        Effect.gen(function* () {
          const off = yield* pluginsOffByDefault
          const project = yield* makeProject
          const checkout = yield* behindCheckout(['feat: one', 'fix: two', 'docs: three'])
          const { paths, open, pageErrors, home } = yield* openSession(JSON.stringify([{ text: ['Noted.'] }]), {
            browserArgs: webmcpBrowser,
            devArgs: ['--project', project],
            // `federation` is installation config rather than a built-in: the Team view needs it. The page is the
            // owner's, as on `notre serve` at this machine, because some views (Approval mode) answer the owner only.
            // The owner's Terminal view starts a real shell, and a person's own prompt would put this machine's name in the pictures.
            env: {
              NOTRECODE_WEB_OWNER: '1',
              NOTRECODE_WEB_ENABLE: [...off, 'federation'].join(','),
              ...jjIdentity,
              SHELL: '/bin/bash',
              PROMPT_COMMAND: "PS1='$ '",
              BASH_SILENCE_DEPRECATION_WARNING: '1',
            },
          })
          // Update NOTREcode and the fork card read a fixture three revisions behind, not this repository's own state.
          yield* notreCli(home, ['plugins', 'configure', 'plugin-manager', JSON.stringify({ updates: { checkout } })])
          yield* notreCli(home, ['config', 'set', 'fork-sync.checkout', checkout])
          if (globalThis.process?.env.NOTRECODE_SCREENSHOTS === '1')
            yield* (yield* FileSystem.FileSystem).makeDirectory(`${paths.artifacts}/panels`, { recursive: true })
          const failures: Array<string> = []
          const seen = new Set<string>()
          let threadId = ''
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const { call, request } = yield* pairedTools(page, viewport)
            if (threadId === '') {
              const invoke = (operation: string, input: Schema.Json) =>
                request(operation, input).pipe(
                  Effect.tap(reply => (reply.ok ? Effect.void : Effect.die(new Error(`${operation} refused: ${JSON.stringify(reply.body)}`)))),
                )
              threadId = Schema.decodeUnknownSync(Created)((yield* invoke('threads.create', { title: 'Every panel', project })).body).id
              yield* invoke('messages.send', { thread: threadId, parts: [{ _tag: 'Text', text: 'One message, so thread views have a thread.' }] })
              // A thread workspace, so the views of one thread's changes (the review, workspaces) have one to read.
              yield* invoke('workspaces.create', { thread: threadId, project })
            }
            const kinds = stateOf(yield* call('page.state')).kinds
            for (const kind of kinds) {
              seen.add(kind.id)
              const label = `${kind.id} (${viewport.name})`
              const errorsBefore = pageErrors.length
              const before = new Set(panelsOf(stateOf(yield* call('page.state'))).map(panel => panel.id))
              const params = kind.instanceKey === 'threadId' || kind.params.includes('threadId') ? { threadId } : {}
              const opened = yield* call('page.layout.open', { kind: kind.id, params })
              if (opened.isError) {
                failures.push(`${label}: page.layout.open refused: ${opened.content[0]?.text ?? ''}`)
                continue
              }
              const panels = panelsOf(stateOf(opened)).filter(panel => panel.kind === kind.id)
              const panel = panels.find(candidate => !before.has(candidate.id)) ?? panels.at(-1)
              if (panel === undefined) {
                failures.push(`${label}: no panel in the layout after page.layout.open`)
                continue
              }
              yield* call('page.layout.activate', { panel: panel.id })
              yield* seeAttached(page, `[data-wb-body="${panel.id}"]`)
              const how = yield* drawn(page, panel.id)
              if (how === 'blank')
                failures.push(
                  `${label}: blank or still loading: ${JSON.stringify((yield* textOf(page, panel.id)).slice(0, 120))}; it waits for ${yield* waitsFor(page, panel.id)}`,
                )
              if (how.startsWith('refused: ')) failures.push(`${label}: ${how}`)
              if (how === 'frame' && !(yield* frameDrawn(page, panel.id))) failures.push(`${label}: its frame drew nothing`)
              if (kind.id === 'notrecode-update') yield* seeText(page, '#update-headline', '3 new revisions for notrecode: review them, then Update')
              yield* paths.shoot(page, `panels/${kind.id}-${viewport.name}.png`)
              const errors = pageErrors.slice(errorsBefore)
              if (errors.length > 0) failures.push(`${label}: page errors: ${errors.join(' | ').slice(0, 400)}`)
              const closed = yield* call('page.layout.close', { panel: panel.id })
              if (closed.isError || panelsOf(stateOf(closed)).some(candidate => candidate.id === panel.id))
                failures.push(`${label}: still in the layout after page.layout.close`)
            }
            yield* Effect.promise(() => page.close())
          }
          assert.isAbove(seen.size, 30, 'the page registers the shell and plugin kinds')
          assert.deepStrictEqual(failures, [], 'every panel kind opens, draws and closes')
        }).pipe(Effect.scoped),
      // Justified: one dev process with every plugin on, then ~60 kinds opened twice, each awaiting its drawn body.
      600_000,
    )
  })
})
