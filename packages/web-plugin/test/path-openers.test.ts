import { assert, describe, it } from '@effect/vitest'
import type { PathOpener } from '@notrecode/runtime-contracts/ui'
import { fileLocation, pathOpening } from '../src/path-openers.ts'

/** Which opener a linked path runs: extensions claim it, the highest priority wins, the input is filled from the link. */

const opener = (over: Partial<PathOpener>): PathOpener => ({
  _tag: 'PathOpener',
  plugin: 'host-open',
  id: 'editor',
  title: 'Open in editor',
  command: 'page.hostopen.path',
  input: { thread: '{threadId}', path: '{path}', line: '{line}' },
  ...over,
})

describe('pathOpening', () => {
  it('fills the path, the line as a number and the thread', () => {
    assert.deepStrictEqual(pathOpening({ openers: [opener({})], facts: { path: 'src/a.ts', line: 42, threadId: 't1' } }), {
      title: 'Open in editor',
      command: 'page.hostopen.path',
      input: { thread: 't1', path: 'src/a.ts', line: 42 },
    })
  })

  it('leaves out the line a link does not name', () => {
    assert.deepStrictEqual(pathOpening({ openers: [opener({})], facts: { path: 'README.md', line: undefined, threadId: 't1' } })?.input, {
      thread: 't1',
      path: 'README.md',
    })
  })

  it('writes the address of the page that shows the file, its parameters encoded', () => {
    const page = opener({ address: { file: '{path}', thread: '{threadId}' }, newTab: true })
    const opening = pathOpening({ openers: [page], facts: { path: '/w/.tmp/a b&c.html', line: undefined, threadId: 't1' } })
    assert.strictEqual(opening?.href, '/?file=%2Fw%2F.tmp%2Fa+b%26c.html&thread=t1')
    assert.isTrue(opening?.newTab)
    assert.strictEqual(pathOpening({ openers: [page], facts: { path: 'a.html', line: undefined, threadId: '' } })?.href, '/?file=a.html')
  })

  it('runs the highest priority opener whose extensions claim the path, and none when no opener claims it', () => {
    const viewer = opener({ plugin: 'viewer', id: 'images', title: 'View image', command: 'page.viewer.image', extensions: ['PNG'], priority: 10 })
    const facts = (path: string) => ({ path, line: undefined, threadId: 't1' })
    assert.strictEqual(pathOpening({ openers: [opener({}), viewer], facts: facts('shots/a.png') })?.title, 'View image')
    assert.strictEqual(pathOpening({ openers: [opener({}), viewer], facts: facts('src/a.ts') })?.title, 'Open in editor')
    assert.isUndefined(pathOpening({ openers: [viewer], facts: facts('src/a.ts') }))
  })

  it('runs an opener only for a link carrying the facts it needs, and fills the templates inside an object input', () => {
    const viewer = opener({
      plugin: 'code-viewer',
      id: 'viewer',
      title: 'Open in viewer',
      command: 'page.codeviewer.open',
      input: { source: { _tag: 'File', thread: '{threadId}', revision: '{revision}', path: '{path}' }, path: '{path}', line: '{line}' },
      needs: ['revision'],
      priority: 2,
    })
    const files = opener({ plugin: 'tools-core', id: 'files', title: 'Open in Files', command: 'page.files.open', priority: 1 })
    assert.strictEqual(pathOpening({ openers: [files, viewer], facts: { path: 'src/a.ts', line: 3, threadId: 't1' } })?.title, 'Open in Files')
    assert.deepStrictEqual(pathOpening({ openers: [files, viewer], facts: { path: 'src/a.ts', line: 3, threadId: '', revision: 'abc123' } }), {
      title: 'Open in viewer',
      command: 'page.codeviewer.open',
      input: { source: { _tag: 'File', revision: 'abc123', path: 'src/a.ts' }, path: 'src/a.ts', line: 3 },
    })
  })

  it('offers a path the revision did not hold only to an opener that takes unversioned files', () => {
    const files = opener({ plugin: 'tools-core', id: 'files', title: 'Open in Files', command: 'page.files.open' })
    const download = opener({ plugin: 'tools-core', id: 'download', title: 'Download', command: 'page.files.download', extensions: ['zip'], unversioned: true })
    const opening = (path: string) => pathOpening({ openers: [files, download], facts: { path, line: undefined, threadId: 't1', unversioned: true } })?.title
    assert.strictEqual(opening('dist/site.zip'), 'Download')
    assert.isUndefined(opening('src/later.ts'))
  })

  it('ignores a change opener for an ordinary link, even at a higher priority', () => {
    const files = opener({ plugin: 'tools-core', id: 'files', title: 'Open in Files', command: 'page.files.open' })
    const change = opener({
      plugin: 'code-viewer',
      id: 'change',
      title: 'Open the change',
      command: 'page.codeviewer.open',
      input: { source: { _tag: 'ChangeSet', thread: '{threadId}' }, path: '{path}' },
      needs: ['path', 'threadId'],
      priority: 99,
      change: true,
    })
    assert.strictEqual(pathOpening({ openers: [files, change], facts: { path: 'src/a.ts', line: 3, threadId: 't1' } })?.title, 'Open in Files')
    assert.isUndefined(pathOpening({ openers: [change], facts: { path: 'src/a.ts', line: undefined, threadId: 't1' } }))
  })

  it('runs a change opener for a changed file even at a lower priority, its nested source thread filled', () => {
    const files = opener({ plugin: 'tools-core', id: 'files', title: 'Open in Files', command: 'page.files.open', priority: 90 })
    const change = opener({
      plugin: 'code-viewer',
      id: 'change',
      title: 'Open the change',
      command: 'page.codeviewer.open',
      input: { source: { _tag: 'ChangeSet', thread: '{threadId}' }, path: '{path}' },
      needs: ['path', 'threadId'],
      priority: 1,
      change: true,
    })
    assert.deepStrictEqual(pathOpening({ openers: [files, change], facts: { path: 'src/a.ts', line: 3, threadId: 't1', change: true } }), {
      title: 'Open the change',
      command: 'page.codeviewer.open',
      input: { source: { _tag: 'ChangeSet', thread: 't1' }, path: 'src/a.ts' },
    })
  })

  it('falls back to the ordinary opener for a changed file when no change opener fits', () => {
    const files = opener({ plugin: 'tools-core', id: 'files', title: 'Open in Files', command: 'page.files.open' })
    const change = opener({
      plugin: 'code-viewer',
      id: 'change',
      title: 'Open the change',
      command: 'page.codeviewer.open',
      input: { source: { _tag: 'ChangeSet', thread: '{threadId}' }, path: '{path}' },
      needs: ['path', 'threadId'],
      extensions: ['md'],
      change: true,
    })
    assert.strictEqual(
      pathOpening({ openers: [files, change], facts: { path: 'src/a.ts', line: undefined, threadId: 't1', change: true } })?.title,
      'Open in Files',
    )
    assert.strictEqual(
      pathOpening({ openers: [files, change], facts: { path: 'README.md', line: undefined, threadId: 't1', change: true } })?.title,
      'Open the change',
    )
  })
})

describe('fileLocation', () => {
  it('reads a reporter location with its optional column', () => {
    assert.deepStrictEqual(fileLocation('src/a.ts:12'), { path: 'src/a.ts', line: 12 })
    assert.deepStrictEqual(fileLocation('src/a.ts:12:3'), { path: 'src/a.ts', line: 12 })
    assert.strictEqual(fileLocation('src/a.ts'), null)
  })
})
