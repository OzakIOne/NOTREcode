import { assert, describe, it } from '@effect/vitest'
import { createRegistry } from '@notrecode/docklayout/ui/body'
import type { MenuItem, PageCommand } from '@notrecode/runtime-contracts/ui'
import { withRequires } from '../src/web/shell/page-registry.ts'

/** The operations this test's page serves: an entry that requires one of them is offered only once it is here. */
const served = new Set<string>()
const servesAll = (requires: ReadonlyArray<string> | undefined) => requires === undefined || requires.every(id => served.has(id))

const publish: PageCommand = {
  _tag: 'PageCommand',
  plugin: 'invites',
  id: 'page.invites.publish',
  title: 'Share from here',
  description: 'Open Share on its Publish tab with the range starting at this message.',
  input: { type: 'object', properties: {} },
  authority: 'human',
  requires: ['shareLinks.list'],
  run: { _tag: 'PageEvent', event: 'notre:share-publish', input: { threadId: '{input.threadId}', messageId: '{input.messageId}' } },
}

const fromMessage: MenuItem = {
  _tag: 'MenuItem',
  plugin: 'invites',
  id: 'share-from-here',
  menu: 'message',
  title: 'Share from here',
  icon: 'globe',
  command: 'page.invites.publish',
  input: { threadId: '{threadId}', messageId: '{messageId}' },
  requires: ['shareLinks.list'],
}

describe('an entry that requires an operation', () => {
  it('is left out of the palette and the message menu while no enabled plugin serves it, and offered once one does', () => {
    served.clear()
    const registry = withRequires(createRegistry({}), servesAll)
    registry.registerPageCommand(publish)
    registry.registerMenuItem(fromMessage)

    assert.deepStrictEqual(registry.pageCommands(), [])
    assert.deepStrictEqual(registry.menuItems(), [])

    served.add('shareLinks.list')
    assert.deepStrictEqual(
      registry.pageCommands().map(command => command.id),
      ['page.invites.publish'],
    )
    assert.deepStrictEqual(
      registry.menuItems().map(item => item.id),
      ['share-from-here'],
    )
  })

  it('an entry with no requirement is always offered', () => {
    served.clear()
    const registry = withRequires(createRegistry({}), servesAll)
    registry.registerPageCommand({ ...publish, id: 'page.invites.free', requires: [] })
    assert.strictEqual(registry.pageCommands().length, 1)
  })
})
