import type { UiContribution } from '@notrecode/runtime-contracts/ui'

/**
 * The Skills panel: the skills agents can load, searched, read and removed. `rail: true` gives it a tab in the left rail;
 * the palette opens it in the main area (`opensIn: 'main'`). Settings › Skills keeps only the plugin's configuration
 * (`SkillsSettings`: the project folders that hold skills).
 */
export const skillsPanel = {
  _tag: 'PanelKind',
  plugin: 'skills',
  id: 'skills',
  title: 'Skills',
  icon: 'book',
  multiple: false,
  rail: true,
  opensIn: 'main',
  description: 'The skills agents can load, and their instructions.',
  keywords: 'skills instructions import remove SKILL.md',
  source: { _tag: 'Island', module: '@notrecode/skills/ui/skills' },
} satisfies UiContribution

/** The composer's `@skill:` (and the slash menu's skills): a skill the turn loads by name. */
export const skillsMentionSource = {
  _tag: 'MentionSource',
  plugin: 'skills',
  id: 'skills.skills',
  kind: 'skill',
  title: 'Skills',
  icon: 'book',
  rank: 10,
  bare: 3,
  operation: 'skills.list',
  input: { thread: '{threadId}', project: '{project}' },
  target: 'name',
  detail: ['{description}'],
  search: ['{name}'],
  chip: { read: { operation: 'skills.list', input: {}, match: 'name' }, prefix: '/', card: ['{description}'] },
} satisfies UiContribution
