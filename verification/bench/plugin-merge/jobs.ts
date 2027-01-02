/**
 * The pure half of the plugin-merge bench (`plans/work/plugin-source.md`, Step 4.4): which jobs to run over this
 * repository's own plugin histories, which three trees one job merges, and whether the merge reproduced the history.
 * It reads no tree and starts no process; `run.ts` beside it reads the trees with jj and reports, and
 * `verification/test/plugin-merge-bench.test.ts` checks the choice on invented ones.
 *
 * The person's edit of a job is one real plugin commit C, taken as it was applied on its parent P: base = P's `src`
 * tree, edited = C's. The author's update is the plugin's tree K commits further on, with C's own change reversed back
 * out of it (`Incoming.mergeTrees`, the merge under test, run in the other direction), which is how the earlier replay
 * at 60e5fa3f simulated a person the author never received the commit from.
 */
import { Incoming } from '../../../plugins/plugin-manager/src/incoming.ts'

/** One file of a plugin's tree: its bytes, and whether it runs as a program (`Incoming.mergeTrees` reads this shape). */
export interface BenchFile {
  readonly bytes: Uint8Array
  readonly executable: boolean
}

/** One plugin's `src` folder at one revision, by path relative to the plugin. */
export type BenchTree = ReadonlyMap<string, BenchFile>

/** The commits of one plugin that change its `src`, oldest first: the line every job of that plugin walks. */
export interface PluginHistory {
  readonly plugin: string
  readonly commits: ReadonlyArray<string>
}

/** The person's edit is commit `at`; the author is `later` plugin commits past it, `k` of them. */
export interface Job {
  readonly plugin: string
  readonly at: number
  readonly later: number
  readonly k: number
}

/** The trees one job merges, or why the history cannot give them: the reversal is not clean where a later commit
 * changed the very regions the person's edit touched. */
export type JobTrees =
  | { readonly _tag: 'job'; readonly base: BenchTree; readonly edited: BenchTree; readonly author: BenchTree }
  | { readonly _tag: 'skipped'; readonly why: string }

/** A fixed-seed generator (`mulberry32`): the sample is the same on every run, and no seed comes from the clock. */
const randomOf = (seed: number) => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

/** Fisher–Yates over a copy, from the seeded generator: a sample whose size is the cap and whose order is not the line's. */
const shuffled = <A>(items: ReadonlyArray<A>, seed: number): ReadonlyArray<A> => {
  const next = randomOf(seed)
  const copy = [...items]
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(next() * (index + 1))
    const held = copy[index]
    const other = copy[swap]
    if (held === undefined || other === undefined) continue
    copy[index] = other
    copy[swap] = held
  }
  return copy
}

export class MergeBench {
  /**
   * The jobs to run: every plugin commit with `k` later commits beside it is a candidate, and a fixed seed picks the cap
   * of them, so two runs of the same seed judge the same 180 changes. Sorted by plugin and position, which is also the
   * order that reuses the three trees of neighbouring jobs.
   */
  static readonly planJobs = (input: {
    readonly histories: ReadonlyArray<PluginHistory>
    readonly ks: ReadonlyArray<number>
    readonly jobs: number
    readonly seed: number
  }): ReadonlyArray<Job> => {
    const planned: Array<Job> = []
    for (const k of input.ks) {
      const candidates: Array<{ readonly plugin: string; readonly at: number }> = []
      for (const history of input.histories) for (let at = 1; at + k < history.commits.length; at += 1) candidates.push({ plugin: history.plugin, at })
      for (const candidate of shuffled(candidates, input.seed + k).slice(0, input.jobs)) planned.push({ ...candidate, later: candidate.at + k, k })
    }
    return planned.toSorted((left, right) => (left.plugin === right.plugin ? left.at - right.at : left.plugin.localeCompare(right.plugin)))
  }

  /**
   * What one job merges: the tree the edit started from, the edited tree, and the later tree with the edit reversed out.
   * A reversal the merge cannot make cleanly means a later commit rewrote the same regions, so the job is skipped rather
   * than merged against a tree nobody ever had.
   */
  static readonly treesOf = (input: { readonly earlier: BenchTree; readonly touched: BenchTree; readonly later: BenchTree }): JobTrees => {
    const reversed = Incoming.mergeTrees({ base: input.touched, edited: input.later, author: input.earlier })
    if (reversed.conflicts.length > 0)
      return {
        _tag: 'skipped',
        why: `a later commit changed what the edit did (${String(reversed.conflicts.length)} place${reversed.conflicts.length === 1 ? '' : 's'})`,
      }
    return { _tag: 'job', base: input.earlier, edited: input.touched, author: reversed.files }
  }

  /** The same tree: the same paths, the same bytes, and the same mode. What "the kept change still works" is read as. */
  static readonly sameTree = (left: BenchTree, right: BenchTree): boolean => {
    if (left.size !== right.size) return false
    for (const [path, file] of left) {
      const other = right.get(path)
      if (other === undefined || other.executable !== file.executable) return false
      if (file.bytes.length !== other.bytes.length) return false
      for (let index = 0; index < file.bytes.length; index += 1) if (file.bytes[index] !== other.bytes[index]) return false
    }
    return true
  }
}
