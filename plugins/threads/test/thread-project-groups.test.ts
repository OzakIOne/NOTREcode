import { assert, describe, it } from '@effect/vitest'
import type { Thread } from '@notrecode/threads/contracts'
import { ThreadRow } from '../src/ui/thread-list-helpers.ts'

const thread = (id: string, project: string | null, updatedAt: number): Thread => ({
  id,
  title: id,
  project,
  createdBy: { id: 'web-dev', kind: 'human', installation: null },
  createdAt: 1,
  updatedAt,
  archivedAt: null,
  forkedFrom: null,
  importedFrom: null,
})

describe('thread list project groups', () => {
  it('groups threads by project, named projects first in name order and the projectless last', () => {
    const groups = ThreadRow.projectGroups(
      [thread('a', '/work/harness', 5), thread('b', null, 9), thread('c', '/work/alpha', 7), thread('d', '/work/harness', 3)],
      [],
    )
    assert.deepStrictEqual(
      groups.map(group => group.key),
      ['/work/alpha', '/work/harness', ''],
    )
    assert.deepStrictEqual(
      groups.find(group => group.key === '/work/harness')?.threads.map(item => item.id),
      ['a', 'd'],
      'a group keeps newest first',
    )
    assert.strictEqual(groups[2]?.label, 'No project')
  })

  it('a known project with no thread yet keeps its own empty group', () => {
    const groups = ThreadRow.projectGroups([thread('a', '/work/harness', 5)], [], 'recent', ['/work/new-app', '/work/harness'])
    assert.deepStrictEqual(
      groups.map(group => [group.key, group.threads.length]),
      [
        ['/work/harness', 1],
        ['/work/new-app', 0],
      ],
    )
  })

  it('heads two folders of the same name with the parent that tells them apart', () => {
    const groups = ThreadRow.projectGroups(
      [thread('a', '/home/me/a/project', 5), thread('b', '/home/me/b/project', 4), thread('c', '/home/me/dev/harness', 3)],
      [],
    )
    assert.deepStrictEqual(
      groups.map(group => [group.key, group.label]),
      [
        ['/home/me/a/project', 'a/project'],
        ['/home/me/b/project', 'b/project'],
        ['/home/me/dev/harness', 'harness'],
      ],
      'only the namesakes grow a parent',
    )
  })

  it('orders project groups by latest activity for recent, oldest for oldest, and alphabetically for title', () => {
    const threads = [thread('a', '/work/alpha', 5), thread('b', '/work/zeta', 20), thread('c', '/work/mid', 12), thread('d', null, 99)]
    assert.deepStrictEqual(
      ThreadRow.projectGroups(threads, [], 'recent', ['/work/empty']).map(group => group.key),
      ['/work/zeta', '/work/mid', '/work/alpha', '/work/empty', ''],
      'recent puts most recently active projects first, empty projects after, No project last',
    )
    assert.deepStrictEqual(
      ThreadRow.projectGroups(threads, [], 'oldest', ['/work/empty']).map(group => group.key),
      ['/work/alpha', '/work/mid', '/work/zeta', '/work/empty', ''],
      'oldest puts least recently active projects first',
    )
    assert.deepStrictEqual(
      ThreadRow.projectGroups(threads, [], 'title').map(group => group.key),
      ['/work/alpha', '/work/mid', '/work/zeta', ''],
      'title keeps alphabetical A-Z order',
    )
    assert.deepStrictEqual(
      ThreadRow.projectGroups(threads, [], 'title-desc').map(group => group.key),
      ['/work/zeta', '/work/mid', '/work/alpha', ''],
      'title-desc reverses alphabetical order',
    )
  })

  it('collapses a group without touching the others', () => {
    const threads = [thread('a', '/work/harness', 5), thread('b', null, 9)]
    const groups = ThreadRow.projectGroups(threads, [''])
    assert.deepStrictEqual(
      groups.map(group => group.collapsed),
      [false, true],
    )
    assert.strictEqual(ThreadRow.projectLabel('/work/harness'), 'harness', 'a group is named by its folder')
  })

  it('names the archived toast and normalises a typed title', () => {
    assert.strictEqual(ThreadRow.archiveToast('Fix the sidebar'), 'Archived “Fix the sidebar”')
    assert.strictEqual(ThreadRow.archiveToast('Fix the sidebar', ['1 automation turned off']), 'Archived “Fix the sidebar” · 1 automation turned off')
    assert.strictEqual(ThreadRow.renameTitle('  Release notes  '), 'Release notes')
    assert.isNull(ThreadRow.renameTitle('   '), 'an empty title cancels the rename')
    assert.strictEqual(ThreadRow.renameTitle('x'.repeat(250))?.length, 200)
  })
})
