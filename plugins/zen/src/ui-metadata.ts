import type { UiContribution, UiDeclaration } from '@notrecode/runtime-contracts/ui'

/**
 * Phone-only Zen launcher in the More sheet (`compact === 'false'`): desktop already has its own focus mode and never
 * renders or downloads this launcher.
 */
export const zenLauncher = {
  _tag: 'SlotItem',
  plugin: 'zen',
  slot: 'shell.rail-foot',
  id: 'zen-mode',
  title: 'Zen mode',
  icon: 'chat',
  rank: 535,
  when: [{ param: 'compact', equals: 'false' }],
  source: { _tag: 'Island', module: '@notrecode/zen/ui/zen-launcher' },
} satisfies UiContribution

/** Default Zen dock tabs: any plugin may add tabs to `zen.tabs` or replace one of these via `SlotItem.replace`. */
const zenTabThreads = {
  _tag: 'SlotItem',
  plugin: 'zen',
  slot: 'zen.tabs',
  id: 'zen.tab.threads',
  title: 'Threads',
  icon: 'threads',
  rank: 100,
  source: { _tag: 'Island', module: '@notrecode/zen/ui/tab-threads' },
} satisfies UiContribution

const zenTabProjects = {
  _tag: 'SlotItem',
  plugin: 'zen',
  slot: 'zen.tabs',
  id: 'zen.tab.projects',
  title: 'Projects',
  icon: 'folder',
  rank: 150,
  source: { _tag: 'Island', module: '@notrecode/zen/ui/tab-projects' },
} satisfies UiContribution

const zenTabReview = {
  _tag: 'SlotItem',
  plugin: 'zen',
  slot: 'zen.tabs',
  id: 'zen.tab.review',
  title: 'Review',
  icon: 'review',
  rank: 175,
  requires: ['reviews.list'],
  source: { _tag: 'Island', module: '@notrecode/zen/ui/tab-review' },
} satisfies UiContribution

const zenTabPrs = {
  _tag: 'SlotItem',
  plugin: 'zen',
  slot: 'zen.tabs',
  id: 'zen.tab.prs',
  title: 'PRs',
  icon: 'pullRequest',
  rank: 200,
  requires: ['prSteward.list'],
  source: { _tag: 'Island', module: '@notrecode/zen/ui/tab-prs' },
} satisfies UiContribution

const zenTabSearch = {
  _tag: 'SlotItem',
  plugin: 'zen',
  slot: 'zen.tabs',
  id: 'zen.tab.search',
  title: 'Search',
  icon: 'search',
  rank: 250,
  source: { _tag: 'Island', module: '@notrecode/zen/ui/tab-search' },
} satisfies UiContribution

const zenTabUsage = {
  _tag: 'SlotItem',
  plugin: 'zen',
  slot: 'zen.tabs',
  id: 'zen.tab.usage',
  title: 'Usage',
  icon: 'gauge',
  rank: 300,
  requires: ['usage.dashboard'],
  source: { _tag: 'Island', module: '@notrecode/zen/ui/tab-usage' },
} satisfies UiContribution

const zenTabSettings = {
  _tag: 'SlotItem',
  plugin: 'zen',
  slot: 'zen.tabs',
  id: 'zen.tab.settings',
  title: 'Settings',
  icon: 'settings',
  rank: 900,
  source: { _tag: 'Island', module: '@notrecode/zen/ui/tab-settings' },
} satisfies UiContribution

/** Optional new-thread setup controls: appear automatically only while the backing plugin operations are served. */
const zenStartFleet = {
  _tag: 'SlotItem',
  plugin: 'zen',
  slot: 'zen.thread.start',
  id: 'zen.start.fleet',
  title: 'Fleet host picker',
  icon: 'globe',
  rank: 100,
  requires: ['fleet.hosts'],
  source: { _tag: 'Island', module: '@notrecode/zen/ui/start-fleet' },
} satisfies UiContribution

const zenStartModel = {
  _tag: 'SlotItem',
  plugin: 'zen',
  slot: 'zen.thread.start',
  id: 'zen.start.model',
  title: 'Model & reasoning picker',
  icon: 'model',
  rank: 150,
  requires: ['models.list'],
  source: { _tag: 'Island', module: '@notrecode/zen/ui/start-model' },
} satisfies UiContribution

const zenStartWorkspace = {
  _tag: 'SlotItem',
  plugin: 'zen',
  slot: 'zen.thread.start',
  id: 'zen.start.workspace',
  title: 'Workspace & branch',
  icon: 'folder',
  rank: 200,
  requires: ['workspaces.create'],
  source: { _tag: 'Island', module: '@notrecode/zen/ui/start-workspace' },
} satisfies UiContribution

/** Optional thread header action: changes/diff viewer appears only while `vcs.diff` is served. */
const zenHeaderDiff = {
  _tag: 'SlotItem',
  plugin: 'zen',
  slot: 'zen.thread.header',
  id: 'zen.header.diff',
  title: 'Changes viewer',
  icon: 'diff',
  rank: 100,
  requires: ['vcs.diff'],
  source: { _tag: 'Island', module: '@notrecode/zen/ui/header-diff' },
} satisfies UiContribution

/** Optional thread header action: live app preview via portals (`portals.list`). */
const zenHeaderPreview = {
  _tag: 'SlotItem',
  plugin: 'zen',
  slot: 'zen.thread.header',
  id: 'zen.header.preview',
  title: 'Preview',
  icon: 'play',
  rank: 150,
  requires: ['portals.list'],
  source: { _tag: 'Island', module: '@notrecode/zen/ui/header-preview' },
} satisfies UiContribution

export const zenUiEntries: ReadonlyArray<UiDeclaration> = [
  zenLauncher,
  zenTabThreads,
  zenTabProjects,
  zenTabReview,
  zenTabPrs,
  zenTabSearch,
  zenTabUsage,
  zenTabSettings,
  zenStartFleet,
  zenStartModel,
  zenStartWorkspace,
  zenHeaderDiff,
  zenHeaderPreview,
]
