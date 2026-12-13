import type { UiContribution } from '@notrecode/runtime-contracts/ui'

/**
 * The Operations browser: every operation of the live registry, what implements it and what contributes to it, with one
 * plan opening inline as a table or a graph. One per layout, its Table | Graph choice kept in its own URL state.
 */
export const operationsPanel = {
  _tag: 'PanelKind',
  plugin: 'compositions',
  id: 'compositions.operations',
  title: 'Operations',
  description: 'Every operation, what implements it and contributes to it.',
  icon: 'plan',
  multiple: false,
  source: { _tag: 'Island', module: '@notrecode/compositions/ui/operations' },
} satisfies UiContribution

/**
 * The Compositions panel as data: the palette opens it, and the shell loads its code only then, from the plugin's own
 * `./ui/compositions` export — nothing of the panel is in the page's entry chunk.
 *
 * `multiple: true`: two Compositions panels are two independent views (their own open proposal, their own diff and
 * confirmation), which is what a second panel of one kind means (writing plugins, rule 7).
 */
export const compositionsPanel = {
  _tag: 'PanelKind',
  plugin: 'compositions',
  id: 'compositions',
  title: 'Compositions',
  description: 'Proposed changes to how operations compose, and every version.',
  icon: 'plan',
  multiple: true,
  source: { _tag: 'Island', module: '@notrecode/compositions/ui/compositions' },
} satisfies UiContribution
