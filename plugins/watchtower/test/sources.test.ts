import { assert, describe, it } from '@effect/vitest'
import { Schema } from 'effect'
import { Source } from '../src/contracts.ts'
import { defaultSources } from '../src/options.ts'

/**
 * The S3 shortlist of 2026-11-29: six projects admitted to the watch, and three narrow tools that stay research only
 * until one of them is admitted on its own evidence (plans/15, "Batch 2026-11-29"). A source row is a reading
 * instruction, never a way to run the product: nothing here executes an upstream CLI.
 */
const admitted = ['amp', 'delta', 'musubi', 'herdr', 'clove', 'kody'] as const
const researchOnly = ['kido', 'loupe', 'alchemy'] as const

const rowsOf = (id: string) => defaultSources.filter(source => source.id === id)

describe('watchtower sources', () => {
  it('holds exactly one stable row per admitted S3 project', () => {
    for (const id of admitted) {
      const rows = rowsOf(id)
      assert.strictEqual(rows.length, 1, `${id} is watched once, so its column and cache directory are stable`)
      const row = rows[0]
      assert.isDefined(row)
      assert.strictEqual(Schema.decodeUnknownSync(Source)(row).id, id, `${id} satisfies the Source contract`)
      assert.isTrue(
        [row.repo, row.localPath, row.docsUrls, row.helpFiles, row.help].some(value => value !== undefined),
        `${id} names content to read`,
      )
    }
  })

  it('reads the three new repositories as documentation, and runs no upstream CLI', () => {
    for (const [id, url] of [
      ['herdr', 'https://github.com/herdrdev/herdr.git'],
      ['clove', 'https://github.com/pierre-borckmans/clove.git'],
      ['kody', 'https://github.com/kody-hq/kody.git'],
    ] as const) {
      const row = rowsOf(id)[0]
      assert.isDefined(row)
      assert.strictEqual(row.repo, url, `${id} is cloned from its public repository, read only`)
      assert.include(row.docs ?? [], 'README.md', `${id} is read from its README`)
      assert.isUndefined(row.help, `${id} is never executed: no --help capture, no product run`)
    }
  })

  it('watches devlanes from its product repository only, and never runs its CLI', () => {
    const rows = rowsOf('devlanes')
    assert.strictEqual(rows.length, 1, 'one row, so the column and the cache directory are stable')
    const row = rows[0]
    assert.isDefined(row)
    assert.strictEqual(row.repo, 'https://github.com/devlanes-run/devlanes.git', 'the product repo, not its packaging repos')
    assert.include(row.docs ?? [], 'README.md', 'devlanes is read from its README and docs')
    assert.isUndefined(row.help, 'devlanes is never executed: no --help capture, no product run')
  })

  it('reads DSH from its public repository and its releases feed, not an installed package store', () => {
    const row = rowsOf('dsh')[0]
    assert.isDefined(row)
    assert.strictEqual(row.repo, 'https://github.com/deepseek-ai/deepseek-harness.git', "upstream's repository, so no machine's package store is assumed")
    assert.deepStrictEqual(row.feeds, ['https://github.com/deepseek-ai/deepseek-harness/releases.atom'])
  })

  it("reads pi's changes from its releases feed, because its checkout has no root changelog", () => {
    assert.deepStrictEqual(rowsOf('pi')[0]?.feeds, ['https://github.com/badlogic/pi-mono/releases.atom'])
  })

  it('names no checkout on this machine: every default source is read from its remote', () => {
    for (const source of defaultSources) {
      assert.isUndefined(source.localPath, `${source.id}: a default never assumes where a checkout lives`)
      assert.isUndefined(source.refreshLocal, `${source.id}: nothing local to refresh`)
      for (const entry of [...(source.packageDirs ?? []), ...(source.docs ?? [])]) {
        assert.isFalse(entry.startsWith('~') || entry.startsWith('/'), `${source.id}: ${entry} is relative to the source, never to this machine`)
      }
    }
  })

  it('leaves the narrow tools on the research list, out of the default catalog', () => {
    for (const id of researchOnly) {
      assert.deepStrictEqual(
        rowsOf(id).map(source => source.name),
        [],
        `${id} is not watched until it is admitted on its own evidence`,
      )
    }
  })

  it('keeps the default catalog a valid Source array with no duplicate id', () => {
    const ids = defaultSources.map(source => source.id)
    assert.deepStrictEqual(ids, Array.from(new Set(ids)), 'each id names one column')
    for (const source of defaultSources) Schema.decodeUnknownSync(Source)(source)
  })
})
