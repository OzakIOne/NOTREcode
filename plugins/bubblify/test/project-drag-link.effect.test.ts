// @vitest-environment happy-dom
import { Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { afterEach, assert, describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { IslandEvents } from '@notrecode/web-plugin'
import { layoutProjectScopeAttribute, layoutProjectsAttribute, scopedProjectAttribute } from '@notrecode/web-plugin/page-focus'
import { projectDragData, projectDragSource, projectDropTarget, readProjectDrop } from '@notrecode/web-plugin/project-drag'
import { LoadProjects, ProjectBubblesMessage, ProjectBubblesNoDeps, WriteScope } from '../src/ui/bubbles.ts'

/**
 * C2, a third plugin: "Orchard" imports only the shared project-drag contract, never bubblify or threads. Its source
 * drops on a bubble and the bubble's source drops on Orchard's target, both ways with no registry and no tag.
 */

const root = () => document.documentElement

afterEach(() => {
  for (const attribute of [layoutProjectScopeAttribute, layoutProjectsAttribute, scopedProjectAttribute]) root().removeAttribute(attribute)
})

const app = { path: '/home/me/app', name: 'app', position: null }
const lib = { path: '/home/me/lib', name: 'lib', position: null }
const web = { path: '/home/me/web', name: 'web', position: null }
const bubble = (path: string) => Locator.attr('data-project-bubble', path)

/** What a view node carries for its drag handler (the scene's node type leaves the options untyped). */
const dragstartOf = (node: Locator.Node | undefined) => {
  // SAFETY: a scene's matched node is the rendered view element, which stores handler options under `eventOptions`.
  return (node as { readonly eventOptions?: Readonly<Record<string, { readonly data?: Readonly<Record<string, string>> }>> } | undefined)?.eventOptions
    ?.dragstart
}

const OrchardMessage = UiSchema.TaggedEnum({
  Planted: { path: Schema.String },
})

/** A plugin that only knows the shared contract: one source and one target, nothing of bubblify or threads. */
const OrchardDef = Html.component({
  name: 'Orchard',
  props: Schema.Struct({}),
  model: Schema.Struct({ planted: Schema.String }),
  message: OrchardMessage,
})

const Orchard = OrchardDef.make({
  init: () => ({ planted: '' }),
  update: {
    Planted: ($, { path }) => $.evolve({ planted: path }),
  },
  view: (h, model) =>
    h.div.children(
      h.button
        .attr('type', 'button')
        .attr('data-orchard-source', '')
        .draggable(projectDragData({ paths: [lib.path] }), projectDragSource)
        .children('Pick a project'),
      h.div
        .attr('data-orchard-target', '')
        .dropTarget(projectDropTarget())
        .on('drop', drop => {
          const path = readProjectDrop(drop)?.paths[0]
          return path === undefined ? undefined : OrchardMessage.Planted({ path })
        })
        .children('Drop a project here'),
      h.p.attr('data-orchard-planted', '').children(model.planted),
    ),
})

describe('a third plugin sharing only the project-drag contract', () => {
  it.effect('drops both ways: Orchard’s source adds a hidden project to the bubbles, and a bubble’s project plants in Orchard', () =>
    Effect.gen(function* () {
      root().setAttribute(layoutProjectScopeAttribute, '')
      root().setAttribute(layoutProjectsAttribute, JSON.stringify([web.path, app.path]))
      const s = yield* HtmlScene.make(ProjectBubblesNoDeps, {})
      s.subscription('placement', ProjectBubblesMessage.Configured({ compact: true }))
      s.resolve(LoadProjects, ProjectBubblesMessage.LoadedProjects({ projects: [app, lib, web] }))
      s.resolve(WriteScope, Component.noop)

      const o = yield* HtmlScene.make(Orchard, {})
      const fromOrchard = dragstartOf(o.current.get(Locator.attr('data-orchard-source')))?.data
      assert.deepStrictEqual(fromOrchard, projectDragData({ paths: [lib.path] }))

      // Orchard's drag adds the hidden project after the bubble it lands on, through the layout's list.
      s.drop(bubble(app.path), { data: fromOrchard ?? {}, y: 26, height: 30 }).emitted(
        IslandEvents.RunCommand({ command: 'layout.projects', input: { projects: [web.path, app.path, lib.path] } }),
      )

      // A bubble's drag carries its project under the same contract; Orchard's target takes it.
      const fromBubble = dragstartOf(s.current.get(bubble(app.path)))?.data
      assert.deepStrictEqual(fromBubble, projectDragData({ paths: [app.path] }))
      o.drop(Locator.attr('data-orchard-target'), { data: fromBubble ?? {} })
      o.expect(Locator.attr('data-orchard-planted')).toHaveText(app.path)
    }),
  )
})
