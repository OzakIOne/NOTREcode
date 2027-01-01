import { type Context, Deferred, Effect, Exit, type PlatformError, Result, Schema, Semaphore } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import type { LandingQueueUnavailable } from './contracts.ts'
import { heldByMain } from './landed-elsewhere.ts'
import { run } from './checkout-git.ts'
import { gitDirOf } from './mergeability.ts'

/**
 * Where each of the first $1 commits is: `main <commit>`, or `line <name>` for each of the open lines (the other
 * arguments) that hold it together. The titles of main and of a line are read once for all of them. `done` closes a
 * commit that was judged to the end, so a run cut half-way keeps the ones before it.
 */
const placeScript = `${heldByMain}
count=$1; shift
commits=("\${@:1:$count}"); shift "$count"
open=("$@")
known=()
place() {
  local commit=$1 title left found l ref there next lines= at=0
  echo "change $commit"
  title=$(git log -1 --format=%s "$commit") || return
  echo "title $title"
  left=$(missing "$main" "$commit" "$titles") || return
  if merged "$commit" || [ -z "$left" ]; then
    if git merge-base --is-ancestor "$commit" "$main"; then echo "main $commit"; echo "done"; return; fi
    found=$(git log -n 5000 --format='%H %s' "$main" | title="$title" awk '!done && substr($0, 42) == ENVIRON["title"] { print $1; done = 1 }')
    echo "main \${found:-$(git rev-parse "$main")}"; echo "done"; return
  fi
  for l in "\${open[@]}"; do
    at=$((at + 1))
    ref="refs/remotes/origin/$l"
    git rev-parse -q --verify "$ref" >/dev/null || continue
    [ -n "\${known[$at]}" ] || known[$at]=$(titles_of "$ref")
    there=$(missing "$ref" "$commit" "\${known[$at]}") || continue
    next=$(printf '%s\\n' "$left" | while read -r c; do printf '%s\\n' "$there" | grep -qx "$c" && echo "$c"; done)
    [ "$next" = "$left" ] && continue
    lines="$lines $l"; left=$next
    [ -z "$left" ] && break
  done
  [ -z "$left" ] && for l in $lines; do echo "line $l"; done
  echo "done"
}
for commit in "\${commits[@]}"; do place "$commit"; done
exit 0`

/** git or jj answered no in the queue's checkout, so where a change stands is unknown. */
class CheckoutUnread extends Schema.TaggedError<CheckoutUnread>()('CheckoutUnread', { message: Schema.String, hint: Schema.String }) {
  static readonly of = (input: { readonly stderr: string; readonly repo: string }) =>
    new CheckoutUnread({ message: input.stderr.trim(), hint: `Check that \`git\` and \`jj\` answer in ${input.repo}, then retry.` })
}

/** Where one change stands: on main, in the open lines that hold it together, or in neither. */
interface ChangePlace {
  readonly commit: string
  readonly title: string
  /** The commit of main that holds it (main's tip when only its content matches). */
  readonly main: string | null
  readonly lines: ReadonlyArray<string>
}

type Spawner = Context.Service.Shape<typeof ChildProcessSpawner.ChildProcessSpawner>

/** The first of `names` this checkout knows: a branch of origin or of this checkout, a commit, or a change id. */
const commitOf = Effect.fn('fleet change commit')(function* (input: {
  readonly spawner: Spawner
  readonly repo: string
  readonly gitDir: string
  readonly names: ReadonlyArray<string>
  /** The commit of every branch the listing found, by its full ref name. */
  readonly refs: ReadonlyMap<string, string>
}) {
  const jj = Effect.fn('fleet change revision')(function* (name: string) {
    const ran = yield* run({
      spawner: input.spawner,
      command: 'jj',
      args: [
        '--no-pager',
        '--color=never',
        'log',
        '--ignore-working-copy',
        '--no-graph',
        '-n',
        '1',
        '-r',
        `present(${JSON.stringify(name)})`,
        '-T',
        'commit_id',
      ],
      cwd: input.repo,
    }).pipe(Effect.catchTag('OutputCut', error => CheckoutUnread.of({ stderr: error.message, repo: input.repo })))
    if (ran.exitCode !== 0) return yield* CheckoutUnread.of({ stderr: ran.stderr, repo: input.repo })

    return ran.stdout.trim() === '' ? null : ran.stdout.trim()
  })
  const left: Array<string> = []
  // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- the first name that answers wins
  for (const name of input.names) {
    const branch = input.refs.get(`refs/remotes/origin/${name}`) ?? input.refs.get(`refs/heads/${name}`)
    if (branch !== undefined) return branch
    if (/^[0-9a-f]{7,40}$/u.test(name)) {
      const ran = yield* run({
        spawner: input.spawner,
        command: 'git',
        args: ['--git-dir', input.gitDir, 'rev-parse', '-q', '--verify', `${name}^{commit}`],
      }).pipe(Effect.catchTag('OutputCut', error => CheckoutUnread.of({ stderr: error.message, repo: input.gitDir })))
      if (ran.exitCode === 0) return ran.stdout.trim()
    }
    // A change id follows its rewrites, so it is asked before the commit it had when the wait was armed.
    if (/^[k-z]{8,32}$/u.test(name)) {
      const commit = yield* jj(name)
      if (commit !== null) return commit
    } else left.push(name)
  }
  // jj costs the most, and a branch that is gone is the usual case: only when nothing else names the change.
  for (const name of left) {
    const commit = yield* jj(name)
    if (commit !== null) return commit
  }

  return null
})

interface PlaceRequest {
  readonly repo: string
  /** The branch of origin the queue lands on. */
  readonly base: string
  readonly names: ReadonlyArray<string>
  readonly open: ReadonlyArray<string>
}

interface PlaceAsk {
  readonly request: PlaceRequest
  readonly answer: Deferred.Deferred<ChangePlace | null, CheckoutUnread | LandingQueueUnavailable | PlatformError.PlatformError>
}

const placesIn = (stdout: string) => {
  const places: Array<ChangePlace> = []
  let next: { commit: string; title: string; main: string | null; lines: Array<string> } | undefined
  for (const line of stdout.split('\n')) {
    const [word = ''] = line.split(' ', 1)
    const rest = line.slice(word.length + 1)
    if (word === 'change') next = { commit: rest, title: '', main: null, lines: [] }
    else if (next === undefined) continue
    else if (word === 'title') next.title = rest
    else if (word === 'main') next.main = rest
    else if (word === 'line') next.lines.push(rest)
    else if (word === 'done') places.push(next)
  }

  return places
}

/**
 * Follows changes past the name they were announced under: the lead lands one in a regrouped or renamed line, and its
 * author still waits for the old name. The first of `names` the checkout knows is the change; null when it knows none.
 *
 * Every wait asks at the same moment, when a line settles: 37 runs in the 11 minutes after a restart on 2026-12-24,
 * the slowest cut at its 60 s limit. So one look runs at a time, and what is asked meanwhile shares the one after it:
 * an answer never comes from a look that started before the question. A change is judged again only once the base or
 * an open line moved.
 */
export const makePlaceReader = (spawner: Spawner) => {
  const turn = Semaphore.makeUnsafe(1)
  const waiting: Array<PlaceAsk> = []
  let judged: { readonly refs: string; readonly places: Map<string, ChangePlace> } | undefined

  const look = Effect.fn('fleet change places')(function* (asks: ReadonlyArray<PlaceAsk>, { repo, base, open }: PlaceRequest) {
    const gitDir = yield* gitDirOf({ spawner, repo })
    const names = [...new Set(asks.flatMap(ask => ask.request.names))]
    const lines = [base, ...open].map(name => `refs/remotes/origin/${name}`)
    const listed = yield* run({
      spawner,
      command: 'git',
      args: [
        '--git-dir',
        gitDir,
        'for-each-ref',
        '--format=%(objectname) %(refname)',
        ...lines,
        ...names.flatMap(name => [`refs/remotes/origin/${name}`, `refs/heads/${name}`]),
      ],
    }).pipe(Effect.catchTag('OutputCut', error => CheckoutUnread.of({ stderr: error.message, repo })))
    if (listed.exitCode !== 0) return yield* CheckoutUnread.of({ stderr: listed.stderr, repo })
    const refs = new Map(listed.stdout.split('\n').map(line => [line.slice(line.indexOf(' ') + 1), line.slice(0, line.indexOf(' '))] as const))
    const at = [gitDir, ...lines.map(ref => `${ref} ${refs.get(ref) ?? ''}`)].join('\n')
    if (judged?.refs !== at) judged = { refs: at, places: new Map() }
    const { places } = judged
    const commits = yield* Effect.forEach(asks, ask => commitOf({ spawner, repo, gitDir, names: ask.request.names, refs }).pipe(Effect.result))
    const unjudged = [...new Set(commits.flatMap(found => (Result.isSuccess(found) && found.success !== null ? [found.success] : [])))].filter(
      commit => !places.has(commit),
    )
    if (unjudged.length > 0) {
      const ran = yield* run({ spawner, command: 'bash', args: ['-c', placeScript, 'bash', gitDir, base, String(unjudged.length), ...unjudged, ...open] }).pipe(
        Effect.catchTag('OutputCut', error => CheckoutUnread.of({ stderr: error.message, repo })),
      )
      for (const place of placesIn(ran.stdout)) places.set(place.commit, place)
    }
    for (const [index, ask] of asks.entries()) {
      const found = commits[index]
      if (found === undefined) continue
      if (Result.isFailure(found)) yield* Deferred.fail(ask.answer, found.failure)
      else if (found.success === null) yield* Deferred.succeed(ask.answer, null)
      else {
        const place = places.get(found.success)
        yield* place === undefined
          ? Deferred.fail(ask.answer, CheckoutUnread.of({ stderr: `git did not finish judging ${found.success}`, repo }))
          : Deferred.succeed(ask.answer, place)
      }
    }
  })

  const next = Effect.suspend(() => {
    const asks = waiting.splice(0)
    const newest = asks.at(-1)
    if (newest === undefined) return Effect.void

    return look(asks, newest.request).pipe(
      Effect.catch(error => Effect.forEach(asks, ask => Deferred.fail(ask.answer, error), { discard: true })),
      // A defect or an interruption leaves nobody waiting for an answer that will not come.
      Effect.onExit(exit => (Exit.isFailure(exit) ? Effect.forEach(asks, ask => Deferred.failCause(ask.answer, exit.cause), { discard: true }) : Effect.void)),
    )
  })

  return Effect.fn('fleet change place')(function* (request: PlaceRequest) {
    const answer = yield* Deferred.make<ChangePlace | null, CheckoutUnread | LandingQueueUnavailable | PlatformError.PlatformError>()
    waiting.push({ request, answer })
    // Detached: the look serves every wait that joined it, so it outlives the one that started it.
    if (waiting.length === 1) yield* Effect.forkDetach(turn.withPermits(1)(next))

    return yield* Deferred.await(answer)
  })
}
