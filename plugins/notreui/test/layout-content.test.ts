// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { Effect } from 'effect'
import type { ActionValue, BindingValue, ComponentValue, Json, Value } from '../src/lang/types.ts'
import { layoutChildren } from '../src/ui/components/layout.ts'
import { previewOf } from '../src/ui/preview.ts'

/**
 * The layout and content components drawn through the catalog with no host (`previewOf`): their text, structure and
 * roles, the presentation state that keeps working on a locked card (tabs, disclosures), and the presses each logs
 * (copy, reply, binding writes) on `data-notreui-log`.
 */

const c = (name: string, ...args: ReadonlyArray<Value>): ComponentValue => ({ _tag: 'Component', name, args })
const reply = (text: string): ActionValue => ({ _tag: 'Action', ast: { k: 'call', name: 'reply', args: [{ k: 'lit', v: text }] } })
const bound = (name: string, value: Json): BindingValue => ({ _tag: 'Binding', name, scope: 'card', value })
const logged = (...entries: ReadonlyArray<object>) => Locator.attr('data-notreui-log', entries.map(entry => JSON.stringify(entry)).join('\n'))
const button = (name: string) => HtmlLocator.role('button', { name })
const exact = (text: string) => Locator.text(text, { exact: true })

describe('layout', () => {
  it.effect('Card draws its header, body and consumes the trailing options map', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        previewOf(c('Card', 'Deploy', 'Today at noon', 'rocket', 'live', [c('Text', 'Body text')], { id: 'deploy', theme: 'dark', card: true })),
        {},
      )
      s.expect(HtmlLocator.role('region', { name: 'Deploy' }))
        .toExist()
        .expect(HtmlLocator.role('heading', { name: 'Deploy' }))
        .toExist()
        .expect(exact('Today at noon'))
        .toExist()
        .expect(Locator.attr('data-tone', 'success'))
        .toHaveText('live')
        .expect(exact('Body text'))
        .toExist()
        .expect(exact('dark'))
        .toBeAbsent()
        .expect(exact('deploy'))
        .toBeAbsent()
    }),
  )

  it.effect('Section, Row, Columns, Grid, Divider and Spacer lay out their children', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        previewOf(
          c(
            'Group',
            c('Section', 'Plan', 'Next week', [c('Text', 'In section')]),
            c('Row', ['a', 'b']),
            c('Columns', c('Text', 'left'), c('Text', 'right')),
            c('Grid', ['one', 'two', 'three'], 9),
            c('Divider'),
            c('Spacer', 500),
            c('Header', 'Head', 'Sub', 'search', 'blocked'),
          ),
        ),
        {},
      )
      s.expect(HtmlLocator.role('region', { name: 'Plan' }))
        .toExist()
        .expect(exact('In section'))
        .toExist()
        .expect(exact('right'))
        .toExist()
        .expect(Locator.tag('hr'))
        .toHaveCount(1)
        .expect(Locator.attr('data-notreui-spacer'))
        .toHaveAttribute('style', 'height:48px;flex:none')
        .expect(Locator.attr('data-tone', 'danger'))
        .toHaveText('blocked')
    }),
  )

  it.effect('Tabs show one content and switch through presentation state', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(previewOf(c('Tabs', ['One', 'Two'], [c('Text', 'first'), c('Text', 'second')])), {})
      s.expect(HtmlLocator.role('tab', { name: 'One' }))
        .toHaveAttribute('aria-selected', 'true')
        .expect(exact('first'))
        .toExist()
        .expect(exact('second'))
        .toBeAbsent()
        .childEmit(layoutChildren.tabs, 'root:tabs', layoutChildren.selected(1))
        .expect(HtmlLocator.role('tab', { name: 'Two' }))
        .toHaveAttribute('aria-selected', 'true')
        .expect(exact('second'))
        .toExist()
        .expect(exact('first'))
        .toBeAbsent()
    }),
  )

  it.effect('a locked card still switches tabs', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        previewOf(c('Card', 'Answered', [c('Tabs', ['One', 'Two'], ['first', 'second'], bound('tab', 'One'))]), { locked: true }),
        {},
      )
      s.expect(exact('first'))
        .toExist()
        .childEmit(layoutChildren.tabs, 'root/1/0:tabs', layoutChildren.selected(1))
        .expect(exact('second'))
        .toExist()
        .expect(logged())
        .toExist()
    }),
  )

  it.effect('Tabs with a binding write the pick through it', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(previewOf(c('Tabs', ['One', 'Two'], ['first', 'second'], bound('tab', 'Two'))), {})
      s.expect(exact('second'))
        .toExist()
        .childEmit(layoutChildren.tabs, 'root:tabs', layoutChildren.selected(0))
        .expect(logged({ bind: 'tab', scope: 'card', value: 'One' }))
        .toExist()
    }),
  )

  it.effect('Accordion opens one panel at a time from its own state, also when locked', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        previewOf(c('Accordion', [c('Panel', 'Question one', 'Answer one', 'short'), ['Question two', 'Answer two']]), { locked: true }),
        {},
      )
      s.expect(button('Question one, short'))
        .toHaveAttribute('aria-expanded', 'false')
        .expect(exact('Answer one'))
        .toBeAbsent()
        .childEmit(layoutChildren.disclosure, 'root/0:open', layoutChildren.toggled(true))
        .expect(button('Question one, short'))
        .toHaveAttribute('aria-expanded', 'true')
        .expect(exact('Answer one'))
        .toExist()
        .expect(exact('Answer two'))
        .toBeAbsent()
    }),
  )

  it.effect('Disclosure opens its content', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(previewOf(c('Disclosure', 'Details', [c('Text', 'Hidden text')])), {})
      s.expect(exact('Hidden text'))
        .toBeAbsent()
        .childEmit(layoutChildren.disclosure, 'root:open', layoutChildren.toggled(true))
        .expect(exact('Hidden text'))
        .toExist()
    }),
  )

  it.effect('Kanban moves a card through its binding, and locks its buttons on an answered card', () =>
    Effect.gen(function* () {
      const board = [
        ['Todo', ['Write', 'Test']],
        ['Done', []],
      ]
      const s = yield* HtmlScene.make(previewOf(c('Kanban', 'Work', board, bound('board', null))), {})
      s.expect(HtmlLocator.role('region', { name: 'Done' }))
        .toExist()
        .expect(exact('No cards'))
        .toExist()
        .expect(button('Move Write'))
        .toBeDisabled()
        .click(button('Move Write to Done'))
        .expect(
          logged({
            bind: 'board',
            scope: 'card',
            value: [
              ['Todo', ['Test']],
              ['Done', ['Write']],
            ],
          }),
        )
        .toExist()
      const locked = yield* HtmlScene.make(previewOf(c('Kanban', board), { locked: true }), {})
      locked.expect(button('Move Write to Done')).toBeDisabled()
    }),
  )

  it.effect('Kanban without a binding keeps the board in presentation state', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        previewOf(
          c('Board', [
            { title: 'Todo', cards: ['Write'] },
            { title: 'Done', cards: [] },
          ]),
        ),
        {},
      )
      s.click(button('Move Write to Done'))
        .expect(Locator.inside(HtmlLocator.role('region', { name: 'Done' }), exact('Write')))
        .toExist()
        .expect(button('Move Write to Todo'))
        .toExist()
    }),
  )
})

describe('content', () => {
  it.effect('Text variants, Markdown and Rich draw program text as nodes', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        previewOf([
          c('Text', 'Big', 'title'),
          c('Text', 'Quiet', 'muted'),
          c('Markdown', 'Some **bold** words <script>x</script>'),
          c('Rich', [['Loud', 'bold', 'danger'], ' and ', ['site', 'https://example.com']]),
        ]),
        {},
      )
      s.expect(HtmlLocator.role('heading', { name: 'Big' }))
        .toExist()
        .expect(Locator.attr('data-notreui-text', 'muted'))
        .toHaveText('Quiet')
        .expect(Locator.tag('strong'))
        .toHaveCount(2)
        .expect(Locator.tag('script'))
        .toBeAbsent()
        .click(button('site'))
        .expect(logged({ copy: 'https://example.com' }))
        .toExist()
    }),
  )

  it.effect('Code copies its text', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(previewOf(c('Code', 'const x = 1\n', 'ts')), {})
      s.expect(Locator.tag('pre'))
        .toHaveText('const x = 1')
        .expect(exact('ts'))
        .toExist()
        .expect(button('Copy code'))
        .toHaveAttribute('class', buttonClasses.ghostSm)
        .click(button('Copy code'))
        .expect(logged({ copy: 'const x = 1' }))
        .toExist()
    }),
  )

  it.effect('DiffCard draws removed and added rows and copies the unified diff', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(previewOf(c('DiffCard', 'src/a.ts', 'one\ntwo\nthree', 'one\n2\nthree')), {})
      s.expect(Locator.attr('data-diff', 'removed'))
        .toHaveText('-two')
        .expect(Locator.attr('data-diff', 'added'))
        .toHaveText('+2')
        .expect(exact('+1'))
        .toExist()
        .expect(button('Copy diff'))
        .toHaveAttribute('class', buttonClasses.ghostSm)
        .click(button('Copy diff'))
        .expect(logged({ copy: '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,3 +1,3 @@\n one\n-two\n+2\n three' }))
        .toExist()
    }),
  )

  it.effect('Quote, Notice, Badge, Status and Tags carry their tone', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        previewOf([
          c('Quote', 'Ship it', 'Ada'),
          c('Callout', 'Careful', 'warning'),
          c('Notice', 'Broken', 'The build failed', 'error'),
          c('Badge', 'done'),
          c('Status', 'Deploying'),
          c('Chips', ['alpha', 'failed']),
        ]),
        {},
      )
      s.expect(exact('— Ada'))
        .toExist()
        .expect(HtmlLocator.role('note'))
        .toHaveAttribute('data-tone', 'warning')
        .expect(HtmlLocator.role('alert'))
        .toHaveText(/BrokenThe build failed/u)
        .expect(Locator.attr('data-state', 'working'))
        .toHaveText('Deploying')
        .expect(HtmlLocator.role('listitem'))
        .toHaveCount(2)
        .expect(Locator.inside(HtmlLocator.role('listitem'), Locator.attr('data-tone', 'danger')))
        .toHaveText('failed')
    }),
  )

  it.effect('KeyValue and Comparison draw label and value rows', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        previewOf([
          c('KeyValue', [['Region', 'eu-west'], { label: 'Health', value: 'ok', tone: 'ok' }]),
          c('Facts', { Owner: 'Ada' }),
          c('Comparison', [{ label: 'Before', value: 3 }]),
        ]),
        {},
      )
      s.expect(Locator.tag('dt'))
        .toHaveCount(4)
        .expect(exact('eu-west'))
        .toExist()
        .expect(Locator.attr('data-tone', 'success'))
        .toHaveText('ok')
        .expect(exact('Ada'))
        .toExist()
        .expect(exact('3'))
        .toExist()
    }),
  )

  it.effect('List rows press their action with the row title; Item stands alone', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        previewOf([
          c('List', 'People', [c('Item', 'Ada Lovelace', 'Math', 'done', 'Ada Lovelace', reply('ada')), 'Plain row']),
          c('Item', 'Solo', 'alone', null, 'search'),
        ]),
        {},
      )
      s.expect(exact('People'))
        .toExist()
        .expect(exact('AL'))
        .toExist()
        .expect(exact('Plain row'))
        .toExist()
        .expect(exact('Solo'))
        .toExist()
        .click(button('Ada Lovelace, Math'))
        .expect(logged({ act: 'reply', fallback: null, label: 'Ada Lovelace' }))
        .toExist()
      const locked = yield* HtmlScene.make(previewOf(c('List', [c('Item', 'Row', null, null, null, reply('x'))]), { locked: true }), {})
      locked.expect(button('Row')).toBeDisabled()
    }),
  )

  it.effect('Timeline and Steps draw events and progress', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        previewOf([
          c('Timeline', [c('Event', 'Opened', '09:00', 'by Ada', 'done'), ['Merged', '10:00']]),
          c('Event', 'Alone'),
          c('Steps', ['Plan', ['Build', 'compile it'], 'Ship'], 1),
          c('Step', 'Only step', 'detail'),
        ]),
        {},
      )
      s.expect(Locator.tag('li'))
        .toHaveCount(7)
        .expect(exact('09:00'))
        .toExist()
        .expect(Locator.attr('data-state', 'done'))
        .toHaveText('Plan')
        .expect(Locator.attr('aria-current', 'step'))
        .toHaveCount(2)
        .expect(exact('compile it'))
        .toExist()
    }),
  )

  it.effect('Avatar, Image, Gallery, Carousel and Video load only http(s) and data:image sources', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        previewOf([
          c('Avatar', 'Grace Hopper', 'Admiral', 'javascript:alert(1)'),
          c('Image', 'javascript:alert(1)', 'bad'),
          c('Image', 'file:///etc/passwd'),
          c('Image', 'data:image/png;base64,AAAA', 'Dot'),
          c('Video', 'data:video/mp4;base64,AAAA'),
          c('Video', 'https://example.com/v.mp4', 'Clip'),
          c('Gallery', ['javascript:x', 'https://example.com/a.png']),
          c('Text', 'still here'),
        ]),
        {},
      )
      s.expect(exact('GH'))
        .toExist()
        .expect(Locator.tag('img'))
        .toHaveCount(2)
        .expect(Locator.attr('src', 'data:image/png;base64,AAAA'))
        .toExist()
        .expect(Locator.tag('video'))
        .toHaveCount(1)
        .expect(exact('bad'))
        .toBeAbsent()
        .expect(exact('still here'))
        .toExist()
        .click(button('Enlarge Dot'))
        .expect(button('Shrink Dot'))
        .toHaveAttribute('aria-pressed', 'true')
    }),
  )

  it.effect('Gallery opens a tile and Carousel steps through its pictures', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        previewOf([
          c('Gallery', [['https://example.com/a.png', 'Alpha'], { src: 'https://example.com/b.png', caption: 'Beta' }]),
          c('Carousel', 'Trip', ['https://example.com/1.png', 'https://example.com/2.png']),
        ]),
        {},
      )
      s.click(button('Beta'))
        .expect(Locator.attr('data-notreui-gallery-open', '1'))
        .toExist()
        .expect(button('Previous'))
        .toBeDisabled()
        .expect(exact('1 / 2'))
        .toExist()
        .click(button('Next'))
        .expect(exact('2 / 2'))
        .toExist()
        .expect(button('Next'))
        .toBeDisabled()
        .expect(button('Show 2 of 2'))
        .toHaveAttribute('aria-current', 'true')
    }),
  )

  it.effect('Link copies an http(s) URL and otherwise replies its label; Sources copy their URL', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        previewOf([
          c('Link', 'Docs', 'https://www.example.com/docs'),
          c('Link', 'Tell me more'),
          c('Sources', 'Read', [['Paper', 'https://arxiv.org/abs/1', 'An extract'], 'Hearsay']),
        ]),
        {},
      )
      s.expect(exact('example.com'))
        .toExist()
        .click(button('Docs, copy example.com link'))
        .click(button('Tell me more'))
        .click(button('1. Paper, copy arxiv.org link'))
        .click(button('2. Hearsay'))
        .expect(
          logged(
            { copy: 'https://www.example.com/docs' },
            { act: null, fallback: 'Tell me more', label: 'Tell me more' },
            { copy: 'https://arxiv.org/abs/1' },
            { act: null, fallback: 'Hearsay', label: 'Hearsay' },
          ),
        )
        .toExist()
      const locked = yield* HtmlScene.make(previewOf(c('Link', 'Tell me more'), { locked: true }), {})
      locked.expect(button('Tell me more')).toBeDisabled()
    }),
  )

  it.effect('an odd argument leaves out only that component', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        previewOf(
          c('Card', 'Mixed', [
            c('Tabs', 5),
            c('Image', null),
            c('KeyValue', 42),
            c('Steps', { weird: true }),
            c('DiffCard', 'f', '', ''),
            c('Kanban', 'x'),
            c('Accordion', [null, 3]),
            c('Text', 'still here'),
          ]),
        ),
        {},
      )
      s.expect(exact('still here')).toExist().expect(HtmlLocator.role('tab')).toHaveCount(0).expect(Locator.tag('img')).toHaveCount(0)
    }),
  )
})

it.effect('Runs keeps the result visible and copies the full reference alone; Changes lists the changed files', () =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(
      previewOf(
        c('Card', 'Report', [
          c('Runs', [
            ['Unit', '1234567890abcdef', 'Failed'],
            ['Build', '000123', 'Passed'],
          ]),
          c('Changes', [['src/a.ts', 12, 3, 'modified'], ['src/b.ts']]),
        ]),
      ),
      {},
    )
    s.expect(exact('Runs')).toExist()
    s.expect(exact('Copy')).toBeAbsent()
    s.expect(Locator.attr('data-tone', 'success')).toExist()
    s.expect(Locator.attr('data-tone', 'danger')).toExist()
    s.expect(exact('Failed')).toExist()
    s.expect(button('Copy Unit reference')).toHaveAttribute('class', buttonClasses.iconSm)
    s.click(button('Copy Unit reference'))
      .expect(logged({ copy: '1234567890abcdef' }))
      .toExist()
    s.expect(Locator.attr('data-file-change-total')).toHaveText(/^2 files changed/u)
    s.expect(Locator.inside(Locator.attr('data-file-change-total'), Locator.text('+12', { exact: true }))).toExist()
    s.expect(Locator.inside(Locator.attr('data-file-change-total'), Locator.text('−3', { exact: true }))).toExist()
    s.expect(Locator.attr('data-file-change', 'src/a.ts')).toExist()
    s.expect(Locator.attr('data-file-change', 'src/b.ts')).toExist()
  }),
)

it.effect('empty reports say what is empty and long reports disclose every remaining reference', () =>
  Effect.gen(function* () {
    const rows = Array.from({ length: 7 }, (_, index) => ['Unit', String(index)])
    const s = yield* HtmlScene.make(previewOf(c('Card', 'Report', [c('Runs', []), c('Changes', []), c('Runs', rows)])), {})
    s.expect(exact('No runs')).toExist().expect(exact('No changes')).toExist().expect(exact('3 more runs')).toExist().expect(Locator.tag('li')).toHaveCount(7)
  }),
)

it.effect('a single report uses the card title and keeps even the fifth failure ahead of folded rows', () =>
  Effect.gen(function* () {
    const failures = Array.from({ length: 5 }, (_, i) => ['Check', String(i), 'Failed'])
    const rows = [['Build', 'abc', 'Passed'], ...failures, ['Test', 'def', 'Passed']]
    const s = yield* HtmlScene.make(previewOf(c('Card', 'Report', [c('Runs', rows)])), {})
    s.expect(exact('Runs'))
      .toBeAbsent()
      .expect(Locator.tag('details'))
      .toHaveText(/2 more runsBuildPassedabcTestPasseddef/u)
  }),
)

describe('TestRun and Changes', () => {
  it.effect('a failing TestRun draws its failure open with location, message and diff; a green one starts closed and opens', () =>
    Effect.gen(function* () {
      const failing = yield* HtmlScene.make(
        previewOf(c('TestRun', [14, 1, 2], '6.3s', [['src/a.test.ts:18', 'suite > test name', 'AssertionError: expected 3 to be 4', '3', '4']])),
        {},
      )
      failing.expect(Locator.attr('data-test-run-toggle')).toHaveAttribute('aria-expanded', 'true')
      failing.expect(Locator.attr('data-failure-open', 'src/a.test.ts:18')).toHaveText('src/a.test.ts:18')
      failing.expect(exact('AssertionError')).toExist()
      failing.expect(exact('expected 3 to be 4')).toExist()
      failing.expect(Locator.attr('data-diff', 'expected')).toHaveText('- 3')
      failing.expect(Locator.attr('data-diff', 'actual')).toHaveText('+ 4')
      failing
        .click(Locator.attr('data-failure-open', 'src/a.test.ts:18'))
        .expect(logged({ open: { path: 'src/a.test.ts', line: 18 } }))
        .toExist()

      const green = yield* HtmlScene.make(previewOf(c('TestRun', [14, 0], '6.3s', [], [['src/a.test.ts', 14, 120]])), {})
      green.expect(Locator.attr('data-test-run-toggle')).toHaveAttribute('aria-expanded', 'false')
      green.expect(Locator.attr('data-test-file')).toBeAbsent()
      green.click(Locator.attr('data-test-run-toggle'))
      green.expect(Locator.attr('data-test-run-toggle')).toHaveAttribute('aria-expanded', 'true')
      green.expect(Locator.attr('data-test-file', 'src/a.test.ts')).toExist()
    }),
  )

  it.effect('two TestRun in one card keep their open state apart', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        previewOf(
          c('Card', 'Runs', [c('TestRun', [0, 1], '1s', [['src/a.test.ts:18', 'a', 'boom']]), c('TestRun', [0, 1], '1s', [['src/b.test.ts:20', 'b', 'bang']])]),
        ),
        {},
      )
      s.expect(Locator.attr('data-test-file')).toHaveCount(2)
      const first = Locator.inside(Locator.attr('data-test-file', 'src/a.test.ts'), Locator.attr('data-test-file-toggle'))
      const second = Locator.inside(Locator.attr('data-test-file', 'src/b.test.ts'), Locator.attr('data-test-file-toggle'))
      s.expect(first).toHaveAttribute('aria-expanded', 'true')
      s.expect(second).toHaveAttribute('aria-expanded', 'true')
      s.click(first)
      s.expect(first).toHaveAttribute('aria-expanded', 'false')
      s.expect(second).toHaveAttribute('aria-expanded', 'true')
      s.expect(Locator.inside(Locator.attr('data-test-file', 'src/a.test.ts'), Locator.attr('data-failure'))).toBeAbsent()
      s.expect(Locator.inside(Locator.attr('data-test-file', 'src/b.test.ts'), Locator.attr('data-failure'))).toExist()
      s.click(Locator.attr('id', 'root-1-0-headline'))
      s.expect(Locator.attr('id', 'root-1-0-headline')).toHaveAttribute('aria-expanded', 'false')
      s.expect(Locator.attr('data-test-file', 'src/a.test.ts')).toBeAbsent()
      s.expect(Locator.attr('data-test-file', 'src/b.test.ts')).toExist()
      s.click(Locator.attr('id', 'root-1-0-headline'))
      s.expect(Locator.attr('data-test-file', 'src/a.test.ts')).toExist()
    }),
  )

  it.effect('Changes shows the total line, four rows and folds the rest; pressing a row opens it as a change; a row without counts shows none', () =>
    Effect.gen(function* () {
      const changes: ReadonlyArray<Value> = [['src/f1.ts', 12, 3, 'added'], ...Array.from({ length: 6 }, (_, index): Value => [`src/f${String(index + 2)}.ts`])]
      const s = yield* HtmlScene.make(previewOf(c('Changes', changes)), {})
      s.expect(Locator.attr('data-file-change-total')).toHaveText(/^7 files changed/u)
      s.expect(Locator.inside(Locator.attr('data-file-change-total'), Locator.text('+12', { exact: true }))).toExist()
      s.expect(Locator.inside(Locator.attr('data-file-change-total'), Locator.text('−3', { exact: true }))).toExist()
      s.expect(Locator.attr('data-file-change')).toHaveCount(7)
      s.expect(exact('3 more files')).toExist()
      const fold = Locator.inside(Locator.tag('details'), Locator.tag('summary'))
      s.expect(fold).toHaveText('3 more files')
      s.expect(Locator.inside(fold, Locator.attr('aria-hidden', 'true'))).toExist()
      s.expect(Locator.inside(Locator.tag('details'), Locator.attr('data-file-change'))).toHaveCount(3)
      const first = Locator.attr('data-file-change', 'src/f1.ts')
      s.expect(first).toHaveAttribute('data-tip', 'Open src/f1.ts')
      s.click(first)
        .expect(logged({ open: { path: 'src/f1.ts', change: true } }))
        .toExist()
      const plain = Locator.attr('data-file-change', 'src/f2.ts')
      s.expect(Locator.inside(plain, Locator.text('+', { exact: true }))).toBeAbsent()
      s.expect(Locator.inside(plain, Locator.text('−', { exact: true }))).toBeAbsent()
    }),
  )

  it.effect('TestRun draws shared lines as context, removed as expected and added as actual', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        previewOf(c('TestRun', [1, 1], '1s', [['src/a.test.ts:5', 'suite > diff', 'boom', '{\n  "a": 1\n}', '{\n  "a": 2\n}']])),
        {},
      )
      assert.deepStrictEqual(
        s.all(Locator.attr('data-diff')).map(node => `${node.attrs?.['data-diff'] ?? ''}:${Locator.textOf(node)}`),
        ['context:  {', 'expected:-   "a": 1', 'actual:+   "a": 2', 'context:  }'],
      )
    }),
  )

  it.effect('TestRun marks a listed file with failures as failed and counts its failures without exceeding its tests', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(previewOf(c('TestRun', [3, 1], '1s', [['src/a.test.ts:4', 'suite > fails', 'boom']], [['src/a.test.ts', 4]])), {})
      const row = Locator.attr('data-test-file', 'src/a.test.ts')
      s.expect(row).toExist()
      s.expect(Locator.inside(row, Locator.text('1/4 failed', { exact: true }))).toExist()
      s.expect(Locator.inside(row, Locator.text('passed', { exact: true }))).toBeAbsent()
    }),
  )

  it.effect('a locked card still opens changed files and folds a TestRun', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(previewOf(c('Changes', [['src/a.ts', 1, 2]]), { locked: true }), {})
      s.click(Locator.attr('data-file-change', 'src/a.ts'))
        .expect(logged({ open: { path: 'src/a.ts', change: true } }))
        .toExist()
      const run = yield* HtmlScene.make(previewOf(c('TestRun', [0, 1], '1s', [['src/a.test.ts:18', 'a', 'boom']]), { locked: true }), {})
      run.click(Locator.attr('id', 'root-headline'))
      run.expect(Locator.attr('id', 'root-headline')).toHaveAttribute('aria-expanded', 'false')
      run.expect(Locator.attr('data-test-file')).toBeAbsent()
    }),
  )
})
