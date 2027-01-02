import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { SandboxedPage } from '@notrecode/web-plugin/sandboxed-page'
import { Effect } from 'effect'
import { PathOutsideWorkspace } from '../src/contracts.ts'
import { CopyPath, FilePageMessage, FilePageNoDeps, GatherFiles, OpenInBrowser, ReadFile, refusal, SaveFile, Shown } from '../src/ui/file-page.ts'

const opened = (path: string, shown: typeof Shown.Type, local = false) =>
  Effect.map(HtmlScene.make(FilePageNoDeps, { path, thread: 't1', local }), s =>
    s.expectExact(ReadFile.make({ path, thread: 't1' })).resolve(ReadFile, FilePageMessage.Read({ shown })),
  )

describe('a file in a browser tab of its own', () => {
  it.effect('draws a page in the frame that has its own policy, never as a document of the app', () =>
    Effect.gen(function* () {
      const s = yield* opened('/w/.tmp/one.html', Shown.Page({ source: '<p>one</p>', missing: [] }))
      const frame = Locator.attr('data-file-page', 'page')
      s.expect(frame).toHaveAttribute('sandbox', 'allow-scripts')
      s.expectMount(SandboxedPage.drawnFile({ label: 'one.html', source: '<p>one</p>' }))
      s.expect(Locator.attr('data-file-page', 'missing')).toBeAbsent()
      s.expect(HtmlLocator.role('button', { name: 'Open in browser' })).toBeAbsent()
    }),
  )

  it.effect("opens the page itself from disk on the server's own machine, and says why when it cannot", () =>
    Effect.gen(function* () {
      const s = yield* opened('/w/.tmp/one.html', Shown.Page({ source: '<p>one</p>', missing: [] }), true)
      s.expectMount(SandboxedPage.drawnFile({ label: 'one.html', source: '<p>one</p>' }))
      s.click(HtmlLocator.role('button', { name: 'Open in browser' }))
        .expectExact(OpenInBrowser.make({ path: '/w/.tmp/one.html', thread: 't1' }))
        .resolve(OpenInBrowser, FilePageMessage.Opened({ problem: 'The page is outside this project.' }))
        .expect(Locator.attr('data-file-page', 'bar'))
        .toHaveText(/The page is outside this project/u)
    }),
  )

  it.effect('draws the text of a page at once, its pictures when they are in, and says in one line what is missing', () =>
    Effect.gen(function* () {
      const source = '<img src="one.png"><p>words</p>'
      // What `FilesBeside.draft` makes of it (its own test): the picture empty until it is read.
      const draft =
        '<html><head></head><body><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"><p>words</p></body></html>'
      const s = yield* opened('/w/.tmp/one.html', Shown.Gathering({ source, draft }))
      s.expectMount(SandboxedPage.drawnFile({ label: 'one.html', source: draft }))
      s.expectExact(GatherFiles.make({ path: '/w/.tmp/one.html', thread: 't1', source })).resolve(
        GatherFiles,
        FilePageMessage.Read({
          shown: Shown.Page({ source, missing: [{ kind: 'picture', path: 'one.png', reason: 'This file is gone.' }] }),
        }),
      )
      s.expect(Locator.attr('data-file-page', 'missing')).toHaveText(/1 picture could not be loaded.*one\.png.*This file is gone/su)
      s.expectMount(SandboxedPage.drawnFile({ label: 'one.html', source }))
    }),
  )

  it.effect('shows a text file as text and a picture as a picture', () =>
    Effect.gen(function* () {
      const text = yield* opened('notes.md', Shown.Text({ text: '<b>plain</b>' }))
      text.expect(Locator.attr('data-file-page', 'text')).toHaveText('<b>plain</b>')
      const picture = yield* opened('a.png', Shown.Picture({ src: 'data:image/png;base64,AA==' }))
      picture.expect(Locator.attr('data-file-page', 'picture')).toExist()
    }),
  )

  it.effect('says in one line why a file is not shown, with a button that helps', () =>
    Effect.gen(function* () {
      const notice = Locator.attr('data-file-page', 'refused')
      const big = yield* opened('runs.bin', Shown.Refused({ reason: 'This file has no preview.', step: 'download', real: '' }))
      big
        .click(HtmlLocator.role('button', { name: 'Download' }))
        .expectExact(SaveFile.make({ path: 'runs.bin', thread: 't1' }))
        .resolve(SaveFile, FilePageMessage.Downloaded({ problem: 'The disk is full.' }))
        .expect(notice)
        .toHaveText(/The disk is full/u)
      const gone = yield* opened('gone.html', Shown.Refused({ reason: 'This file is gone.', step: 'retry', real: '' }))
      gone
        .click(HtmlLocator.role('button', { name: 'Retry' }))
        .expectExact(ReadFile.make({ path: 'gone.html', thread: 't1' }))
        .resolve(ReadFile, FilePageMessage.Read({ shown: Shown.Text({ text: 'back' }) }))
        .expect(Locator.attr('data-file-page', 'text'))
        .toHaveText('back')
    }),
  )

  it.effect('offers no Download for a file outside the folders: its path to copy, and the setting that opens its folder', () =>
    Effect.gen(function* () {
      const path = '/Users/someone/another-project/reports/numbers.html'
      const s = yield* opened(path, Shown.Refused({ reason: 'This file is outside the folders this project shows.', step: 'folder', real: '' }))
      s.expect(HtmlLocator.role('button', { name: 'Download' })).toBeAbsent()
      s.expect(Locator.attr('data-file-page', 'path')).toHaveText(path)
      s.expect(HtmlLocator.role('link', { name: 'Open Read roots' })).toHaveAttribute('href', '/?view=settings&settings=config:tools&configQ=tools.readRoots')
      s.click(HtmlLocator.role('button', { name: 'Copy path' }))
        .expectExact(CopyPath.make({ text: path, part: 'path' }))
        .resolve(CopyPath, FilePageMessage.CopiedPath({ part: 'path', copied: true }))
        .expect(HtmlLocator.role('button', { name: 'Copied' }))
        .toExist()
      s.click(HtmlLocator.role('button', { name: 'Copied' }))
        .resolve(CopyPath, FilePageMessage.CopiedPath({ part: 'path', copied: false }))
        .expect(Locator.attr('data-file-page', 'refused'))
        .toHaveText(/did not allow the copy/u)
    }),
  )

  it.effect('says a refused read by its cause: another folder has a setting, a file that holds a key has none', () =>
    Effect.gen(function* () {
      const outside = new PathOutsideWorkspace({ path: 'x', root: '/w', hint: '' })
      assert.deepStrictEqual(refusal(outside, 'reports/out.html'), {
        ...Shown.Refused({ reason: 'This file is outside the folders this project shows.', step: 'folder', real: '' }),
      })
      assert.strictEqual(refusal(outside, '/w/.env').step, 'none')
      const s = yield* opened('/w/.env', refusal(outside, '/w/.env'))
      s.expect(HtmlLocator.role('link', { name: 'Open Read roots' })).toBeAbsent()
      s.expect(HtmlLocator.role('button', { name: 'Copy path' })).toExist()
    }),
  )

  it.effect('shows where a refused file really is when the server says it, and copies that path and the folder to add', () =>
    Effect.gen(function* () {
      const real = '/Users/someone/another-project/reports/out.html'
      const s = yield* opened(
        'reports/out.html',
        refusal(new PathOutsideWorkspace({ path: 'reports/out.html', root: '/w', hint: '', real }), 'reports/out.html'),
      )
      s.expect(Locator.attr('data-file-page', 'path')).toHaveText(real)
      s.expect(Locator.attr('data-file-page', 'folder')).toHaveText('/Users/someone/another-project/reports')
      s.click(HtmlLocator.role('button', { name: 'Copy path' }))
        .expectExact(CopyPath.make({ text: real, part: 'path' }))
        .resolve(CopyPath, FilePageMessage.CopiedPath({ part: 'path', copied: true }))
      s.click(HtmlLocator.role('button', { name: 'Copy folder' }))
        .expectExact(CopyPath.make({ text: '/Users/someone/another-project/reports', part: 'folder' }))
        .resolve(CopyPath, FilePageMessage.CopiedPath({ part: 'folder', copied: true }))
        .expect(HtmlLocator.role('button', { name: 'Copy path' }))
        .toExist()
    }),
  )

  it.effect('names no folder to add for a link that leads to a file that stays closed', () =>
    Effect.sync(() => {
      const closed = ['/other/.env', '/other/.tmp/qa/home/servers/served.json', '/other/.hidden.html']
      for (const real of closed)
        assert.strictEqual(refusal(new PathOutsideWorkspace({ path: 'a.html', root: '/w', hint: '', real }), 'a.html').step, 'none', real)
    }),
  )
})
