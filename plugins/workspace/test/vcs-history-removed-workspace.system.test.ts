import { assert, describe, it } from '@effect/vitest'
import { jj } from '@notrecode/kernel-test/child'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { openSession, paletteRow, platform, seeAttached, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * The VCS graph opened from a thread whose workspace folder was removed (owner ask00050), on the real dev app at 1280 and
 * 390 px: the panel reads the thread's project, says so in one plain line, and offers no write that would land in the
 * project's checkout. Before/after pictures of this state are kept with the change, not as an artifact of the test.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const Created = Schema.Struct({ id: Schema.String })
const Recorded = Schema.Struct({ path: Schema.String })

/** A small jj project: a trunk with `main` and an empty working copy. */
const makeProject = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const parent = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-removed-workspace-' })
  const project = path.join(parent, 'Atlas')
  const env = { JJ_USER: 'Notrecode Test', JJ_EMAIL: 'test@notrecode.local', JJ_CONFIG: '/dev/null' }
  yield* fs.makeDirectory(path.join(project, 'src'), { recursive: true })
  yield* jj({ args: ['git', 'init'], cwd: project, env })
  yield* fs.writeFileString(path.join(project, 'README.md'), 'docs: the project readme\n')
  yield* jj({ args: ['describe', '-m', 'docs: the project readme'], cwd: project, env })
  yield* jj({ args: ['bookmark', 'create', 'main', '-r', '@'], cwd: project, env })
  yield* jj({ args: ['new'], cwd: project, env })

  return project
})

describe('VCS graph of a thread whose workspace folder was removed', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      "the thread's project is read, one line says the workspace was removed, and no write is offered",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const project = yield* makeProject
          const { invoke, openAt, pageErrors } = yield* openSession('[]', { devArgs: ['--project', project] })

          const thread = Schema.decodeUnknownSync(Created)(yield* invoke('threads.create', { title: 'Removed workspace', project }))
          const workspace = Schema.decodeUnknownSync(Recorded)(yield* invoke('workspaces.create', { thread: thread.id }))
          assert.isTrue(yield* fs.exists(workspace.path), 'the thread workspace exists first')
          yield* fs.remove(workspace.path, { recursive: true, force: true })

          for (const viewport of viewports) {
            const page = yield* openAt(viewport, `/?panel=p1&view=thread&thread=${encodeURIComponent(thread.id)}`)
            yield* seeAttached(page, '#connection[data-status="connected"]')
            yield* paletteRow({ page, query: 'Open VCS graph', value: 'action:panel.open:vcs-history' })

            const panel = '#vcs-history-panel'
            yield* seeVisible(page, `${panel} [data-vcs-removed]`, 60_000)
            yield* seeVisible(page, `${panel} [data-vcs-rows]`, 60_000)
            const inPage = page.locator(panel).first()
            const text = (inner: string) => Effect.promise(() => inPage.locator(inner).first().innerText())
            const count = (inner: string) => Effect.promise(() => inPage.locator(inner).count())

            assert.strictEqual(yield* text('[data-vcs-removed]'), "This thread's workspace folder was removed, so this is the project's graph.")
            assert.strictEqual(yield* count('[data-vcs-action="fetch"]'), 0, 'no Fetch on the project')
            assert.strictEqual(yield* count('[data-vcs-action="push"]'), 0, 'no Push on the project')
            assert.strictEqual(yield* count('[data-vcs-action="undo"]'), 0, 'no Undo on the project')
            assert.strictEqual(yield* Effect.promise(() => inPage.getAttribute('data-vcs-root')), yield* fs.realPath(project), "the project's graph")

            if (viewport.width < 768) {
              const overflow = yield* Effect.promise(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
              assert.isAtMost(overflow, 0, 'a phone never scrolls sideways')
            }
            yield* Effect.promise(() => page.close())
          }

          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      240_000,
    )
  })
})
