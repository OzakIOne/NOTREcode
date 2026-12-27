import { assert, describe, it } from '@effect/vitest'
import { joinHardWrapped, parseBlocks } from '../src/markdown.ts'

/** The one block parser both surfaces draw from: the web's tables and list-item blocks, the TUI's rows (plans/17 MD1). */
describe('markdown blocks', () => {
  it('parses a GFM table into its header, alignment and rows', () => {
    assert.deepStrictEqual(parseBlocks('| Name | Count |\n| :--- | ---: |\n| `a` | 1 |\n| b | 2 |'), [
      {
        _tag: 'Table',
        header: ['Name', 'Count'],
        align: ['left', 'right'],
        rows: [
          ['`a`', '1'],
          ['b', '2'],
        ],
      },
    ])
  })

  it('keeps a table a list item indented under it as that item’s blocks', () => {
    const blocks = parseBlocks('- summary\n  | Name | Count |\n  | --- | --- |\n  | a | 1 |\n- next')
    const list = blocks[0]
    assert.strictEqual(list?._tag, 'List')
    if (list?._tag !== 'List') throw new Error('expected a list')
    const first = list.items[0]
    assert.deepStrictEqual(first?.blocks, [
      { _tag: 'Paragraph', text: 'summary' },
      { _tag: 'Table', header: ['Name', 'Count'], align: ['left', 'left'], rows: [['a', '1']] },
    ])
    assert.deepStrictEqual(first?.nested, [])
  })

  it('keeps nested lists as their own lists under their item, each level counting from its own first number', () => {
    assert.deepStrictEqual(parseBlocks('- a\n  1. one\n  2. two\n- b'), [
      {
        _tag: 'List',
        ordered: false,
        items: [
          {
            text: 'a',
            nested: [
              {
                _tag: 'List',
                ordered: true,
                items: [
                  { text: 'one', nested: [] },
                  { text: 'two', nested: [] },
                ],
              },
            ],
          },
          { text: 'b', nested: [] },
        ],
      },
    ])
  })

  it('marks an unclosed fence open, so a diagram waits for its closing fence', () => {
    assert.deepStrictEqual(parseBlocks('```sh\necho hi'), [{ _tag: 'Code', language: 'sh', text: 'echo hi', open: true }])
  })

  it('parses a named HTML comment into its name and body, apart from the prose around it', () => {
    assert.deepStrictEqual(parseBlocks('Here is the view.\n<!--NOTREui\ncard "Hi"\n  text "x"\n-->\nAfter.'), [
      { _tag: 'Paragraph', text: 'Here is the view.' },
      { _tag: 'Comment', name: 'notreui', text: 'card "Hi"\n  text "x"' },
      { _tag: 'Paragraph', text: 'After.' },
    ])
    assert.deepStrictEqual(parseBlocks('<!--note keep this --> then text'), [
      { _tag: 'Comment', name: 'note', text: 'keep this' },
      { _tag: 'Paragraph', text: ' then text' },
    ])
  })

  it('ends a named comment at its first -->, as HTML does', () => {
    assert.deepStrictEqual(parseBlocks('<!--notreui\ntext "x --> y"\n-->'), [
      { _tag: 'Comment', name: 'notreui', text: 'text "x' },
      { _tag: 'Paragraph', text: ' y"\n-->' },
    ])
  })

  it('marks a named comment still streaming open, its body so far as its text', () => {
    assert.deepStrictEqual(parseBlocks('Intro\n\n<!--notreui\ncard "Hi"\n'), [
      { _tag: 'Paragraph', text: 'Intro' },
      { _tag: 'Comment', name: 'notreui', text: 'card "Hi"', open: true },
    ])
    assert.deepStrictEqual(parseBlocks('<!--notreui'), [{ _tag: 'Comment', name: 'notreui', text: '', open: true }])
  })

  it('keeps an unnamed or inline comment the text it was', () => {
    assert.deepStrictEqual(parseBlocks('<!-- note -->'), [{ _tag: 'Paragraph', text: '<!-- note -->' }])
    assert.deepStrictEqual(parseBlocks('<!---->'), [{ _tag: 'Paragraph', text: '<!---->' }])
    assert.deepStrictEqual(parseBlocks('See <!--notreui x --> here'), [{ _tag: 'Paragraph', text: 'See <!--notreui x --> here' }])
    assert.deepStrictEqual(parseBlocks('```html\n<!--notreui x -->\n```'), [{ _tag: 'Code', language: 'html', text: '<!--notreui x -->' }])
  })
})

/**
 * A text somebody wrapped at a fixed width reads back as the paragraphs they wrote, and every break they chose stays
 * (`joinHardWrapped`). The examples are real: the report is the one a Vibe agent sent on 2026-12-26 (`ae2be877:98290`,
 * wrapped at 118 columns, its headings in capitals), and the shapes it must leave alone are the ones a person, an agent
 * and a tool write every day — including a NOTREui card, a JSON body, a log and a CSV, which agree on a width without one
 * of their breaks having come from a margin.
 */
describe('a text wrapped at a fixed width', () => {
  /** The report's root-cause paragraph: wrapped prose, a `key: value` block indented under it, then wrapped prose. */
  const report = [
    'The failing run is `agent.external.codex`, and it failed before the turn started. `runs.get` on the attempt:',
    '  state: failed',
    '  reason: "ExternalAgentFailure: notrecode could not read or record Codex\'s trust in its shell hook:',
    '           Codex refused hooks/list: fake codex app-server: unknown method hooks/list"',
    "The file's stand-in Codex (`plugins/agent-runtimes/test/fixtures/codex-app-server/fake-app-server.mjs`, reached through",
    'fake-cli.mjs --fake-codex) answers no `hooks/list`. A Codex launch whose guard hook is on (`agent-runtimes.shellHook`,',
    "default true) reads that hook's trust first (`plugins/agent-runtimes/src/codex-hook-trust.ts`), gets -32601, and the turn",
    "fails. So `run.state` was 'failed' instead of 'completed' at line 775, and the hand-back, enqueue and landing the case",
    'checks never ran. Nothing to do with the packet encoder, digest, plans.previewOrders or the handoff tool.',
  ].join('\n')
  /** The paragraph reads on across every margin, and the indented block keeps its lines as a block of its own. */
  const reportDrawn = [
    'The failing run is `agent.external.codex`, and it failed before the turn started. `runs.get` on the attempt:',
    '```',
    '  state: failed',
    '  reason: "ExternalAgentFailure: notrecode could not read or record Codex\'s trust in its shell hook:',
    '           Codex refused hooks/list: fake codex app-server: unknown method hooks/list"',
    '```',
    "The file's stand-in Codex (`plugins/agent-runtimes/test/fixtures/codex-app-server/fake-app-server.mjs`, reached through fake-cli.mjs --fake-codex) answers no `hooks/list`. A Codex launch whose guard hook is on (`agent-runtimes.shellHook`, default true) reads that hook's trust first (`plugins/agent-runtimes/src/codex-hook-trust.ts`), gets -32601, and the turn fails. So `run.state` was 'failed' instead of 'completed' at line 775, and the hand-back, enqueue and landing the case checks never ran. Nothing to do with the packet encoder, digest, plans.previewOrders or the handoff tool.",
  ].join('\n')

  /** A NOTREui program one component per line, with a paragraph above it and one below. */
  const card = [
    'Here is the result.',
    '',
    '<!--notreui',
    'root = Card("Build speed", [stats, table, lint, types, checks, notes])',
    'stats = Metrics([Metric("Tests passed", 412, "+8"), Metric("Failed", 2)])',
    'lint = Progress("Lint agent on cachyos, second pass", 100, "done", "success")',
    'types = Progress("Types agent on m1, first pass now", 60, "6 of 10 files")',
    'table = Table(["Step", "Before", "After"], [["Lint", "41 s", "9 s"], ["Go", 1]])',
    '-->',
  ].join('\n')

  const examples: ReadonlyArray<{ readonly what: string; readonly text: string; readonly drawn: string }> = [
    { what: 'a NOTREui card, one component per line', text: card, drawn: card },
    {
      what: 'a card under a paragraph that was wrapped by hand, untouched to its last line',
      text: `${report}\n\n${card}`,
      drawn: `${reportDrawn}\n\n${card}`,
    },
    {
      what: 'four JSON lines',
      text: [
        '{"id":1,"state":"running","thread":"ae2be877","title":"Landing lead","n":4}',
        '{"id":2,"state":"stopped","thread":"1278fa2e","title":"Side chat one","n":7}',
        '{"id":3,"state":"running","thread":"423cb126","title":"Fast mode off","n":9}',
        '{"id":4,"state":"waiting","thread":"0629cd88","title":"Allowed models","n":2}',
      ].join('\n'),
      drawn: [
        '{"id":1,"state":"running","thread":"ae2be877","title":"Landing lead","n":4}',
        '{"id":2,"state":"stopped","thread":"1278fa2e","title":"Side chat one","n":7}',
        '{"id":3,"state":"running","thread":"423cb126","title":"Fast mode off","n":9}',
        '{"id":4,"state":"waiting","thread":"0629cd88","title":"Allowed models","n":2}',
      ].join('\n'),
    },
    {
      what: 'four log lines',
      text: [
        '22:14:01 gate started on m1-perso, line l-1278-side-chat-3, 41 files picked',
        '22:14:09 gate waiting on m1-perso, line l-1278-rights-card, 38 files picked',
        '22:15:12 gate refused on cachyos, line l-1278-rights-card, 3 new reds seen',
        '22:16:40 gate started on m1-perso, line l-1278-drafts-page, 29 files picked',
      ].join('\n'),
      drawn: [
        '22:14:01 gate started on m1-perso, line l-1278-side-chat-3, 41 files picked',
        '22:14:09 gate waiting on m1-perso, line l-1278-rights-card, 38 files picked',
        '22:15:12 gate refused on cachyos, line l-1278-rights-card, 3 new reds seen',
        '22:16:40 gate started on m1-perso, line l-1278-drafts-page, 29 files picked',
      ].join('\n'),
    },
    {
      what: 'four CSV rows',
      text: [
        'alpha,running,cachyos-x8664,2026-12-26T22:14:01Z,412 passed,0 failed,ok',
        'beta,stopped,m1-perso-host,2026-12-26T22:15:01Z,398 passed,2 failed,red',
        'gamma,running,cachyos-x8664,2026-12-26T22:16:01Z,77 passed,0 failed,ok',
        'delta,running,m1-perso-host,2026-12-26T22:17:01Z,120 passed,0 failed,ok',
      ].join('\n'),
      drawn: [
        'alpha,running,cachyos-x8664,2026-12-26T22:14:01Z,412 passed,0 failed,ok',
        'beta,stopped,m1-perso-host,2026-12-26T22:15:01Z,398 passed,2 failed,red',
        'gamma,running,cachyos-x8664,2026-12-26T22:16:01Z,77 passed,0 failed,ok',
        'delta,running,m1-perso-host,2026-12-26T22:17:01Z,120 passed,0 failed,ok',
      ].join('\n'),
    },
    {
      what: 'a Markdown line break the writer set with two trailing spaces',
      text: [
        'The gate refused the map, and the row it named is hand-maintained: the `agent` row has  ',
        'no Operations cell written by `map --fix`, because the `account guard` row also claims',
        'the `agent` namespace and `fix()` leaves a cell alone when two rows claim it. So the',
        'row is edited by hand, as the finding said, and the next run must pass without it.',
      ].join('\n'),
      drawn: [
        'The gate refused the map, and the row it named is hand-maintained: the `agent` row has  ',
        'no Operations cell written by `map --fix`, because the `account guard` row also claims',
        'the `agent` namespace and `fix()` leaves a cell alone when two rows claim it. So the',
        'row is edited by hand, as the finding said, and the next run must pass without it.',
      ].join('\n'),
    },
    {
      what: 'a list item the writer wrapped over four lines, its own lines kept and never fenced',
      text: `${report}\n\n${[
        '- the first item is long enough that its writer wrapped it at the margin, and it',
        '  carries on here with a second line of words that belongs to the very same item, and',
        '  here with a third line of words that belongs to it as well, before it ends on',
        '  this fourth line.',
        '- a second item',
      ].join('\n')}`,
      drawn: `${reportDrawn}\n\n${[
        '- the first item is long enough that its writer wrapped it at the margin, and it',
        '  carries on here with a second line of words that belongs to the very same item, and',
        '  here with a third line of words that belongs to it as well, before it ends on',
        '  this fourth line.',
        '- a second item',
      ].join('\n')}`,
    },
    {
      what: 'a nested list under an item that carries on, the nested items left where they stand',
      text: `${report}\n\n${['1. The first step', '   carries on here.', '   - nested one', '   - nested two'].join('\n')}`,
      drawn: `${reportDrawn}\n\n${['1. The first step', '   carries on here.', '   - nested one', '   - nested two'].join('\n')}`,
    },
    {
      what: 'a second paragraph of a list item, over three indented lines, its lines kept',
      text: `${report}\n\n${[
        '- an item',
        '',
        '  a second paragraph of the item, written over three',
        '  indented lines in a row, all of them part of that paragraph',
        '  and none of them code at all',
      ].join('\n')}`,
      drawn: `${reportDrawn}\n\n${[
        '- an item',
        '',
        '  a second paragraph of the item, written over three',
        '  indented lines in a row, all of them part of that paragraph',
        '  and none of them code at all',
      ].join('\n')}`,
    },
    {
      what: 'an indented block after a paragraph has closed the list, drawn as the block it is',
      text: `${report}\n\n${[
        '- an item',
        '- another item',
        '',
        'After a plain paragraph that closes the list and says something about it:',
        '',
        '  state: failed',
        '  reason: "ExternalAgentFailure: notrecode could not read or drive an external agent runtime"',
      ].join('\n')}`,
      drawn: `${reportDrawn}\n\n${[
        '- an item',
        '- another item',
        '',
        'After a plain paragraph that closes the list and says something about it:',
        '',
        '```',
        '  state: failed',
        '  reason: "ExternalAgentFailure: notrecode could not read or drive an external agent runtime"',
        '```',
      ].join('\n')}`,
    },
    {
      what: 'a three-line reply',
      text: ['Done — the fix is in.', 'Want me to push it?', 'Or hold until tomorrow?'].join('\n'),
      drawn: ['Done — the fix is in.', 'Want me to push it?', 'Or hold until tomorrow?'].join('\n'),
    },
    {
      what: 'an address',
      text: ['221B Baker Street', 'Marylebone', 'London NW1 6XE', 'United Kingdom'].join('\n'),
      drawn: ['221B Baker Street', 'Marylebone', 'London NW1 6XE', 'United Kingdom'].join('\n'),
    },
    {
      what: 'a poem, every line starting its own',
      text: [
        'The wind came off the water cold and slow,',
        'And every boat came in before the rain,',
        'The harbour lights came on, the bells below',
        'Rang once, and then were quiet again.',
      ].join('\n'),
      drawn: [
        'The wind came off the water cold and slow,',
        'And every boat came in before the rain,',
        'The harbour lights came on, the bells below',
        'Rang once, and then were quiet again.',
      ].join('\n'),
    },
    {
      what: 'a list of commands, as long as a wrapped line',
      text: [
        'node --run test:remote -- system plugins/threads/test/hard-wrapped-answer.system.test.ts',
        'node --run test:remote -- unit packages/runtime-contracts/test/markdown.test.ts',
        'node --run test:remote -- system plugins/threads/test/timeline-hscroll.system.test.ts',
        'node --run test:remote -- unit plugins/threads/test/timeline-agent-text.test.ts',
      ].join('\n'),
      drawn: [
        'node --run test:remote -- system plugins/threads/test/hard-wrapped-answer.system.test.ts',
        'node --run test:remote -- unit packages/runtime-contracts/test/markdown.test.ts',
        'node --run test:remote -- system plugins/threads/test/timeline-hscroll.system.test.ts',
        'node --run test:remote -- unit plugins/threads/test/timeline-agent-text.test.ts',
      ].join('\n'),
    },
    {
      what: 'key: value lines',
      text: ['state: failed', 'reason: the hook trust could not be read, and the turn never started', 'exit: 32601', 'host: cachyos'].join('\n'),
      drawn: ['state: failed', 'reason: the hook trust could not be read, and the turn never started', 'exit: 32601', 'host: cachyos'].join('\n'),
    },
    {
      what: 'fenced code as wide as a wrapped report',
      text: [
        '```ts',
        'const gate = map.check() // a line of code long enough to look like a wrapped one',
        'const row = agent.operations // another line of code, about as long as the one above',
        'const fixed = row.add(modelAllowed) // a third line of code, of nearly the same width',
        '```',
      ].join('\n'),
      drawn: [
        '```ts',
        'const gate = map.check() // a line of code long enough to look like a wrapped one',
        'const row = agent.operations // another line of code, about as long as the one above',
        'const fixed = row.add(modelAllowed) // a third line of code, of nearly the same width',
        '```',
      ].join('\n'),
    },
    {
      what: 'an answer written as Markdown, one line per paragraph',
      text: [
        '## What changed',
        '',
        'One cell of the feature map, and nothing else, which is how Markdown is written.',
        '',
        'The checks are green on the fleet.',
      ].join('\n'),
      drawn: [
        '## What changed',
        '',
        'One cell of the feature map, and nothing else, which is how Markdown is written.',
        '',
        'The checks are green on the fleet.',
      ].join('\n'),
    },
  ]

  for (const example of examples) it(`draws ${example.what}`, () => assert.strictEqual(joinHardWrapped(example.text), example.drawn))

  it('draws the report it was written for as one paragraph and its own indented block', () => {
    assert.strictEqual(joinHardWrapped(report), reportDrawn)
    assert.deepStrictEqual(
      parseBlocks(report).map(block => block._tag),
      ['Paragraph', 'Code', 'Paragraph'],
    )
  })

  it('draws a hand-written report with its headings and its indented block', () => {
    const plain = [
      'The gate refused the map, and the row it named is hand-maintained: the `agent` row has',
      'no Operations cell written by `map --fix`, because the `account guard` row also claims',
      'the `agent` namespace and `fix()` leaves a cell alone when two rows claim it. So the',
      'row is edited by hand, as the finding said, and the next run must pass without it.',
      '',
      'WHAT IS LEFT',
      '  state: failed',
      '  reason: the hook trust could not be read, and the turn never started',
      '',
      'A closing line that says the checks are green on the fleet, and nothing else to add.',
    ].join('\n')
    assert.deepStrictEqual(parseBlocks(plain), [
      {
        _tag: 'Paragraph',
        text: 'The gate refused the map, and the row it named is hand-maintained: the `agent` row has no Operations cell written by `map --fix`, because the `account guard` row also claims the `agent` namespace and `fix()` leaves a cell alone when two rows claim it. So the row is edited by hand, as the finding said, and the next run must pass without it.',
      },
      { _tag: 'Heading', level: 3, text: 'WHAT IS LEFT' },
      { _tag: 'Code', language: '', text: '  state: failed\n  reason: the hook trust could not be read, and the turn never started' },
      { _tag: 'Paragraph', text: 'A closing line that says the checks are green on the fleet, and nothing else to add.' },
    ])
  })

  it('reads the same text the same way twice', () => {
    const joined = joinHardWrapped(report)
    assert.strictEqual(joinHardWrapped(joined), joined)
    assert.strictEqual(joinHardWrapped(`${joined}\n\n${joined}`), `${joined}\n\n${joined}`)
    assert.strictEqual(joinHardWrapped(card), card)
  })
})
