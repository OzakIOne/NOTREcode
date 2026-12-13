// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { ActivityEntry, activityList, KindReport } from '../src/contracts.ts'
import { failureOf, mountIsland, sceneKernelFor } from '@notrecode/web-testing/scene'
import { Effect, Schema } from 'effect'
import scenes from '../ui/scenes.ts'
import { SceneIndex } from '../../../tooling/ui-scenes/discovery.ts'
import { SceneKernel } from '../../../tooling/ui-scenes/kernel.ts'
import { ActivityMessage, ActivityNoDeps, activityUrl, LoadActivity } from '../src/ui/activity.ts'

/**
 * The Activity panel from its scenes (`plugins/activity/ui/scenes.ts`, plans/sandbox.md chunk A): the timeline the island
 * draws, decoded through `activity.list`'s own output Schema by the scene's fake kernel, and mounted — the real panel,
 * given the scene's answer, as `apps/web/sandbox/mount.ts` draws it for the browser showcase and the screenshot runner.
 *
 * The row that matters most is the kind report beside the rows: a kind the caller may not read is a line the panel prints,
 * never a silently shorter timeline. That line is drawn, so this test mounts the scene and asserts the rendered report and
 * the row a person can dig into; a scene answers only the read it declares.
 */

const kernelFor = (id: string) => sceneKernelFor({ scenes, id })

/** The panel as the viewer mounts it: the real island, reading the scene's fake kernel as the page's connection. */
const activityOn = (kernel: SceneKernel) => mountIsland({ component: ActivityNoDeps, layers: [LoadActivity.layer], kernel })

const listInput: typeof activityList.input.Type = { limit: 100 }

/** What a scene answers `activity.list` with, decoded through the operation's own Schema. */
const timelineOf = (scene: string) =>
  Schema.decodeUnknownSync(Schema.Struct({ entries: Schema.Array(ActivityEntry), kinds: Schema.Array(KindReport) }))(
    Effect.runSync(kernelFor(scene).client.invoke(activityList, listInput)),
  )

/** `activity.list`'s answer to the message the panel draws it from, as its own `LoadActivity` layer does. */
const loaded = (scene: string) => {
  const timeline = timelineOf(scene)
  return ActivityMessage.Loaded({ entries: [...timeline.entries], kinds: [...timeline.kinds], now: 1_766_000_000_000 })
}

describe('the Activity panel from its scenes', () => {
  it('declares the entry states plus a phone viewport, each named for the plugin that owns it', () => {
    assert.deepStrictEqual(
      scenes.scenes.map(each => `${each.id} ${each.state} ${each.viewport}`),
      [
        'activity-empty empty desktop',
        'activity-loading loading desktop',
        'activity-error error desktop',
        'activity-populated populated desktop',
        'activity-phone phone phone',
      ],
    )
    assert.deepStrictEqual(SceneIndex.ids([{ file: 'plugins/activity/ui/scenes.ts', scenes }]), [
      'activity-empty',
      'activity-error',
      'activity-loading',
      'activity-phone',
      'activity-populated',
    ])
  })

  it('the populated scene is one row per kind, newest first, with the row a person can dig into', () => {
    const timeline = timelineOf('activity-populated')
    assert.deepStrictEqual(
      timeline.entries.map(entry => `${entry.kind} ${entry.level} ${entry.at}`),
      [
        'run error 1765999900000',
        'decision warn 1765999800000',
        'health warn 1765999700000',
        'trigger info 1765999600000',
        'plugin info 1765999500000',
        'session info 1765999400000',
      ],
    )
    assert.deepStrictEqual(
      timeline.entries.map(entry => `${entry.id} ${entry.inspect === null ? 'no command' : entry.inspect}`),
      [
        'run:run_7f3a notre runs show run_7f3a',
        'decision:dec_5c1d notre traces list',
        'health:usage.record|the usage write failed health.list',
        'trigger:trg_nightly notre triggers history trg_nightly',
        'plugin:@notrecode/skills@3 notre plugins history',
        'session:srv_42 notre server history',
      ],
    )
  })

  it.effect('the populated scene mounts the panel, and a tap draws the row’s command to dig in', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(activityOn(kernelFor('activity-populated')), {})
      s.resolve(activityUrl.reading, activityUrl.defaults)
        .resolve(LoadActivity, loaded('activity-populated'))
        .expect(Locator.attr('data-activity'))
        .toHaveCount(6)
        .expect(Locator.inside(Locator.attr('data-activity', 'run:run_7f3a'), Locator.attr('data-activity-kind', 'run')))
        .toExist()
        .expect(Locator.inside(Locator.attr('data-activity', 'run:run_7f3a'), Locator.text('turn failed: the model call timed out')))
        .toExist()
        // Collapsed: the detail and the command stay out of the way until the row is tapped.
        .expect(Locator.attr('data-activity-inspect'))
        .toHaveCount(0)
        .click(Locator.attr('data-activity-toggle', 'run:run_7f3a'))
        .resolve(activityUrl.writing, undefined)
        .expect(Locator.attr('data-activity-inspect'))
        .toHaveText('notre runs show run_7f3a')
    }),
  )

  it.effect('the populated scene mounts the kind it may not read beside the rows, never as a shorter timeline', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(activityOn(kernelFor('activity-populated')), {})
      s.resolve(activityUrl.reading, activityUrl.defaults)
        .resolve(LoadActivity, loaded('activity-populated'))
        .expect(Locator.attr('data-kind-report', 'decision'))
        .toHaveAttribute('data-kind-state', 'withheld')
        .expect(Locator.attr('data-kind-report', 'decision'))
        .toHaveText('Decision activity is hidden from you. You are not the installation owner: a decision names what another participant did.')
        // The kinds that answered ok are not restated: only the kinds that could not be read print.
        .expect(Locator.attr('data-kind-report', 'run'))
        .toBeAbsent()
        // And the withheld kind never turns the timeline into "nothing happened".
        .expect(Locator.attr('data-activity'))
        .toHaveCount(6)
    }),
  )

  it.effect('the empty scene mounts the panel as its one empty line: every kind read, and nothing in it', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(activityOn(kernelFor('activity-empty')), {})
      s.resolve(activityUrl.reading, activityUrl.defaults)
        .resolve(LoadActivity, loaded('activity-empty'))
        .expect(Locator.attr('id', 'activity-empty'))
        .toHaveText(/No activity in this window.*Widen the window, lower the level, or clear the kind filter./)
        .expect(Locator.attr('data-activity'))
        .toHaveCount(0)
        .expect(Locator.attr('data-kind-report'))
        .toHaveCount(0)
    }),
  )

  it.effect('the error scene mounts the failure as an alert, and no empty state claims there is none', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(activityOn(kernelFor('activity-error')), {})
      const failure = failureOf(kernelFor('activity-error').client.invoke(activityList, listInput))
      s.resolve(activityUrl.reading, activityUrl.defaults)
        .resolve(LoadActivity, ActivityMessage.Failed({ message: SceneKernel.textOf(failure) }))
        .expect(HtmlLocator.role('alert'))
        .toHaveText(/ActivityStoreError: database is locked/u)
        .expect(Locator.attr('id', 'activity-empty'))
        .toBeAbsent()
        .expect(Locator.attr('data-activity'))
        .toHaveCount(0)
    }),
  )

  it('the error scene fails activity.list with the message the panel shows, as the kernel’s own failure', () => {
    const kernel = kernelFor('activity-error')
    assert.include(failureOf(kernel.client.invoke(activityList, listInput)).message, 'database is locked')
    assert.deepStrictEqual(kernel.refusedCalls(), [])
  })

  it('the empty scene is every kind read and nothing in it: the panel says so instead of naming a kind', () => {
    const timeline = timelineOf('activity-empty')
    assert.deepStrictEqual(timeline.entries, [])
    assert.deepStrictEqual(
      timeline.kinds.map(kind => `${kind.kind} ${kind.state} ${kind.count}`),
      ['run ok 0', 'decision ok 0', 'trace ok 0', 'health ok 0', 'trigger ok 0', 'plugin ok 0', 'session ok 0'],
    )
  })

  it('the loading scene answers nothing, and the phone scene draws the populated rows', () => {
    const loading = kernelFor('activity-loading')
    assert.include(failureOf(loading.client.invoke(activityList, listInput)).message, 'activity.list has no answer in scene activity-loading')
    assert.deepStrictEqual(
      loading.refusedCalls().map(refusal => refusal.operation),
      ['activity.list'],
    )
    assert.deepStrictEqual(
      timelineOf('activity-phone').entries.map(entry => entry.id),
      timelineOf('activity-populated').entries.map(entry => entry.id),
    )
  })

  it('a scene answers only what it declares: another operation is refused inside the populated scene', () => {
    const kernel = kernelFor('activity-populated')
    const failure = failureOf(kernel.client.invokeById('threads.list', { limit: 5 }))
    assert.include(failure.message, 'threads.list has no answer in scene activity-populated')
    assert.include(failure.hint ?? '', 'a scene never falls through to a live kernel')
    assert.deepStrictEqual(
      kernel.refusedCalls().map(refusal => refusal.operation),
      ['threads.list'],
    )
  })
})
