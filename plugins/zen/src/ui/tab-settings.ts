import { Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { classes } from '@notrecode/web-plugin/design'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { PageTheme, modeLabels, themeModes } from '@notrecode/web-plugin/theme'
import { pageSlots } from '@notrecode/web-plugin/page-sources'
import { registryVersions, slotItems } from '@notrecode/web-plugin/slot-items'
import { Schema, Stream } from 'effect'
import { readStoredMode, readZenUiPrefs, toggleHiddenItem } from './zen-mode-pref.ts'
import { zenStyles } from './zen-styles.ts'

const ThemeMode = Schema.Literals(['system', 'light', 'dark'])
type ThemeMode = typeof ThemeMode.Type

const SettingsTabModel = Schema.Struct({
  themeMode: ThemeMode,
  defaultZenOnPhone: Schema.Boolean,
  hiddenItems: Schema.Array(Schema.String),
  registry: Schema.Int,
})

const SettingsTabMessage = UiSchema.TaggedEnum({
  RegistryChanged: { version: Schema.Int },
  ThemePicked: { mode: ThemeMode },
  ToggledHidden: { id: Schema.String },
  ToggledDefaultZen: {},
  PressedFull: {},
  ExtensionEmitted: { event: IslandEvents },
})

interface OptionalEntry {
  readonly id: string
  readonly title: string
  readonly hint: string
}

const optionalEntries = (): ReadonlyArray<OptionalEntry> => [
  ...pageSlots
    .ordered('zen.tabs', {})
    .filter(entry => entry.id !== 'zen.tab.threads' && entry.id !== 'zen.tab.settings')
    .map(entry => ({ id: entry.id, title: entry.title ?? entry.id, hint: 'Show in the bottom dock' })),
  ...pageSlots
    .ordered('zen.thread.header', { threadId: '', project: '' })
    .map(entry => ({ id: entry.id, title: entry.title ?? entry.id, hint: 'Show in a thread header' })),
  ...pageSlots
    .ordered('zen.thread.start', { project: '' })
    .map(entry => ({ id: entry.id, title: entry.title ?? entry.id, hint: 'Show when starting a new thread' })),
]

const SettingsTabDef = Html.component({
  name: 'SettingsTab',
  model: SettingsTabModel,
  message: SettingsTabMessage,
  events: IslandEvents,
})

const SettingsTabNoDeps = SettingsTabDef.make({
  init: $ => {
    const prefs = readZenUiPrefs()
    return $.set({
      themeMode: PageTheme.stored().mode,
      defaultZenOnPhone: readStoredMode() === 'zen',
      hiddenItems: [...prefs.hiddenItems],
      registry: 0,
    })
  },
  subscriptions: () => [Subscription.make('registry', registryVersions.pipe(Stream.map(version => SettingsTabMessage.RegistryChanged({ version }))))],
  update: {
    RegistryChanged: ($, { version }) => $.evolve({ registry: version }),
    ThemePicked: ($, { mode }) => $.evolve({ themeMode: mode }).emit(IslandEvents.Answered({ value: { _zen: 'theme', mode } })),
    ToggledHidden: ($, { id }) => {
      const hiddenItems = toggleHiddenItem($.model.hiddenItems, id)
      return $.evolve({ hiddenItems }).emit(IslandEvents.Answered({ value: { _zen: 'toggleHidden', id } }))
    },
    ToggledDefaultZen: $ => {
      const enabled = !$.model.defaultZenOnPhone
      return $.evolve({ defaultZenOnPhone: enabled }).emit(IslandEvents.Answered({ value: { _zen: 'defaultZenOnPhone', enabled } }))
    },
    PressedFull: $ => $.emit(IslandEvents.Answered({ value: { _zen: 'openFull' } })),
    ExtensionEmitted: ($, { event }) => $.emit(event),
  },
  view: (h, model) => {
    const themeButton = (mode: ThemeMode) =>
      h.button
        .key(mode)
        .attr('type', 'button')
        .attr('data-zen-theme-mode', mode)
        .attr('aria-pressed', model.themeMode === mode ? 'true' : 'false')
        .class(zenStyles.segment)
        .on('click', () => SettingsTabMessage.ThemePicked({ mode }))
        .children(modeLabels[mode])

    const switchRow = (input: {
      readonly key: string
      readonly checked: boolean
      readonly title: string
      readonly hint: string
      readonly id?: string
      readonly pref?: string
      readonly onPress: typeof SettingsTabMessage.Type
    }) =>
      h.button
        .key(input.key)
        .attr('type', 'button')
        .attr('role', 'switch')
        .attr('id', input.id)
        .attr('data-zen-pref', input.pref)
        .attr('aria-checked', input.checked ? 'true' : 'false')
        .class(zenStyles.settingsRow)
        .on('click', input.onPress)
        .children(
          h.span
            .class(zenStyles.settingsText)
            .children(h.span.class(zenStyles.settingsLabelText).children(input.title), h.span.class(zenStyles.settingsHint).children(input.hint)),
          h.span
            .attr('data-checked', input.checked ? 'true' : 'false')
            .class(zenStyles.switchTrack)
            .attr('aria-hidden', 'true')
            .children(h.span.class(zenStyles.switchKnob)),
        )

    const featureRows = optionalEntries().map(entry => {
      const visible = model.hiddenItems.includes(entry.id) === false
      return switchRow({
        key: entry.id,
        checked: visible,
        title: entry.title,
        hint: entry.hint,
        pref: entry.id,
        onPress: SettingsTabMessage.ToggledHidden({ id: entry.id }),
      })
    })

    const defaultZenRow = switchRow({
      key: 'default-zen',
      id: 'zen-toggle-default-zen',
      checked: model.defaultZenOnPhone,
      title: 'Default to Zen on phone',
      hint: 'Open Zen automatically on this phone.',
      onPress: SettingsTabMessage.ToggledDefaultZen(),
    })

    const themeSection = h.section.class(zenStyles.section).children(
      h.h2.class(zenStyles.sectionTitle).children('Theme'),
      h.div
        .class(zenStyles.segmented)
        .attr('role', 'group')
        .attr('aria-label', 'Theme')
        .children(...themeModes.map(themeButton)),
    )

    const featuresSection = h.section
      .class(zenStyles.section)
      .children(h.h2.class(zenStyles.sectionTitle).children('Features'), h.div.class(zenStyles.settingsList).children(...featureRows, defaultZenRow))

    const workspaceSection = h.section.class(zenStyles.section).children(
      h.h2.class(zenStyles.sectionTitle).children('Workspace'),
      h.button
        .attr('type', 'button')
        .attr('id', 'zen-settings-full-btn')
        .class(classes(zenStyles.actionSecondary, zenStyles.fullButton))
        .on('click', () => SettingsTabMessage.PressedFull())
        .children(h.span.attr('aria-hidden', 'true').class(iconMasks.monitor), 'Open Full workspace'),
    )

    const extensions = slotItems(h, {
      slot: 'zen.settings',
      params: {},
      key: 'zen-settings-ext',
      onEmit: event => SettingsTabMessage.ExtensionEmitted({ event }),
    })

    return h.div
      .class(zenStyles.tabsScreen)
      .children(
        h.header.class(zenStyles.tabHeader).children(h.h1.class(zenStyles.tabHeading).children('Settings')),
        h.div.class(zenStyles.tabBody).children(themeSection, featuresSection, ...extensions, workspaceSection),
      )
  },
})

const component = SettingsTabNoDeps.pipe(Component.provide([], { local: true }))

export default { component, events: IslandEvents } satisfies IslandModule
