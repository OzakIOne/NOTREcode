import { assert, describe, it } from '@effect/vitest'
import { Capture } from '../src/capture.ts'

/** dshfiles' capture grammar on a brain dump (plugins/backlog/README.md D1). */
describe('capture grammar', () => {
  it('one text is one item: the first line the title, the rest the body; kind, priority and tags come out of the title', () => {
    assert.deepStrictEqual(Capture.parse('bug: login fails on Safari !1 #web\nrepro: open /login in Safari 17'), [
      { title: 'login fails on Safari', body: 'repro: open /login in Safari 17', priority: 'urgent', tags: ['bug', 'web'] },
    ])
    assert.deepStrictEqual(Capture.parse('Should the feed hide done items?'), [
      { title: 'Should the feed hide done items?', body: '', priority: undefined, tags: ['question'] },
    ])
  })

  it('a list is one item per entry, whatever the marker; blank lines and empty entries are dropped', () => {
    const items = Capture.parse('- idea: dark mode for the board\n\n* todo: port the feed !3\n1. ship b:k3f9 #release\n[ ] #only-a-tag')
    assert.deepStrictEqual(
      items.map(item => [item.title, item.priority, item.tags.join(',')]),
      [
        ['dark mode for the board', undefined, 'idea'],
        ['port the feed', 'medium', 'task'],
        ['ship b:k3f9', undefined, 'release'],
      ],
    )
  })

  it('an unknown prefix stays in the title; a blank text captures nothing', () => {
    assert.strictEqual(Capture.parse('Re: the sync plan')[0]?.title, 'Re: the sync plan')
    assert.deepStrictEqual(Capture.parse('  \n  '), [])
  })

  it('titles that differ in case, spacing and punctuation read as the same work', () => {
    assert.strictEqual(Capture.titleKey('Fix  the Login!'), Capture.titleKey('fix the login'))
  })
})
