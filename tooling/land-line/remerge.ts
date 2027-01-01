import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, Path, Schema, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * `remerge.ts <tip> [--repo <jj repo>]`: remakes a pull request's merge on the newest `main@origin`, so the landing lead
 * no longer rebuilds it by hand when main moves under it.
 *
 * A pull request taken whole lands as one merge with main first and the pull request's own head second, its text carrying
 * `Pull-Request: #<number> at <head>`; our corrections are separate commits above that merge. The lander accepts that
 * shape and refuses it once main has moved (`tooling/land-queue/land-git.sh`: "CONFLICTS rebuild merge … with main …
 * first and the PR head second"). This script reads the merge in `main@origin..<tip>`, checks the head it names is its own
 * second parent, and copies the merge and the corrections above it with `jj duplicate` onto `main@origin` and that same
 * head: the copy keeps the merge's text and whatever the old merge itself held (a conflict resolved in it, a hand edit),
 * and the corrections come above it in order.
 *
 * A conflict with the base is never resolved by picking a side: it stops, naming the files and the change id of the copy
 * that holds it, for a person to resolve there and take the line on. Nothing is pushed, nothing is written to the
 * author's branch, and the old commits and their bookmarks are left as they were. It prints the new tip commit id, then
 * the push-and-enqueue command for it.
 */
const usage = 'usage: remerge.ts <tip commit id> [--repo <jj repo>]'

class RemergeUsage extends Schema.TaggedError<RemergeUsage>()('RemergeUsage', {
  message: Schema.String,
  hint: Schema.String,
}) {}

class RemergeRefused extends Schema.TaggedError<RemergeRefused>()('RemergeRefused', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** The one mark a pull request line's text must carry: `Pull-Request: #<number> at <40 hex head>`. */
const markLine = /^\s*Pull-Request:\s*(.*?)\s*$/iu
const atMark = /^#([1-9]\d*)\s+at\s+([0-9a-fA-F]{40})$/u

const short = (commit: string) => (commit.length > 12 ? commit.slice(0, 12) : commit)

const program = Effect.gen(function* () {
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const args = yield* (yield* Stdio.Stdio).args
  const flags = new Map<string, string>()
  const positional: Array<string> = []
  for (let index = 0; index < args.length; index++) {
    const arg = args[index] ?? ''
    if (!arg.startsWith('--')) {
      positional.push(arg)
      continue
    }
    if (arg !== '--repo') return yield* new RemergeUsage({ message: `unknown argument ${arg}`, hint: usage })
    const value = args[index + 1]
    if (value === undefined) return yield* new RemergeUsage({ message: `bad argument ${arg}`, hint: usage })
    flags.set(arg, value)
    index += 1
  }
  const tipInput = positional[0]
  if (tipInput === undefined) return yield* new RemergeUsage({ message: 'missing the tip commit id', hint: usage })
  if (positional.length > 1) return yield* new RemergeUsage({ message: `more than one tip: ${positional.join(' ')}`, hint: usage })
  const repo = path.resolve(flags.get('--repo') ?? '.')
  const run = (command: string, argv: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(ChildProcess.make(command, [...argv], { cwd: repo, stdin: 'ignore', extendEnv: true }))
      const [out, err, code] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr)), handle.exitCode],
        { concurrency: 'unbounded' },
      )

      return { ok: code === 0, out: out.trim(), err: err.trim() }
    }).pipe(Effect.scoped)
  const jj = (...argv: ReadonlyArray<string>) => run('jj', ['--no-pager', '--color=never', '-R', repo, ...argv])
  const jjr = (...argv: ReadonlyArray<string>) => jj('--ignore-working-copy', ...argv)
  const lines = (text: string) =>
    text
      .split('\n')
      .map(line => line.trim())
      .filter(line => line !== '')
  const refuse = (message: string, hint: string) => new RemergeRefused({ message, hint })

  // The tip: the merge, or a correction above it.
  const tipRead = yield* jjr('log', '-r', tipInput, '--no-graph', '-T', 'commit_id')
  const [tip = ''] = lines(tipRead.out)
  if (!tipRead.ok || tip === '')
    return yield* refuse(`no revision ${tipInput} in ${repo}`, 'Name the tip by its commit id: jj log -r <bookmark> --no-graph -T commit_id.')

  const baseRead = yield* jjr('log', '-r', 'main@origin', '--no-graph', '-T', 'commit_id')
  if (!baseRead.ok || lines(baseRead.out).length === 0)
    return yield* refuse(`no main@origin in ${repo}`, 'Run `jj git fetch`, or name a repository whose origin has a main branch.')

  // Exactly one merge on the line: two means two pull requests, or a merge inside a correction.
  const found = yield* jjr('log', '-r', `merges() & (main@origin..${tip})`, '--limit', '3', '--no-graph', '-T', 'commit_id ++ "\n"')
  if (!found.ok) return yield* refuse(`cannot read the history of ${short(tip)}: ${found.err}`, 'Run `jj git fetch`, then check main@origin and the tip.')
  const [merge = '', ...others] = lines(found.out)
  if (merge === '')
    return yield* refuse(`no merge in main@origin..${short(tip)}`, `Name the tip of a pull request line: its merge, or a correction above that merge.`)
  if (others.length > 0)
    return yield* refuse(
      `${String(others.length + 1)} merges in main@origin..${short(tip)}: ${[merge, ...others].map(short).join(', ')}`,
      'One line holds one pull request merge. Split the line, then run this again.',
    )

  const parentsRead = yield* jjr('log', '-r', merge, '--no-graph', '-T', 'parents.map(|p| p.commit_id() ++ "\n")')
  const parents = lines(parentsRead.out)
  const [first = '', head = ''] = parents
  if (parents.length !== 2)
    return yield* refuse(
      `merge ${short(merge)} has ${String(parents.length)} parents, not two`,
      "A pull request merge has main first and the pull request's own head second: remake it by hand.",
    )

  const sequence = yield* jjr('log', '-r', `${merge} & ::${tip}`, '--no-graph', '-T', 'commit_id')
  if (lines(sequence.out).length === 0)
    return yield* refuse(
      `${short(tip)} is not ${short(merge)} or above it`,
      'Name the tip of the line the merge is on: the merge itself, or a commit above it.',
    )

  const description = (yield* jjr('log', '-r', merge, '--no-graph', '-T', 'description')).out
  const marks: Array<{ readonly number: string; readonly head: string }> = []
  let unreadable = ''
  for (const raw of description.split('\n')) {
    const line = raw.replace(/\r$/u, '')
    const matched = markLine.exec(line)
    if (matched === null) continue
    const at = atMark.exec((matched[1] ?? '').trim())
    if (at === null) {
      unreadable = line.trim()
      continue
    }
    marks.push({ number: at[1] ?? '', head: (at[2] ?? '').toLowerCase() })
  }
  if (unreadable !== '')
    return yield* refuse(
      `the line \`${unreadable}\` in merge ${short(merge)} cannot be read`,
      'Write `Pull-Request: #<number> at <40 hex head>`, or make the merge by hand.',
    )
  if (marks.length === 0)
    return yield* refuse(
      `merge ${short(merge)} has no \`Pull-Request: #<number> at <head>\` line`,
      'Add the line its text must carry, or make the merge by hand: this command only remakes a pull request taken whole.',
    )
  const elsewhere = marks.find(mark => mark.head !== head)
  if (elsewhere !== undefined)
    return yield* refuse(
      `merge ${short(merge)} says pull request #${elsewhere.number} at ${short(elsewhere.head)}, but its second parent is ${short(head)}`,
      "Check the line you took: the merge must carry the pull request's own head as its second parent.",
    )

  // The newest main: a merge made on a stale main@origin is what the lander refuses.
  const fetched = yield* jj('git', 'fetch')
  if (!fetched.ok) return yield* refuse(`cannot fetch origin: ${fetched.err}`, `Fetch by hand in ${repo} (jj git fetch), then run this again.`)
  const baseAfterRead = yield* jjr('log', '-r', 'main@origin', '--no-graph', '-T', 'commit_id')
  if (lines(baseAfterRead.out).length === 0) return yield* refuse('main@origin is gone after the fetch', `Fetch by hand in ${repo}, then run this again.`)
  const onMain = yield* jjr('log', '-r', `${first} & ::main@origin`, '--no-graph', '-T', 'commit_id')
  if (lines(onMain.out).length === 0)
    return yield* refuse(
      `the first parent ${short(first)} of merge ${short(merge)} is not on main@origin`,
      'Main was rewritten under this line: make the merge by hand.',
    )

  // The merge and the corrections above it, copied onto the newest main and the same head: the copy keeps what the old
  // merge itself held (a conflict resolved there, a hand edit), and the old commits and their bookmark stay as they were.
  const duplicated = yield* jj('duplicate', `${merge}::${tip}`, '--onto', 'main@origin', '--onto', head)
  if (!duplicated.ok)
    return yield* refuse(
      `cannot copy the line onto main@origin: ${duplicated.err}`,
      `Copy it by hand: jj duplicate '${short(merge)}::${short(tip)}' --onto main@origin --onto ${short(head)}.`,
    )
  // jj says `Duplicated <old> as <change> <new> <title>` for each commit, the merge first.
  const copies: Array<{ readonly old: string; readonly commit: string }> = []
  for (const row of lines(`${duplicated.out}\n${duplicated.err}`)) {
    const matched = /^Duplicated ([0-9a-f]+) as \S+ ([0-9a-f]+)/u.exec(row)
    if (matched === null) continue
    const full = lines((yield* jjr('log', '-r', matched[2] ?? '', '--no-graph', '-T', 'commit_id')).out)[0]
    if (full !== undefined) copies.push({ old: matched[1] ?? '', commit: full })
  }
  const copyOf = (commit: string) => copies.find(copy => copy.old !== '' && commit.startsWith(copy.old))?.commit
  const newMerge = copyOf(merge)
  const newTip = copyOf(tip)
  if (newMerge === undefined || newTip === undefined)
    return yield* refuse(
      `cannot read the copies jj just made: ${duplicated.err || duplicated.out}`,
      `Read them by hand: jj log -r 'main@origin:: & ${short(head)}::' -T commit_id.`,
    )

  const conflicted = (revset: string) =>
    Effect.gen(function* () {
      const read = yield* jjr('log', '-r', `(${revset}) & conflicts()`, '--reversed', '--no-graph', '-T', 'commit_id ++ " " ++ change_id.short() ++ "\n"')
      const out: Array<{ readonly commit: string; readonly change: string; readonly files: ReadonlyArray<string> }> = []
      for (const row of lines(read.out)) {
        const [commit, change] = row.split(' ')
        if (commit === undefined || change === undefined) continue
        const listing = yield* jjr('resolve', '--list', '-r', commit)
        const files = lines(listing.out)
          .map(line => (line.split(/\s{2,}/u)[0] ?? line).trim())
          .filter(file => file !== '')
        out.push({ commit, change, files })
      }

      return out
    })

  // A conflict with the base is stopped on, never resolved by picking a side; the copies stay for a person to finish.
  const conflict = (yield* conflicted(`${newMerge}::${newTip}`))[0]
  if (conflict !== undefined)
    return yield* refuse(
      `CONFLICTS ${conflict.files.length === 0 ? 'in the whole tree' : conflict.files.join(', ')} in ${conflict.commit === newMerge ? 'the new merge' : `the correction above the new merge ${short(newMerge)},`} ${conflict.change}`,
      `Resolve it in ${conflict.change} and take that line on from ${short(newTip)}: jj new ${conflict.change}, resolve, jj squash. No second run: this command never picks a side.`,
    )

  yield* jj('new', newTip)
  yield* Console.log(newTip)
  yield* Console.log('jj git push -b <bookmark> && bash "$NOTRECODE_FLEET_DIR/landq.sh" enqueue <bookmark>')
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
