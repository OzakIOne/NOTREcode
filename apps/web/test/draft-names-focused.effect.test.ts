// @vitest-environment happy-dom
import { assert, it } from '@effect/vitest'
import { sceneDraft } from '@notrecode/draft-names/scene-draft'
import files from '@notrecode/draft-names/ui/files'
import { ComposerEditor, defineComposerEditor } from '@notrecode/threads/web/composer-editor'
import { appeared } from '@notrecode/web-testing/appeared'
import { SceneKernel } from '@notrecode/web-testing/scenes/kernel'
import { Effect, Layer } from 'effect'
import { IslandParams, mountIsland } from '../src/web/effect-ui/island.ts'
import { KernelClient } from '../src/web/kernel-client.ts'

const project = '/checkout'
const host = 'paired'
const operation = 'fs.mentions'

for (const { threadId, expected } of [
  { threadId: 't1', expected: { operation, input: { thread: 't1', limit: 20000 } } },
  { threadId: '', expected: { operation: 'web.serverInvoke', input: { server: host, operation, input: { project, limit: 20000 } } } },
]) {
  it.effect(`an already focused draft binds its ${threadId ? 'thread' : 'project and host'} on the first drawer read`, () =>
    Effect.gen(function* () {
      defineComposerEditor()
      const card = yield* Effect.acquireRelease(
        Effect.sync(() => document.body.appendChild(document.createElement('div'))),
        node => Effect.sync(() => node.remove()),
      )
      card.dataset.part = 'composer-card'
      const field = document.createElement(ComposerEditor.tag)
      assert.instanceOf(field, ComposerEditor)
      const element = document.createElement('div')
      card.append(field, element)
      field.value = sceneDraft.text
      field.focus()
      assert.strictEqual(document.activeElement, field)

      const calls: Array<unknown> = []
      const scene = yield* SceneKernel.make({
        scene: 'draft-names-focused',
        fixtures: [],
        call: (id, input) => {
          calls.push({ operation: id, input })
          return { ok: true, output: { paths: [sceneDraft.file], total: 1, truncated: false } }
        },
      })
      yield* mountIsland({
        component: files.component,
        events: files.events,
        props: {},
        element,
        layer: Layer.merge(
          Layer.succeed(KernelClient, KernelClient.of(scene.client)),
          Layer.succeed(IslandParams, IslandParams.of({ threadId, project, host })),
        ),
        onEvent: () => {},
      })

      yield* appeared(element, '[data-part="draft-names"]', /totals\.ts/u)
      assert.deepStrictEqual(calls, [expected])
      assert.strictEqual(document.activeElement, field)
      assert.strictEqual(field.value, sceneDraft.text)
    }),
  )
}
