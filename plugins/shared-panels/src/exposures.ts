import type { Exposure } from '@notrecode/runtime-contracts/exposure'

/**
 * Who reaches the shared panels: agents read values once with a tool and change them with another; only an open panel
 * follows them.
 */
export const entries: ReadonlyArray<Exposure> = [
  {
    _tag: 'Tool',
    operation: 'sharedPanels.history',
    title: 'List shared panel history',
    render: {
      _tag: 'Text',
      lines: [{ each: 'changes', lines: ['{seq}  {writer}  {runId}  {at|time}  {keys|json}'], empty: 'No changes yet' }, 'Next before: {nextBefore}'],
    },
  },
  { _tag: 'View', operation: 'sharedPanels.compact', reason: 'Only a person managing the panel can remove older changes on the page.' },
  { _tag: 'View', operation: 'sharedPanels.restore', reason: 'Only a person with edit rights can restore a panel from its history on the page.' },
  {
    _tag: 'Tool',
    operation: 'sharedPanels.get',
    title: 'Read the shared panels of a thread, a project or the installation',
    render: {
      _tag: 'Table',
      rows: 'panels',
      columns: [
        { label: 'KIND', value: '{kind}' },
        { label: 'PANEL', value: '{panel}' },
        { label: 'UPDATED', value: '{updatedAt|time}' },
        { label: 'VALUES', value: '{values|json}' },
      ],
      empty: 'nothing is set in these shared panels',
    },
  },
  {
    _tag: 'View',
    operation: 'sharedPanels.revertRun',
    reason: 'only a person editing the panel can revert an agent run from the page',
  },
  { _tag: 'Tool', operation: 'sharedPanels.undo', title: 'Undo your change to a shared panel', render: { _tag: 'Text', lines: ['{panel}  saved {saved}'] } },
  {
    _tag: 'Tool',
    operation: 'sharedPanels.change',
    title: 'Change values of a shared panel as the agent',
    render: {
      _tag: 'Text',
      lines: ['{panel}  saved {saved}', { each: 'conflicts', lines: ['  changed since: {key} at revision {revision}  {value|json}'] }],
    },
  },
  {
    _tag: 'Tool',
    operation: 'sharedPanels.kinds',
    title: 'List the kinds of shared panels',
    render: {
      _tag: 'Text',
      lines: [{ each: '', lines: ['{kind}  {plugin}  written by {writers}'], empty: 'no plugin shares a panel' }],
    },
  },
  {
    _tag: 'View',
    operation: 'sharedPanels.watch',
    reason: 'an open panel follows its values to redraw on every device; an agent reads them once with sharedPanels.get',
  },
  {
    _tag: 'View',
    operation: 'sharedPanels.look',
    reason: 'an open panel draws who else looks at it and where, on the screen of a person; an agent is never among them',
  },
  {
    _tag: 'View',
    operation: 'sharedPanels.show',
    reason: 'an open panel tells where its person is in it, as they move; it is refused to a program, which has no place there',
  },
  {
    _tag: 'View',
    operation: 'sharedPanels.set',
    reason: 'an open panel writes what people set in it, as the person; an agent changes values with sharedPanels.change, recorded as the agent',
  },
  { _tag: 'Internal', operation: 'sharedPanels.check', reason: 'asks the plugin that owns a kind which panel an id stands for, before a read or a write' },
  {
    _tag: 'Internal',
    operation: 'sharedPanels.seen',
    reason: 'shared panels ask presence whether the caller chose to be shown, and by which name, before showing them',
  },
  {
    _tag: 'Internal',
    operation: 'sharedPanels.seenChanged',
    reason: 'presence, on the server, tells shared panels that a person hid, so others stop seeing them at once; no page, guest or agent calls it',
  },
  {
    _tag: 'Internal',
    operation: 'sharedPanels.seenOf',
    reason: 'shared panels ask presence whether the people who wrote values chose to be shown, before naming them to an agent or a reader',
  },
  { _tag: 'Internal', operation: 'sharedPanels.seed', reason: 'the plugin that owns a kind copies what it kept before into a panel that holds nothing' },
  {
    _tag: 'Internal',
    operation: 'sharedPanels.changeAs',
    reason:
      'an installed plugin sets values of the kinds it declares, as itself, for the person or agent whose call it answers; no channel serves it, a plugin reaches it by its grant',
  },
  { _tag: 'Internal', operation: 'sharedPanels.refresh', reason: 'the plugin that owns a kind calls it after an id came to stand for another panel' },
]
