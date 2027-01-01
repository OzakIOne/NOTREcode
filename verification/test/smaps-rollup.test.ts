import { assert, it } from '@effect/vitest'
import { scanRollups } from '../bench/host-memory/smaps-rollup.ts'

it('counts proportional shares and distinguishes missing PSS from a known zero', () => {
  const encoder = new TextEncoder()
  const rows = [
    'Rss: 4096 kB\nPss: 2048 kB\nPss_File: 2048 kB\n',
    'Rss: 4096 kB\nPss: 2048 kB\n',
    'Rss: 512 kB\nPss: 0 kB\n',
    'Rss: 8192 kB\nPss_Anon: 128 kB\n',
    '',
  ]
  assert.deepStrictEqual(scanRollups(rows.map(row => encoder.encode(row))), { processes: 5, knownPssBytes: 4096 * 1024, unknown: 2 })
})
