import { assert, it } from '@effect/vitest'
import { DiffFence } from '../src/diff-fence.ts'

it('keeps syntax state separate by side and file, with markers outside the source', () => {
  const patch = [
    '--- a/file.js',
    '+++ b/file.ts\tdate',
    '@@ -1,2 +1,2 @@',
    ' const n = 1',
    '-/* old',
    '+const x: number = n',
    '--- a/file.py',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-pass',
  ].join('\n')
  const sources = Array.from(DiffFence.sources(DiffFence.rows(patch)))
  assert.deepStrictEqual(
    sources.map(({ language, lines }) => [language, lines.map(line => line.code)]),
    [
      ['a/file.js', ['const n = 1', '/* old']],
      ['b/file.ts', ['const n = 1', 'const x: number = n']],
      ['a/file.py', ['pass']],
    ],
  )
  assert.deepStrictEqual(
    sources.flatMap(({ lines }) => lines.filter(line => line.paint).map(line => line.index)),
    [4, 3, 5, 9],
  )
})
