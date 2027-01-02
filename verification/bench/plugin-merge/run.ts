/**
 * How often a person's edit of an installed plugin survives the author's update, measured over this repository's own
 * plugin histories with the merge the manager really runs (`Incoming.mergeTrees`), not a patch check.
 *
 *   node verification/bench/plugin-merge/run.ts [--jobs 60] [--ks 1,5,20] [--plugins threads,runs] [--at main@origin]
 *
 * Each job is one real plugin commit C (read with jj, never git, on `main@origin` or `--at`): the simulated person
 * applied C's own change to C's parent P, so base = P's `src` tree and edited = C's. The author's version is the same plugin K
 * commits further on, with C's change reversed back out of it (`MergeBench.treesOf`), which is the state of a line that
 * never received C; when a later commit rewrote the same regions the reversal is not clean and the job is skipped.
 *
 * A job is `clean` when the merge holds no conflict, and `equal` when what it holds is exactly the tree the history
 * really had at K (P's line with C applied), which is the proxy for "the kept change still works" that does not run a
 * test suite per job. Numbers, hardware and limits: README.md beside this file.
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, Schema, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Incoming } from '../../../plugins/plugin-manager/src/incoming.ts'
import { type BenchFile, type BenchTree, type Job, MergeBench, type PluginHistory } from './jobs.ts'

class BenchFailed extends Schema.TaggedError<BenchFailed>()('PluginMergeBenchFailed', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** The six plugins with the most commits under `plugins/<id>/src` on `main@origin`, with their counts in README.md. */
const defaultPlugins: ReadonlyArray<string> = ['threads', 'plugin-manager', 'agent-loop', 'agent-runtimes', 'ai-accounts', 'runs']
const defaultKs: ReadonlyArray<number> = [1, 5, 20]
const defaultJobs = 60
const defaultSeed = 7_217_551
/** What the trees held at once may keep: the newest ones, oldest dropped, since a job's trees are usually read once. */
const cacheBudget = 192 * 1024 * 1024
/** Two bytes no path, mode or source file holds, so one `jj file show` prints a whole tree and its boundaries. */
const marker = '\u0001\u0001'
const decoder = new TextDecoder()

const concat = (chunks: ReadonlyArray<Uint8Array>): Uint8Array => {
  let length = 0
  for (const chunk of chunks) length += chunk.length
  const joined = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    joined.set(chunk, offset)
    offset += chunk.length
  }
  return joined
}

/** One byte per character, both ways: a tree is bytes, and a merge must see the same ones jj printed. */
const latin1 = (bytes: Uint8Array): string => {
  let text = ''
  for (let index = 0; index < bytes.length; index += 8192) text += String.fromCharCode(...bytes.subarray(index, index + 8192))
  return text
}

const bytesOf = (text: string): Uint8Array => {
  const bytes = new Uint8Array(text.length)
  for (let index = 0; index < text.length; index += 1) bytes[index] = text.charCodeAt(index)
  return bytes
}

/** One jj call: its stdout as raw bytes, its stderr as text. Reads pass `--ignore-working-copy` and never snapshot. */
const jj = (input: { readonly repo: string | undefined; readonly args: ReadonlyArray<string> }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const child = yield* spawner.spawn(
        ChildProcess.make(
          'jj',
          ['--no-pager', '--color=never', ...input.args],
          // No `cwd` means the shell's: the bench is run from a workspace, so that is its repository.
          input.repo === undefined ? { extendEnv: true, stdin: 'ignore' } : { cwd: input.repo, extendEnv: true, stdin: 'ignore' },
        ),
      )
      const [stdout, stderr, exitCode] = yield* Effect.all([Stream.runCollect(child.stdout), Stream.runCollect(child.stderr), child.exitCode], {
        concurrency: 'unbounded',
      })

      return { out: concat(stdout), err: decoder.decode(concat(stderr)), code: Number(exitCode) }
    }),
  )

/** What a tree read answers: the plugin's `src` at one revision, or why it could not be read. */
type TreeRead = { readonly _tag: 'tree'; readonly tree: BenchTree } | { readonly _tag: 'unreadable'; readonly why: string }

const readTreeOf = (tree: BenchTree): TreeRead => ({ _tag: 'tree', tree })
const unreadableOf = (why: string): TreeRead => ({ _tag: 'unreadable', why })

/**
 * One plugin's `src` tree at one revision, in one jj call: the template prints the marker, the path, the marker, the
 * mode and the marker again before each file's bytes, so the boundaries survive whatever a file holds.
 */
const treeAt = (input: { readonly repo: string | undefined; readonly plugin: string; readonly revision: string }) =>
  Effect.gen(function* () {
    const folder = `plugins/${input.plugin}/src`
    const shown = yield* jj({
      repo: input.repo,
      args: [
        'file',
        'show',
        '--ignore-working-copy',
        '-r',
        input.revision,
        '-T',
        `"${marker}" ++ path ++ "${marker}" ++ executable ++ "${marker}"`,
        '--',
        folder,
      ],
    })
    const revision = input.revision.slice(0, 12)
    if (shown.code !== 0) return unreadableOf(`jj file show ${revision} failed: ${shown.err.trim().split('\n')[0] ?? ''}`)

    const parts = latin1(shown.out).split(marker)
    // One empty part, then a path, a mode and the bytes of each file: anything else means a file held the marker.
    if (parts[0] !== '' || (parts.length - 1) % 3 !== 0) return unreadableOf(`the tree at ${revision} did not split into path, mode and bytes`)

    const tree = new Map<string, BenchFile>()
    for (let index = 1; index + 2 < parts.length; index += 3) {
      const path = parts[index]
      const mode = parts[index + 1]
      const content = parts[index + 2]
      if (path === undefined || content === undefined || (mode !== 'true' && mode !== 'false'))
        return unreadableOf(`a file of ${revision} did not split into path, mode and bytes`)
      if (!path.startsWith(`${folder}/`)) return unreadableOf(`jj printed ${path}, outside ${folder}`)
      tree.set(path.slice(folder.length + 1), { bytes: bytesOf(content), executable: mode === 'true' })
    }

    return readTreeOf(tree)
  })

const argument = (args: ReadonlyArray<string>, name: string): string | undefined => {
  const index = args.indexOf(`--${name}`)
  return index < 0 ? undefined : args[index + 1]
}

const numbersOf = (text: string | undefined, fallback: ReadonlyArray<number>): ReadonlyArray<number> => {
  if (text === undefined) return fallback
  return text
    .split(',')
    .map(part => Number(part.trim()))
    .filter(part => Number.isInteger(part) && part > 0)
}

/** What one K came to, over the jobs that K ran: the counts the plan line quotes. */
interface Tally {
  jobs: number
  clean: number
  conflict: number
  skipped: number
  equal: number
  differs: number
}

const emptyTally = (): Tally => ({ jobs: 0, clean: 0, conflict: 0, skipped: 0, equal: 0, differs: 0 })

/** The four numbers a job line names, so two runs of the same seed can be compared line by line. */
const brief = (job: Job) => ({ plugin: job.plugin, k: job.k, at: job.at, later: job.later })

const program = Effect.gen(function* () {
  const args = (yield* (yield* Stdio.Stdio).args).filter(word => word !== '--')
  if (args.includes('--help'))
    return yield* Console.log(
      'usage: node verification/bench/plugin-merge/run.ts [--jobs 60] [--ks 1,5,20] [--plugins threads,plugin-manager] [--seed 7217551] [--at main@origin] [--repo .]',
    )
  const repo = argument(args, 'repo')
  const plugins = (argument(args, 'plugins') ?? defaultPlugins.join(','))
    .split(',')
    .map(plugin => plugin.trim())
    .filter(plugin => plugin !== '')
  const ks = numbersOf(argument(args, 'ks'), defaultKs)
  const capped = Number(argument(args, 'jobs') ?? defaultJobs)
  const seed = Number(argument(args, 'seed') ?? defaultSeed)
  /** The line the histories are read from: `main@origin`, or the revision a recorded run was taken at. */
  const readAt = argument(args, 'at') ?? 'main@origin'

  const revision = yield* jj({ repo, args: ['log', '--ignore-working-copy', '-r', readAt, '--no-graph', '--limit', '1', '-T', 'commit_id'] })
  if (revision.code !== 0)
    return yield* new BenchFailed({
      message: `this workspace has no ${readAt}: ${revision.err.trim()}`,
      hint: 'Fetch it first (`jj git fetch`), then run the bench from a workspace, or pass --repo with one.',
    })

  const histories: Array<PluginHistory> = []
  for (const plugin of plugins) {
    const listed = yield* jj({
      repo,
      args: [
        'log',
        '--ignore-working-copy',
        '-r',
        `::${readAt} & ~merges()`,
        '--reversed',
        '--no-graph',
        '-T',
        'commit_id ++ "\\n"',
        '--',
        `plugins/${plugin}/src`,
      ],
    })
    if (listed.code !== 0)
      return yield* new BenchFailed({
        message: `jj log of plugins/${plugin}/src failed: ${listed.err.trim()}`,
        hint: `Run it in a jj workspace whose ${readAt} is fetched, or pass --repo with one.`,
      })
    histories.push({
      plugin,
      commits: decoder
        .decode(listed.out)
        .split('\n')
        .filter(line => line !== ''),
    })
  }
  const commits = new Map(histories.map(history => [history.plugin, history.commits]))
  const planned = MergeBench.planJobs({ histories, ks, jobs: Number.isFinite(capped) && capped > 0 ? capped : defaultJobs, seed })
  yield* Console.log(
    `${readAt} ${decoder.decode(revision.out).slice(0, 12)}: plugins ${histories.map(history => `${history.plugin} ${String(history.commits.length)} commits`).join(', ')}; ${String(planned.length)} jobs at K ${ks.join(', ')} (seed ${String(seed)})`,
  )

  const cached = new Map<string, BenchTree>()
  const sizes = new Map<string, number>()
  let held = 0
  const bytesHeld = (tree: BenchTree) => {
    let total = 0
    for (const file of tree.values()) total += file.bytes.length
    return total
  }
  const readTree = (plugin: string, revision: string) =>
    Effect.gen(function* () {
      const key = `${plugin} ${revision}`
      const hit = cached.get(key)
      if (hit !== undefined) return readTreeOf(hit)

      const outcome = yield* treeAt({ repo, plugin, revision })
      if (outcome._tag === 'unreadable') return outcome

      const size = bytesHeld(outcome.tree)
      cached.set(key, outcome.tree)
      sizes.set(key, size)
      held += size
      for (const oldest of sizes.keys()) {
        if (held <= cacheBudget) break
        const dropped = sizes.get(oldest) ?? 0
        cached.delete(oldest)
        sizes.delete(oldest)
        held -= dropped
      }
      return outcome
    })

  const tallies = new Map<number, Tally>(ks.map(k => [k, emptyTally()]))
  let current = planned[0]?.plugin
  for (const job of planned) {
    if (job.plugin !== current) {
      cached.clear()
      sizes.clear()
      held = 0
      current = job.plugin
    }
    const tally = tallies.get(job.k) ?? emptyTally()
    tally.jobs += 1
    const sequence = commits.get(job.plugin) ?? []
    const earlierRevision = sequence[job.at - 1]
    const touchedRevision = sequence[job.at]
    const laterRevision = sequence[job.later]
    if (earlierRevision === undefined || touchedRevision === undefined || laterRevision === undefined) {
      tally.skipped += 1
      yield* Console.log(JSON.stringify({ job: brief(job), outcome: 'skipped', why: 'the plugin has no commit at that position' }))
      continue
    }
    const reads = yield* Effect.all([readTree(job.plugin, earlierRevision), readTree(job.plugin, touchedRevision), readTree(job.plugin, laterRevision)], {
      concurrency: 3,
    })
    const [earlier, touched, later] = reads
    if (earlier._tag === 'unreadable' || touched._tag === 'unreadable' || later._tag === 'unreadable') {
      const why = [earlier, touched, later].map(read => (read._tag === 'unreadable' ? read.why : '')).filter(why => why !== '')
      tally.skipped += 1
      yield* Console.log(JSON.stringify({ job: brief(job), outcome: 'skipped', why: why.join('; ') }))
      continue
    }
    const trees = MergeBench.treesOf({ earlier: earlier.tree, touched: touched.tree, later: later.tree })
    if (trees._tag === 'skipped') {
      tally.skipped += 1
      yield* Console.log(JSON.stringify({ job: brief(job), outcome: 'skipped', why: trees.why }))
      continue
    }
    const merged = Incoming.mergeTrees({ base: trees.base, edited: trees.edited, author: trees.author })
    if (merged.conflicts.length > 0) {
      tally.conflict += 1
      yield* Console.log(JSON.stringify({ job: brief(job), outcome: 'conflict', places: merged.conflicts.length }))
      continue
    }
    tally.clean += 1
    const equal = MergeBench.sameTree(merged.files, later.tree)
    if (equal) tally.equal += 1
    else tally.differs += 1
    yield* Console.log(JSON.stringify({ job: brief(job), outcome: 'clean', equal, files: merged.files.size }))
  }

  const row = (k: number) => {
    const tally = tallies.get(k) ?? emptyTally()
    return `K ${String(k).padStart(2)}  jobs ${String(tally.jobs).padStart(3)}  clean ${String(tally.clean).padStart(3)}  conflict ${String(tally.conflict).padStart(2)}  skipped ${String(tally.skipped).padStart(2)}  equal ${String(tally.equal).padStart(3)}  differs ${String(tally.differs).padStart(2)}`
  }
  yield* Console.log(ks.map(k => JSON.stringify({ summary: { k, ...(tallies.get(k) ?? emptyTally()) } })).join('\n'))
  yield* Console.log(ks.map(row).join('\n'))
}).pipe(Effect.provide(NodeServices.layer), Effect.scoped)

Effect.runPromise(program).catch(error => {
  console.error(error)
  process.exitCode = 1
})
