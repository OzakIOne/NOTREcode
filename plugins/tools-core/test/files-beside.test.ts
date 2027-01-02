// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { FilesBeside } from '../src/ui/files-beside.ts'

const files = new Map([
  ['before.png', 'data:image/png;base64,QkVGT1JF'],
  ['shots/after 1.png', 'data:image/png;base64,QUZURVI='],
  ['css/page.css', 'h1{color:red;background:url(../before.png)} p::after{content:"</style><b>out</b>"}'],
])

const gather = (source: string) =>
  Effect.gen(function* () {
    const asked: string[] = []
    const read = (relative: string) =>
      Effect.suspend(() => {
        asked.push(relative)
        const found = files.get(relative)
        return found === undefined ? Effect.fail('It is gone.') : Effect.succeed(found)
      })
    const { source: written, missing } = yield* FilesBeside.gather(source, { picture: read, style: read })

    return { page: new DOMParser().parseFromString(written, 'text/html'), written, missing, asked }
  })

describe('the files beside a page', () => {
  it('names a file as a page opened from disk does: beside it, above its folder, or by its absolute path', () => {
    assert.strictEqual(FilesBeside.path('a.png?v=2#x'), 'a.png')
    assert.strictEqual(FilesBeside.path('./shots/after%201.png'), 'shots/after 1.png')
    assert.strictEqual(FilesBeside.path('../a.png', 'css/'), 'a.png')
    assert.strictEqual(FilesBeside.path('shots/a.png', '', 'reports/'), 'reports/shots/a.png')
    assert.strictEqual(FilesBeside.path('../shared/a.png', '', 'reports/week/'), 'reports/shared/a.png')
    assert.strictEqual(FilesBeside.path('../other/a.png', '', '/work/.tmp/page/'), '/work/.tmp/other/a.png', "the page's own folder may be hidden")
    assert.strictEqual(FilesBeside.path('/work/.tmp/shots/a%20b.png'), '/work/.tmp/shots/a b.png')
    assert.strictEqual(FilesBeside.path('file:///work/shots/a.png', '', 'reports/'), '/work/shots/a.png')
    assert.strictEqual(FilesBeside.path('file://localhost/work/a.png'), '/work/a.png')
    assert.strictEqual(FilesBeside.path('bg.png', '/work/css/', 'reports/'), '/work/css/bg.png', 'a style file names what it holds from its own folder')
    const nothing = ['../a.png', 'x/../../a.png', '%2e%2e/a.png', '..%2fa.png', '/../a.png', '//host/a.png', 'https://host/a.png', 'file://host/a.png']
    for (const address of [...nothing, String.raw`..\a.png`, String.raw`C:\a.png`, '.git/a.png', 'a/.ssh/b.png', '%', ''])
      assert.isUndefined(FilesBeside.path(address), address)
    assert.isUndefined(FilesBeside.path('../../../a.png', '', 'reports/week/'), 'above a relative folder is above the project')
  })

  it.effect('writes its pictures and styles into it, each read once', () =>
    Effect.gen(function* () {
      const { page, written, missing, asked } = yield* gather(
        '<!doctype html><link rel="stylesheet" href="css/page.css"><h1>Page</h1><img id="a" src="before.png"><img id="b" src="before.png">' +
          '<img id="c" src="before.png" srcset="shots/after%201.png 2x, gone.png 3x"><div style="background:url(before.png)"></div>',
      )
      assert.isTrue(written.startsWith('<!doctype html>'))
      assert.strictEqual(page.querySelector('#a')?.getAttribute('src'), files.get('before.png'))
      assert.strictEqual(page.querySelector('#b')?.getAttribute('src'), files.get('before.png'))
      assert.strictEqual(page.querySelector('#c')?.getAttribute('srcset'), `${files.get('shots/after 1.png')} 2x`)
      assert.include(page.querySelector('div')?.getAttribute('style') ?? '', 'QkVGT1JF')
      assert.isNull(page.querySelector('link'))
      assert.include(page.querySelector('style')?.textContent ?? '', `url("${files.get('before.png')}")`)
      assert.isNull(page.querySelector('b'), 'a style file writes no element into the page')
      assert.deepStrictEqual(missing, [{ kind: 'picture', path: 'gone.png', reason: 'It is gone.' }])
      assert.deepStrictEqual(asked.toSorted(), ['before.png', 'css/page.css', 'gone.png', 'shots/after 1.png'])
    }),
  )

  it.effect('asks for what the page names by path, and counts what stays out', () =>
    Effect.gen(function* () {
      const { missing, asked } = yield* gather(
        '<img src="../secret.png"><img src="https://example.invalid/a.png"><img src="/etc/b.png"><img src="data:image/png;base64,AA==">' +
          '<link rel="stylesheet" href="../x.css"><script src="chart.js"></script><style>@import "more.css"; @font-face{src:url(a.woff2)}</style>',
      )
      assert.deepStrictEqual(asked, ['/etc/b.png'], 'the server decides whether an absolute path may be read')
      const above = 'It leads above the folder the page was opened from, or into a hidden folder.'
      assert.deepStrictEqual(
        missing.map(({ path, reason }) => [path, reason]),
        [
          ['../secret.png', above],
          ['https://example.invalid/a.png', 'It is on the network, which this page cannot reach.'],
          ['/etc/b.png', 'It is gone.'],
          ['more.css', 'A style file that another style imports is not loaded.'],
          ['a.woff2', 'Fonts are not loaded.'],
          ['../x.css', above],
          ['chart.js', 'Only scripts written in the page itself run.'],
        ],
      )
      assert.strictEqual(FilesBeside.missingLine(missing), '7 files could not be loaded')
    }),
  )

  it.effect('reads a page opened by its absolute path with the pictures beside it, above it and named absolutely', () =>
    Effect.gen(function* () {
      const asked: string[] = []
      const read = (path: string) =>
        Effect.suspend(() => {
          asked.push(path)
          return Effect.succeed(`data:image/png;base64,${btoa(path)}`)
        })
      const { source, missing } = yield* FilesBeside.gather(
        '<img id="a" src="shots/a.png"><img id="b" src="../other/b.png"><img id="c" src="/work/elsewhere/c.png"><img id="d" src="file:///work/d.png">',
        { picture: read, style: read },
        '/work/.tmp/page/',
      )
      const page = new DOMParser().parseFromString(source, 'text/html')
      const drawn = ['a', 'b', 'c', 'd'].map(id => atob((page.querySelector(`#${id}`)?.getAttribute('src') ?? '').replace('data:image/png;base64,', '')))
      assert.deepStrictEqual(drawn, ['/work/.tmp/page/shots/a.png', '/work/.tmp/other/b.png', '/work/elsewhere/c.png', '/work/d.png'])
      assert.deepStrictEqual(missing, [])
      assert.strictEqual(asked.length, 4)
    }),
  )

  it('draws a page at once with the pictures it names still empty, and its words as they are', () => {
    const page = new DOMParser().parseFromString(
      FilesBeside.draft('<img id="a" src="shots/a.png" width="40"><img id="b" src="https://x.invalid/b.png"><p>words</p>', '/work/'),
      'text/html',
    )
    assert.match(page.querySelector('#a')?.getAttribute('src') ?? '', /^data:image\/gif;base64,/u)
    assert.strictEqual(page.querySelector('#a')?.getAttribute('width'), '40')
    assert.strictEqual(page.querySelector('#b')?.getAttribute('src'), 'https://x.invalid/b.png', 'what it cannot have stays as it is, and is counted')
    assert.strictEqual(page.querySelector('p')?.textContent, 'words')
  })

  it('leaves a page that carries everything itself as it is', () => {
    assert.isFalse(FilesBeside.named('<style>p{color:red}</style><p>one</p>'))
    assert.isTrue(FilesBeside.named('<img src="a.png">'))
    assert.strictEqual(FilesBeside.missingLine([]), '')
    assert.strictEqual(FilesBeside.missingLine([{ kind: 'style', path: 'a.css', reason: '' }]), '1 file could not be loaded')
    assert.strictEqual(FilesBeside.missingLine([{ kind: 'picture', path: 'a.png', reason: '' }]), '1 picture could not be loaded')
  })
})
