import type { UiContribution } from '@notrecode/runtime-contracts/ui'

/**
 * The PR steward under a pull request in its detail panel (`pull-request.sections`): what `prSteward.status` knows of
 * this repository's pull request, with Check now and Watch running the steward's own operations. The slot carries the
 * repository root and the pull request number as island params; the island resolves the repository and reads the
 * steward. A disabled pr-steward plugin contributes no entry, so the section is simply not there.
 */
export const pullRequestSection = {
  _tag: 'SlotItem',
  plugin: 'pr-steward',
  slot: 'pull-request.sections',
  id: 'pr-steward.section',
  title: 'PR steward',
  requires: ['prSteward.list', 'prSteward.status', 'prSteward.check', 'prSteward.watch', 'vcs.pullRequest.overview'],
  source: { _tag: 'Island', module: '@notrecode/pr-steward/ui/pull-request-section' },
} satisfies UiContribution
