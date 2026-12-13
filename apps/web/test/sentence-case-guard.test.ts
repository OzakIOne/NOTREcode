import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'

/**
 * Sentence case and two weights (DESIGN.md principles 3 and 4): no uppercase tracked labels, and nothing heavier than
 * 600. Visual councils and the owner flagged uppercase eyebrows and bold labels as the AI-generated look again and again
 * (.agents/skills/ask-council/SKILL.md), and the rule had no check, so fourteen labels drifted in.
 * This reads every view the web app draws, its plugins' islands and modules and the shared kit.
 */

const viewRoots = ['apps/web/src/web', 'packages/web-plugin/src', 'packages/docklayout/src/ui', 'packages/discover-ui/src']

/** An identity mark's initials are a letter, not a label: they stay capitals. */
const exempt: ReadonlyArray<{ readonly file: string; readonly className: string; readonly reason: string }> = [
  { file: 'plugins/backlog/src/ui/board.ts', className: 'avatar', reason: 'a person or agent initial in an 18 px mark' },
  { file: 'plugins/team/src/ui/team.ts', className: 'avatar', reason: 'a member initial in a 28 px mark' },
]

const smells: ReadonlyArray<{ readonly pattern: RegExp; readonly name: string }> = [
  { pattern: /textTransform:\s*'uppercase'/gu, name: 'uppercase label' },
  { pattern: /text-transform:\s*uppercase/gu, name: 'uppercase label' },
  { pattern: /fontWeight:\s*'?(?:700|800|900|bold|extrabold|black)'?(?=[\s,}])/gu, name: 'weight above 600' },
  { pattern: /font-weight:\s*(?:700|800|900|bold)/gu, name: 'weight above 600' },
]

/** The name of the `css.class` (or plain object key) the match sits in: the nearest `key: css.class(` or `key: {` above it. */
const enclosingKey = (text: string, offset: number) => {
  const before = text.slice(0, offset)
  const keys = [...before.matchAll(/(\w+):\s*(?:css\.class\(|\{)/gu)]
  return keys.at(-1)?.[1] ?? ''
}

const offendersIn = (file: string, text: string): Array<string> => {
  const found: Array<string> = []
  for (const smell of smells)
    for (const match of text.matchAll(smell.pattern)) {
      const offset = match.index ?? 0
      const key = enclosingKey(text, offset)
      if (exempt.some(entry => entry.file === file && entry.className === key)) continue
      found.push(`${file}:${text.slice(0, offset).split('\n').length}: ${smell.name} (${key})`)
    }
  return found
}

describe('sentence case guard', () => {
  it('flags an uppercase label and a bold weight, and skips an exempt initial', () => {
    assert.deepStrictEqual(offendersIn('x.ts', "label: css.class({ fontSize: 'xs', textTransform: 'uppercase' }),"), ['x.ts:1: uppercase label (label)'])
    assert.deepStrictEqual(offendersIn('x.ts', 'title: css.class({ fontWeight: 700 }),'), ['x.ts:1: weight above 600 (title)'])
    assert.deepStrictEqual(offendersIn('x.ts', "title: css.class({ fontWeight: 'semibold' }),"), [])
    assert.deepStrictEqual(offendersIn('plugins/team/src/ui/team.ts', "avatar: css.class({ textTransform: 'uppercase' }),"), [])
  })

  it.layer(NodeServices.layer)(it =>
    it.effect('no view uppercases a label or sets a weight above 600', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = path.resolve(import.meta.dirname, '../../..')
        const plugins = yield* fs.readDirectory(path.join(root, 'plugins'))
        const roots = [...viewRoots, ...plugins.flatMap(plugin => [`plugins/${plugin}/src/ui`, `plugins/${plugin}/ui`])]
        const files: Array<string> = []
        for (const dir of roots) {
          const absolute = path.join(root, dir)
          if (!(yield* fs.exists(absolute))) continue
          for (const file of yield* fs.readDirectory(absolute, { recursive: true }))
            if (/\.(?:ts|js|css)$/u.test(file) && !file.includes('node_modules') && !file.endsWith('.d.ts')) files.push(path.join(dir, file))
        }
        assert.isAbove(files.length, 100, 'the scan reached the views')
        const offenders: Array<string> = []
        for (const file of files) offenders.push(...offendersIn(file, yield* fs.readFileString(path.join(root, file))))
        assert.deepStrictEqual(offenders, [], 'labels are sentence case at 400 or 500 (600 only for a view title): DESIGN.md "Principles" 3 and 4')
      }),
    ),
  )
})
