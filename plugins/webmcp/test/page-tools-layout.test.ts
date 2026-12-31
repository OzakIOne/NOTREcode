import { assert, describe, it } from '@effect/vitest'
import { presentation } from '@notrecode/cli-plugin/presentation'
import { PageToolsLayout } from '../src/cli/page.ts'

describe('page tools on the CLI', () => {
  it('wraps each tool inside the terminal width instead of one unbounded tab row', () => {
    const tool = (name: string, readOnly: boolean, description: string) => ({ name, readOnly, consequential: !readOnly, description })
    const result = {
      page: { id: 'p1', title: 'NOTREcode', url: 'http://127.0.0.1:7340/' },
      tools: [
        tool(
          'page.state',
          true,
          'The web UI as the user sees it now: connection, the panels of the layout (groups, tabs, the focused one), the thread the chrome acts on, and which overlays are open.',
        ),
        tool('page.layout.open', false, 'Opens a panel of a registered kind in the focused group.'),
      ],
    }
    const lines = PageToolsLayout.lines(result, 80)
    assert.strictEqual(lines[0], 'http://127.0.0.1:7340/')
    assert.strictEqual(lines[1], '2 tools: 1 read, 1 write')
    assert.isTrue(
      lines.every(line => presentation.cellWidth(line) <= 80),
      `every line fits 80 columns:\n${lines.join('\n')}`,
    )
    // The name is whole and its own line starts with the access, so a reader scans names first and prose second.
    assert.match(lines[2] ?? '', /^\s+page\.state\s+read — The web UI as the user sees it now: /u)
    assert.include(lines.join('\n'), 'page.layout.open')
  })
})
