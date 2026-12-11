import { describe, it } from '@effect/vitest'
import { Menu, MenuEvents } from '@effect/ui-kit'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { IslandEvents } from '@maocode/web-plugin'
import { Effect } from 'effect'
import { Load, Message, ThreadToolsNoDeps } from '../src/ui/tools.ts'

const presets = [
  { id: 'designer', name: 'Designer', tools: { deny: ['vcs.push'], rules: [{ tool: 'shell.run' }, { tool: 'vcs.rebase' }] } },
  { id: 'reviewer', name: 'Reviewer', tools: { allow: ['fs.read'] } },
]
const agents = [
  { id: 'designer', name: 'Designer', glyph: 'pen', description: 'UI, copy and visual polish from screenshots.', policy: 'designer', isDefault: false },
  { id: 'default', name: 'maocode', glyph: '', description: 'The default coding agent.', policy: null, isDefault: true },
  {
    id: 'reviewer',
    name: 'Reviewer',
    glyph: 'shield',
    description: 'Reads the change and reports problems ranked by impact, with file and line for each, and how to fix it; a long brief.',
    policy: 'reviewer',
    isDefault: false,
  },
]

/**
 * Owner round 51: "These tool profiles should just be agent profiles (or All tools)." The composer menu picks an agent
 * profile; its policy (a preset, else All tools) shows in the details, which keep one height.
 */
describe('the composer agent menu', () => {
  it.effect('lists the agent profiles with the default first, details each one’s policy, and a pick runs the thread as it', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadToolsNoDeps, {})
      s.expectExact(Load.make()).resolve(Load, Message.Loaded({ thread: 't-1', agents, presets, current: 'default' }))
      const trigger = Locator.attr('id', 'thread-tools-t-1')
      // Owner d22#1099: the select reads "Agent" while the thread runs the default profile.
      s.expect(trigger).toHaveText('Agent')
      s.expect(trigger).toHaveAttribute('aria-label', 'Agent for this thread: Agent')
      s.expect(Locator.attr('aria-label', 'Agent for this thread')).toHaveText(/^maocode\s*Default.*Designer.*Reviewer/u)
      s.expect(Locator.inside(Locator.attr('data-agent-option', 'designer'), Locator.attr('data-agent-icon', 'designer'))).toHaveAttribute('data-icon', 'pen')
      s.expect(Locator.inside(Locator.attr('data-agent-option', 'default'), Locator.attr('data-agent-icon', 'default'))).toHaveAttribute('data-icon', 'bot')
      // The default agent's policy is All tools.
      s.expect(Locator.attr('data-agent-policy', 'all')).toHaveText('All tools.')
      s.childEmit(Menu, 'thread-tools', MenuEvents.Highlighted({ value: 'designer', reason: 'pointer' }))
      s.expect(Locator.attr('data-agent-detail', 'designer')).toHaveText(
        /^UI, copy and visual polish from screenshots\.\s*Designer: All tools but vcs\.push\. Refuses 2 kinds of call\.$/u,
      )
      // Picking the row already checked changes nothing.
      s.childEmit(Menu, 'thread-tools', MenuEvents.Picked({ value: 'default' }))
      s.expectNone()
      s.childEmit(Menu, 'thread-tools', MenuEvents.Picked({ value: 'reviewer' })).emitted(
        IslandEvents.RunCommand({ command: 'picker.agent', input: { agent: 'reviewer' } }),
      )
      s.expect(trigger).toHaveText('Reviewer')
    }),
  )

  it.effect('a new thread starts on the page’s pick and drops an older tools draft', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadToolsNoDeps, {})
      s.expectExact(Load.make())
        .resolve(Load, Message.Loaded({ thread: '', agents, presets, current: 'designer' }))
        .emitted(IslandEvents.ThreadSettingDrafted({ key: 'agent-presets.preset', value: null }))
      s.expect(Locator.attr('id', 'thread-tools')).toHaveText('Designer')
    }),
  )
})
