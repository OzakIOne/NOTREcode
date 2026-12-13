import { Component } from '@effect/ui'
import { IslandInstance, IslandParams } from '@notrecode/web-plugin'
import { pageOperationForm, pageSettingsForm } from '@notrecode/web-plugin/page-sources'
import type { Panel } from '@notrecode/docklayout/tree'
import { Layer } from 'effect'
import type { IslandEntry } from '../effect-ui/islands.ts'

/**
 * The shell root's lazy children: each loads with its first draw, so the page's entry chunk carries none of them
 * (`test/bundle-budget.test.ts`).
 */

const loadConfig = () => import('@notrecode/config/settings-form').then(module => module.Config)
export const ConfigChild = Component.lazy('Config', loadConfig)
// Settings' one renderer, for a plugin's view that shows a plugin's settings (the plugin panel's Settings tab).
pageSettingsForm.provide(loadConfig)
// The palette's operation form, for a plugin's view that asks a person for a call's input (the Policies tester).
pageOperationForm.provide(() => import('../views/operation-form-component.ts').then(module => module.OperationFormLive))
export const ShortcutsChild = Component.lazy('Shortcuts', () => import('../views/shortcuts-component.ts').then(module => module.Shortcuts))
export const OnboardingChild = Component.lazy('Onboarding', () => import('../views/onboarding-component.ts').then(module => module.Onboarding))
export const PaletteChild = Component.lazy('Palette', () => import('../views/palette-component.ts').then(module => module.PaletteBody))
export const SetupNoticeChild = Component.lazy('SetupNotice', () => import('../views/setup-notice-component.ts').then(module => module.SetupNotice))
export const PickerChild = Component.lazy('Picker', () => import('../views/picker-component.ts').then(module => module.PickerPanel))

/** A panel's params as an island reads them (`IslandParams`): ids and names, so a stored JSON value becomes its text. */
const paramsText = (params: Panel['params']): Readonly<Record<string, string>> =>
  Object.fromEntries(Object.entries(params).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)]))

const islandChildren = new Map<string, ReturnType<typeof islandChildOf>>()

const islandChildOf = (entry: IslandEntry, params: Readonly<Record<string, string>>, instance: string) =>
  Component.lazy(`Island:${entry.id}`, () =>
    entry
      .load()
      .then(module =>
        module.component.pipe(
          Component.provide([Layer.succeed(IslandParams, IslandParams.of(params)), Layer.succeed(IslandInstance, IslandInstance.of({ id: instance }))]),
        ),
      ),
  )

/**
 * One registered island (`effect-ui/islands.ts`) with a panel's params and the panel it is drawn in (`IslandInstance`,
 * so its `PanelUrl` state is that panel's own; `''` for a Settings tab): one child per entry, params and panel.
 */
export const islandChild = (entry: IslandEntry, params: Panel['params'], instance: string) => {
  const text = paramsText(params)
  const key = `${entry.id}\u0000${instance}\u0000${JSON.stringify(text)}`
  const known = islandChildren.get(key)
  if (known !== undefined) return known
  const made = islandChildOf(entry, text, instance)
  islandChildren.set(key, made)
  return made
}
