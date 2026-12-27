import { processState } from '@notrecode/kernel/process-state'
import { shellWord } from '@notrecode/runtime-contracts/notre-command'
import { Config, Effect, Semaphore, Stream } from 'effect'
import { ChildProcess, type ChildProcessSpawner } from 'effect/process'
import { JjCommandFailed } from './command-errors.ts'
import type { Jj } from './jj.ts'

// Puts an APFS clone of another checkout's copy at each path whose bytes match JJ's Git blob, before JJ writes any file: JJ
// leaves a file it finds alone, writes the others, and reads the found ones once at its next snapshot. A clone is checked
// aside and moved in place, so a helper that stops halfway leaves no unchecked file. The checkouts are only read, and tried
// in order for every file: one may be edited, updated or removed meanwhile. A file that fails every check is JJ's.
// Serial clones wait on filesystem metadata, not CPU: threads overlap them.
const cloneFiles = String.raw`import ctypes, hashlib, os, stat, sys, tempfile, threading
from concurrent.futures import ThreadPoolExecutor
*sources, target = map(os.path.realpath, sys.argv[1:])
libc = ctypes.CDLL(None)
umask = os.umask(0)
os.umask(umask)
fields = iter(sys.stdin.buffer.read().split(b'\0'))
records = [
    record for record in zip(fields, fields, fields)
    if not any(part.lower() in (b'', b'.', b'..', b'.jj', b'.git') for part in record[0].split(b'/'))
]
def place(path, oid, mode, staging):
    for source in sources:
        size = clone(source, path, oid, mode, staging)
        if size is not None:
            return size
def clone(source, path, oid, mode, staging):
    candidate = os.path.join(staging, str(threading.get_ident()))
    try:
        fd = os.open(os.path.join(source, os.fsdecode(path)), os.O_RDONLY | os.O_NONBLOCK | getattr(os, 'O_NOFOLLOW_ANY', 0x20000000))
        with os.fdopen(fd, 'rb') as original:
            if not stat.S_ISREG(os.fstat(original.fileno()).st_mode):
                return
            # AT_FDCWD with CLONE_NOOWNERCOPY. The open descriptor pins a regular file even during a rename.
            if libc.fclonefileat(original.fileno(), -2, os.fsencode(candidate), 2) != 0:
                return
        attrs = ctypes.create_string_buffer(256)
        length = libc.listxattr(os.fsencode(candidate), attrs, len(attrs), 0)
        if length < 0 or attrs.raw[:length] not in (b'', b'com.apple.provenance\0'):
            return
        with open(candidate, 'rb') as copied:
            size = os.fstat(copied.fileno()).st_size
            digest = hashlib.new('sha256' if len(oid) == 64 else 'sha1', b'blob %d\0' % size)
            while chunk := copied.read(1048576):
                digest.update(chunk)
        if digest.hexdigest().encode() != oid:
            return
        os.chmod(candidate, (0o777 if mode == b'x' else 0o666) & ~umask)
        os.utime(candidate)
        os.rename(candidate, os.path.join(target, os.fsdecode(path)))
        return size
    except OSError:
        pass
    finally:
        if os.path.lexists(candidate):
            os.unlink(candidate)
for folder in sorted({os.path.dirname(path) for path, _, _ in records}):
    os.makedirs(os.path.join(target, os.fsdecode(folder)), exist_ok=True)
with tempfile.TemporaryDirectory(dir=os.path.join(target, '.jj')) as staging:
    with ThreadPoolExecutor(8) as pool:
        placed = [pool.submit(place, *record, staging) for record in records]
    cloned = [size for size in (each.result() for each in placed) if size is not None]
    print(len(records), len(cloned), sum(cloned))`

const manifest = String.raw`if(file_type == "file", path ++ "\0" ++ normal_value.object_id() ++ "\0" ++ if(executable, "x", "-") ++ "\0")`
const cloneEnabled = Config.Boolean('NOTRECODE_WORKSPACE_CLONES').pipe(
  Config.withDefault(true),
  Effect.orElseSucceed(() => false),
)

/** How many other checkouts are tried for a file before the project's own copy. */
const maxCloneSources = 3

/**
 * The folders to clone from, best first: the repository's checkouts without a change of their own, those on the newest
 * commit of the wanted history first, and the project last. A project's own checkout can be days old, and every file that
 * changed since then would cost its full size again. History decides which commit is the newest: git keeps times to the
 * second, and a landed batch shares one. Among checkouts of one commit the oldest leads: a newer one may still be getting
 * its files.
 */
export const cloneSources = Effect.fn('workspace clone sources')(function* (jj: Jj, input: { readonly project: string; readonly revision: string }) {
  const bases = `::(${input.revision}) & parents(working_copies())`
  const unchanged = `empty() & ~merges() & children(latest(${bases}, 8) | heads(${bases}))`
  const newest = `children(heads(${bases}))`
  const seconds = 'committer().timestamp().format("%s")'
  const template = String.raw`if(target.contained_in(${JSON.stringify(unchanged)}), if(target.contained_in(${JSON.stringify(newest)}), "1", "0") ++ "\t" ++ target.parents().map(|c| c.${seconds}).join("") ++ "\t" ++ target.${seconds} ++ "\t" ++ root ++ "\0")`
  const listed = yield* jj.raw(['workspace', 'list', '-T', template], { cwd: input.project, ignoreWorkingCopy: true }).pipe(Effect.orElseSucceed(() => ''))
  const nearest = listed
    .split('\0')
    .flatMap(line => {
      const [first, base, since, ...root] = line.split('\t')
      const folder = root.join('\t')

      return folder.startsWith('/') ? [{ first: Number(first), base: Number(base), since: Number(since), folder }] : []
    })
    .toSorted((left, right) => right.first - left.first || right.base - left.base || left.since - right.since)
    .map(({ folder }) => folder)

  return [...nearest.slice(0, maxCloneSources), input.project]
})

/** Whether the project checks out every file. An unreadable answer counts as no: jj then copies the project's own patterns. */
export const checksOutWholeTree = (jj: Jj, project: string) =>
  jj.text(['sparse', 'list'], { cwd: project, ignoreWorkingCopy: true }).pipe(
    Effect.map(patterns => patterns === '.'),
    Effect.orElseSucceed(() => false),
  )

const addLocks = processState({ key: '@notrecode/workspace/checkout#addLocks', make: () => new Map<string, Semaphore.Semaphore>() })

/**
 * One `jj workspace add` at a time per repository. Without a `packed-refs` file, one that deletes a ref while another holds
 * `packed-refs.lock` fails with "Could not delete empty packed refs" (jj 0.48; fixed in GitoxideLabs/gitoxide#3406, not yet
 * released). It leaves a folder and a git worktree entry behind, so running it again fails too. Every workspace of a
 * repository names the same git folder.
 */
const oneAddAtATime = Effect.fn('workspace add lock')(function* (jj: Jj, project: string) {
  const repository = yield* jj.text(['git', 'root'], { cwd: project, ignoreWorkingCopy: true }).pipe(Effect.orElseSucceed(() => project))
  const known = addLocks.get(repository)
  if (known !== undefined) return known
  const made = Semaphore.makeUnsafe(1)
  addLocks.set(repository, made)

  return made
})

/**
 * Git locks its record of a worktree while it makes the folder. An add killed there leaves the record, and git then refuses
 * that folder. Nothing here removes it: a lock can be someone's own, or a git that still runs. The hint has the command.
 */
const explainLeftRecord = (project: string) => (error: JjCommandFailed) => {
  const found = /'(?<folder>[^\n]+)' is a missing but (?<state>locked|already registered) worktree/u.exec(error.stderr)?.groups
  if (found?.folder === undefined) return error
  const git = `git -C ${shellWord(project)} worktree`
  const clear = `\`${git} remove --force --force ${shellWord(found.folder)}\``

  return new JjCommandFailed({
    ...error,
    message: `Git still has a ${found.state === 'locked' ? 'locked ' : ''}record of the folder ${found.folder}, which holds no checkout.`,
    hint:
      found.state === 'locked'
        ? `A creation that was killed leaves such a record. \`${git} list --porcelain\` shows why it is locked: if it says "initializing" and no creation is running, clear this one record with ${clear}, then create the workspace again.`
        : `Clear this one record with ${clear}, then create the workspace again.`,
  })
}

/**
 * Registers a workspace, then writes its files. In a repository shared with git, `jj workspace add` holds one lock for the
 * whole repository until the last file is written, and every other `jj` that records a working copy waits: 38 s in this
 * repository (2026-12-24). `jj sparse reset` writes the same files under the new workspace's own lock.
 * A project with a sparse checkout (`full` false) passes its patterns on, so jj writes its few files itself. `fill` runs in
 * between and may put files there that jj then keeps.
 */
export const addWorkspace = Effect.fn('workspace add')(function* (
  jj: Jj,
  input: { readonly project: string; readonly directory: string; readonly name: string; readonly revision: string; readonly full: boolean },
  fill: Effect.Effect<void> = Effect.void,
) {
  const add = ['workspace', 'add', input.directory, '--name', input.name, '-r', input.revision]
  const lock = yield* oneAddAtATime(jj, input.project)
  const added = yield* jj
    .text(input.full ? [...add, '--sparse-patterns', 'empty'] : add, { cwd: input.project })
    .pipe(lock.withPermit, Effect.mapError(explainLeftRecord(input.project)))
  if (!input.full) return added
  yield* fill
  yield* jj.text(['sparse', 'reset'], { cwd: input.directory })

  return added
})

export const checkout = Effect.fn('workspace checkout')(function* (input: {
  readonly jj: Jj
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  readonly project: string
  readonly directory: string
  readonly name: string
  readonly revision: string
}) {
  const { jj, spawner, project, directory, name, revision } = input
  const full = yield* checksOutWholeTree(jj, project)
  const cloned =
    full &&
    (yield* cloneEnabled) &&
    (yield* spawner.string(ChildProcess.make('/usr/bin/uname', ['-s'], { stdin: 'ignore' })).pipe(Effect.orElseSucceed(() => ''))).trim() === 'Darwin'
  if (!cloned) return yield* addWorkspace(jj, { project, directory, name, revision, full })
  // Chosen before the workspace exists, so it never names itself.
  const sources = yield* cloneSources(jj, { project, revision })
  const clones = Effect.gen(function* () {
    // The new workspace's own revision: `revision` may name another commit by now (`@` of a project someone edits).
    const files = yield* jj
      .raw(['file', 'list', '-r', '@', '-T', manifest], { cwd: directory, ignoreWorkingCopy: true, maxOutputBytes: 16 * 1024 * 1024 })
      .pipe(Effect.orElseSucceed(() => ''))
    if (files === '' || !files.endsWith('\0')) return

    const output = yield* spawner.string(
      ChildProcess.make('python3', ['-I', '-c', cloneFiles, ...sources, directory], {
        stdin: Stream.make(new TextEncoder().encode(files)),
        stderr: 'ignore',
      }),
    )
    const [compared = 0, shared = 0, bytes = 0] = output.trim().split(' ').map(Number)
    yield* Effect.annotateCurrentSpan({
      filesCompared: compared,
      filesCloned: shared,
      filesLeft: compared - shared,
      clonedMb: Math.round(bytes / 1e5) / 10,
    })
  }).pipe(Effect.withSpan('workspace clone files', { attributes: { workspace: name, sources: sources.length } }), Effect.ignore)

  return yield* addWorkspace(jj, { project, directory, name, revision, full }, clones)
})
