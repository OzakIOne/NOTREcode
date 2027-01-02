import { assert, describe, it } from '@effect/vitest'
import { type BenchTree, MergeBench, type PluginHistory } from '../bench/plugin-merge/jobs.ts'

/**
 * The plugin-merge bench's choice of trees, on invented histories: the sample a fixed seed gives, the three trees one
 * job merges (P's, C's, and the later tree with C reversed back out of it), the jobs the reversal refuses, and what "the
 * merge reproduced the history" means. The bench's numbers come from jj and the real merge; this checks the half that
 * decides what those numbers are about.
 */

const encoder = new TextEncoder()

/** A tree of one plugin's `src`, written as text so a case reads as the history it stands for. */
const tree = (files: Readonly<Record<string, string>>): BenchTree =>
  new Map(Object.entries(files).map(([path, text]) => [path, { bytes: encoder.encode(text), executable: false }]))

const textOf = (files: BenchTree, path: string): string | undefined => {
  const file = files.get(path)
  return file === undefined ? undefined : new TextDecoder().decode(file.bytes)
}

const history = (plugin: string, commits: number): PluginHistory => ({
  plugin,
  commits: Array.from({ length: commits }, (_unused, index) => `${plugin}-${String(index).padStart(3, '0')}`),
})

describe('the plugin-merge bench jobs', () => {
  it('samples the same jobs from the same seed, one per K, within the line and under the cap', () => {
    const histories = [history('alpha', 40), history('beta', 40)]
    const plan = { histories, ks: [1, 5, 20], jobs: 6, seed: 7_217_551 }
    const first = MergeBench.planJobs(plan)

    assert.deepStrictEqual(MergeBench.planJobs(plan), first)
    assert.strictEqual(first.length, 18)
    for (const job of first) {
      assert.ok(job.at >= 1)
      assert.strictEqual(job.later, job.at + job.k)
      assert.ok(job.later < 40)
    }
    // Six out of the thirty-eight candidates of each K: the seed picks them, not the start of the line.
    const sampled = first
      .filter(job => job.plugin === 'alpha' && job.k === 1)
      .map(job => job.at)
      .sort((left, right) => left - right)
    assert.ok(sampled.join(',') !== '1,2,3,4,5,6', 'the seed sampled the start of the line instead of six of its positions')
    // Every K is sampled on its own: no position is repeated inside one K.
    assert.strictEqual(new Set(sampled).size, sampled.length)
  })

  it('gives a job P\u2019s tree, C\u2019s tree, and the later tree with C reversed back out of it', () => {
    const earlier = tree({ 'a.ts': 'one\ntwo\n' })
    const touched = tree({ 'a.ts': 'one\ntwo\nthree\n' })
    const later = tree({ 'a.ts': 'ONE\ntwo\nthree\n', 'b.ts': 'author only\n' })
    const job = MergeBench.treesOf({ earlier, touched, later })

    assert.strictEqual(job._tag, 'job')
    if (job._tag !== 'job') return
    assert.strictEqual(textOf(job.base, 'a.ts'), 'one\ntwo\n')
    assert.strictEqual(textOf(job.edited, 'a.ts'), 'one\ntwo\nthree\n')
    // The author never received `three`; their own line of the file, and the file the edit never saw, are theirs.
    assert.strictEqual(textOf(job.author, 'a.ts'), 'ONE\ntwo\n')
    assert.strictEqual(textOf(job.author, 'b.ts'), 'author only\n')
  })

  it('skips a job whose later commit rewrote the lines the edit wrote', () => {
    const job = MergeBench.treesOf({
      earlier: tree({ 'a.ts': 'a\nb\nc\n' }),
      touched: tree({ 'a.ts': 'a\nB\nc\n' }),
      later: tree({ 'a.ts': 'a\nX\nc\n' }),
    })

    assert.strictEqual(job._tag, 'skipped')
    if (job._tag !== 'skipped') return
    assert.match(job.why, /a later commit changed what the edit did/u)
  })

  it('skips a job whose later commit appended where the edit appended, and one whose edit added a file the author then changed', () => {
    const adjacent = MergeBench.treesOf({
      earlier: tree({ 'a.ts': 'one\ntwo\n' }),
      touched: tree({ 'a.ts': 'one\ntwo\nthree\n' }),
      later: tree({ 'a.ts': 'one\ntwo\nthree\nfour\n' }),
    })
    assert.strictEqual(adjacent._tag, 'skipped')

    const built = MergeBench.treesOf({
      earlier: tree({ 'a.ts': 'a\n' }),
      touched: tree({ 'a.ts': 'a\n', 'added.ts': 'the edit\n' }),
      later: tree({ 'a.ts': 'a\n', 'added.ts': 'the author built on it\n' }),
    })
    assert.strictEqual(built._tag, 'skipped')
  })

  it('drops the file the edit added when the author\u2019s line never had it', () => {
    const job = MergeBench.treesOf({
      earlier: tree({ 'a.ts': 'a\n' }),
      touched: tree({ 'a.ts': 'a\n', 'added.ts': 'the edit\n' }),
      later: tree({ 'a.ts': 'a\n' }),
    })

    assert.strictEqual(job._tag, 'job')
    if (job._tag !== 'job') return
    assert.strictEqual(job.author.has('added.ts'), false)
    assert.strictEqual(job.edited.has('added.ts'), true)
  })

  it('reads "the merge reproduced the history" as the same paths, bytes and mode', () => {
    const held = tree({ 'a.ts': 'a\n', 'b.ts': 'b\n' })
    assert.strictEqual(MergeBench.sameTree(held, tree({ 'a.ts': 'a\n', 'b.ts': 'b\n' })), true)
    assert.strictEqual(MergeBench.sameTree(held, tree({ 'a.ts': 'a\n', 'b.ts': 'b' })), false)
    assert.strictEqual(MergeBench.sameTree(held, tree({ 'a.ts': 'a\n' })), false)
    assert.strictEqual(MergeBench.sameTree(held, new Map([...held, ['b.ts', { bytes: encoder.encode('b\n'), executable: true }]])), false)
  })
})
