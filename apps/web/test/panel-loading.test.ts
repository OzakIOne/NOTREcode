import { PoolsNoDeps } from '@notrecode/pools/ui/pools'
import { PacksNoDeps } from '@notrecode/plugin-manager/ui/packs'
import { SpacesNoDeps } from '@notrecode/spaces/ui/spaces'
import { PoliciesNoDeps } from '@notrecode/policies/ui/policies'
import { PromptsNoDeps } from '@notrecode/prompt-stash/ui/prompts'
import { CheckpointsNoDeps } from '@notrecode/checkpoints/ui/checkpoints'
import { TeamNoDeps } from '@notrecode/team/ui/team'
import { DropsNoDeps } from '@notrecode/drop/ui/drop'
import { CompositionsNoDeps } from '@notrecode/compositions/ui/compositions'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { it } from '@effect/vitest'

import { InstructionsNoDeps } from '@notrecode/instructions/ui/instructions'
import { SkillsNoDeps } from '@notrecode/skills/ui/skills'
import { RunsNoDeps } from '@notrecode/runs/ui/runs'
import { MemoryNoDeps } from '@notrecode/memory/ui/memory'
import { WhatsNewNoDeps } from '@notrecode/plugin-manager/ui/whats-new'

// Stop at init, before any read can resolve. A first paint must not claim the result is empty.
const panels = {
  drop: () => HtmlScene.start(DropsNoDeps, {}),
  compositions: () => HtmlScene.start(CompositionsNoDeps, {}),
  instructions: () => HtmlScene.start(InstructionsNoDeps, {}),
  skills: () => HtmlScene.start(SkillsNoDeps, {}),
  runs: () => HtmlScene.start(RunsNoDeps, {}),
  memory: () => HtmlScene.start(MemoryNoDeps, {}),
  'whats-new': () => HtmlScene.start(WhatsNewNoDeps, {}),
  team: () => HtmlScene.start(TeamNoDeps, {}),
  checkpoints: () => HtmlScene.start(CheckpointsNoDeps, {}),
  prompts: () => HtmlScene.start(PromptsNoDeps, {}),
  policies: () => HtmlScene.start(PoliciesNoDeps, {}),
  spaces: () => HtmlScene.start(SpacesNoDeps, {}),
  packs: () => HtmlScene.start(PacksNoDeps, {}),
  pools: () => HtmlScene.start(PoolsNoDeps, {}),
}
for (const [name, start] of Object.entries(panels)) {
  it(name + ' waits for its first answer', () => {
    const scene = start()
    scene.expect(Locator.attr('data-' + name + '-loading')).toExist()
    scene.expect(Locator.attr('data-' + name + '-empty')).toBeAbsent()
    scene.expect(Locator.attr('id', name + '-empty')).toBeAbsent()
  })
}
