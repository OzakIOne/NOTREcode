import type { Exposure } from '@notrecode/runtime-contracts/exposure'
import { shortcutsCheck, shortcutsList, shortcutsRemove, shortcutsSet } from './contracts.ts'

/** `notre shortcuts list|check|set|remove`, the agent and MCP tools and the web palette, from one declaration each. */
export const shortcutsExposures: ReadonlyArray<Exposure> = [
  {
    _tag: 'Tool',
    operation: shortcutsList.id,
    title: 'Keyboard shortcuts',
    cli: { path: ['shortcuts', 'list'], capabilities: ['config'] },
    render: {
      _tag: 'Text',
      lines: [
        { each: 'bindings', lines: ['{id}\t{keys|join:+}\t{steps.0.command}\t{layer}'], empty: 'no shortcuts.' },
        '{hasProfile|map:true=kept in your own profile,false=kept on this installation}',
      ],
    },
  },
  {
    _tag: 'Tool',
    operation: shortcutsCheck.id,
    title: 'Check a shortcut key',
    cli: { path: ['shortcuts', 'check'], capabilities: ['config'] },
    render: {
      _tag: 'Text',
      lines: [
        '{keys|join:+}: {holders|count} holder(s)',
        { each: 'holders', lines: ['  {id}\t{keys|join:+}'] },
        '[[refused: {refusal.message} — {refusal.hint}]]',
      ],
    },
  },
  {
    _tag: 'Tool',
    operation: shortcutsSet.id,
    title: 'Set a shortcut',
    cli: { path: ['shortcuts', 'set'], capabilities: ['config'] },
    render: { _tag: 'Text', lines: ['saved {binding.id} ({layer}); generation {generation|default:none}'] },
  },
  {
    _tag: 'Tool',
    operation: shortcutsRemove.id,
    title: 'Remove a shortcut',
    cli: { path: ['shortcuts', 'remove'], capabilities: ['config'] },
    render: { _tag: 'Text', lines: ['{removed|map:true=removed,false=not found} {id}'] },
  },
]
