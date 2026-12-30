// @vitest-environment happy-dom
import { UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { css } from '@notrecode/design/css'
import { Effect, Schema } from 'effect'
import { type FileChange, fileChangeCells, fileChangeTotal } from '../src/file-change-row.ts'
import { FileIcons } from '../src/file-icons.ts'

/** A changed file's row: typed icon, name, optional folder, counts, status letter; and the total line over several files. */

const Message = UiSchema.TaggedEnum({})

const rowSample = (change: FileChange, folder: boolean) =>
  Html.component({ name: 'FileChangeRowSample', model: Schema.Null, message: Message }).make({
    init: () => null,
    update: {},
    view: h => h.div.children(h.ul.children(h.li.children(...fileChangeCells(h, { change, folder })))),
  })

const totalSample = (changes: ReadonlyArray<FileChange>) =>
  Html.component({ name: 'FileChangeTotalSample', model: Schema.Null, message: Message }).make({
    init: () => null,
    update: {},
    view: h => h.div.children(fileChangeTotal(h, changes)),
  })

const has = (...classNames: ReadonlyArray<string>) =>
  new RegExp(
    classNames
      .map(className =>
        className
          .split(' ')
          .map(name => `(?=.*\\b${name}\\b)`)
          .join(''),
      )
      .join(''),
    'u',
  )

describe('a changed file row', () => {
  it.effect('draws the name first and its folder dimmed after it, with its counts and status letter', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(rowSample({ path: 'src/queue/retry.ts', status: 'modified', additions: 12, deletions: 3 }, true), {})
      s.expect(Locator.inside(Locator.tag('li'), Locator.attr('data-files-icon', 'typescript'))).toExist()
      s.expect(Locator.text('retry.ts', { exact: true })).toHaveAttribute('class', has(FileIcons.status('modified')))
      s.expect(Locator.text('src/queue', { exact: true })).toExist()
      s.expect(Locator.text('+12', { exact: true })).toExist()
      s.expect(Locator.text('−3', { exact: true })).toExist()
      s.expect(Locator.attr('aria-label', 'modified')).toHaveText('M')
      s.expect(Locator.attr('aria-label', 'modified')).toHaveAttribute('class', has(FileIcons.status('modified')))
    }),
  )

  it.effect('leaves out a count that is undefined, and both counts when neither is given', () =>
    Effect.gen(function* () {
      const partial = yield* HtmlScene.make(rowSample({ path: 'src/a.ts', status: 'added', additions: 5 }, false), {})
      partial.expect(Locator.text('+5', { exact: true })).toExist()
      partial.expect(Locator.text('−', { exact: true })).toBeAbsent()
      partial.expect(Locator.attr('aria-label', 'added')).toHaveText('A')

      const none = yield* HtmlScene.make(rowSample({ path: 'src/b.ts', status: 'renamed' }, false), {})
      none.expect(Locator.text('+', { exact: true })).toBeAbsent()
      none.expect(Locator.text('−', { exact: true })).toBeAbsent()
      none.expect(Locator.attr('aria-label', 'renamed')).toHaveText('R')
    }),
  )

  it.effect('strikes a deleted name in the deleted status colour, and draws no letter or status colour without a status', () =>
    Effect.gen(function* () {
      const struck = css.class({ textDecoration: 'line-through' })
      const deleted = yield* HtmlScene.make(rowSample({ path: 'old.md', status: 'deleted' }, false), {})
      deleted.expect(Locator.text('old.md', { exact: true })).toHaveAttribute('class', has(FileIcons.status('deleted'), struck))
      deleted.expect(Locator.attr('aria-label', 'deleted')).toHaveText('D')

      const plain = yield* HtmlScene.make(rowSample({ path: 'README.md' }, false), {})
      plain.expect(Locator.text('README.md', { exact: true })).toExist()
      plain.expect(Locator.attr('aria-label')).toBeAbsent()
      plain.expect(Locator.text('A', { exact: true })).toBeAbsent()
      plain.expect(Locator.text('M', { exact: true })).toBeAbsent()
      plain.expect(Locator.text('D', { exact: true })).toBeAbsent()
      plain.expect(Locator.text('R', { exact: true })).toBeAbsent()
    }),
  )
})

describe('zero counts', () => {
  it.effect('hides a zero beside a real count, and keeps zero when it stands alone or both are zero', () =>
    Effect.gen(function* () {
      const added = yield* HtmlScene.make(rowSample({ path: 'src/a.ts', additions: 61, deletions: 0 }, false), {})
      added.expect(Locator.text('+61', { exact: true })).toExist()
      added.expect(Locator.text('−0', { exact: true })).toBeAbsent()
      const removed = yield* HtmlScene.make(rowSample({ path: 'src/a.ts', additions: 0, deletions: 48 }, false), {})
      removed.expect(Locator.text('−48', { exact: true })).toExist()
      removed.expect(Locator.text('+0', { exact: true })).toBeAbsent()
      const zeros = yield* HtmlScene.make(rowSample({ path: 'src/a.ts', additions: 0, deletions: 0 }, false), {})
      zeros.expect(Locator.text('+0', { exact: true })).toExist()
      zeros.expect(Locator.text('−0', { exact: true })).toExist()
      const onlyZero = yield* HtmlScene.make(rowSample({ path: 'src/a.ts', additions: 0 }, false), {})
      onlyZero.expect(Locator.text('+0', { exact: true })).toExist()
      onlyZero.expect(Locator.text('−0', { exact: true })).toBeAbsent()
    }),
  )

  it.effect('the total line follows the same zero rule', () =>
    Effect.gen(function* () {
      const added = yield* HtmlScene.make(totalSample([{ path: 'a.ts', additions: 61, deletions: 0 }]), {})
      added.expect(Locator.inside(Locator.attr('data-file-change-total'), Locator.text('+61', { exact: true }))).toExist()
      added.expect(Locator.inside(Locator.attr('data-file-change-total'), Locator.text('−0', { exact: true }))).toBeAbsent()
      const removed = yield* HtmlScene.make(totalSample([{ path: 'a.ts', additions: 0, deletions: 48 }]), {})
      removed.expect(Locator.inside(Locator.attr('data-file-change-total'), Locator.text('−48', { exact: true }))).toExist()
      removed.expect(Locator.inside(Locator.attr('data-file-change-total'), Locator.text('+0', { exact: true }))).toBeAbsent()
      const zeros = yield* HtmlScene.make(totalSample([{ path: 'a.ts', additions: 0, deletions: 0 }]), {})
      zeros.expect(Locator.inside(Locator.attr('data-file-change-total'), Locator.text('+0', { exact: true }))).toExist()
      zeros.expect(Locator.inside(Locator.attr('data-file-change-total'), Locator.text('−0', { exact: true }))).toExist()
      const onlyZero = yield* HtmlScene.make(totalSample([{ path: 'a.ts', deletions: 0 }]), {})
      onlyZero.expect(Locator.inside(Locator.attr('data-file-change-total'), Locator.text('−0', { exact: true }))).toExist()
      onlyZero.expect(Locator.inside(Locator.attr('data-file-change-total'), Locator.text('+0', { exact: true }))).toBeAbsent()
    }),
  )
})

describe('the changed files total line', () => {
  it.effect('reads one file changed, without counts when no change has any', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(totalSample([{ path: 'a.ts' }]), {})
      s.expect(Locator.attr('data-file-change-total')).toHaveText('1 file changed')
      s.expect(Locator.inside(Locator.attr('data-file-change-total'), Locator.text('+', { exact: true }))).toBeAbsent()
      s.expect(Locator.inside(Locator.attr('data-file-change-total'), Locator.text('−', { exact: true }))).toBeAbsent()
    }),
  )

  it.effect('counts several files and sums the known counts', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        totalSample([
          { path: 'a.ts', status: 'modified', additions: 100, deletions: 20 },
          { path: 'b.ts', status: 'added', additions: 20, deletions: 14 },
          { path: 'c.ts', status: 'deleted' },
        ]),
        {},
      )
      const total = Locator.attr('data-file-change-total')
      s.expect(total).toHaveText(/^3 files changed/u)
      s.expect(Locator.inside(total, Locator.text('+120', { exact: true }))).toExist()
      s.expect(Locator.inside(total, Locator.text('−34', { exact: true }))).toExist()
    }),
  )
})
