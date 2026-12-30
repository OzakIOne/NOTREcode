import { captureProcess } from '@notrecode/kernel/bounded-output'
import { Effect, type FileSystem } from 'effect'
import { ChildProcessSpawner } from 'effect/process'

interface Deps {
  readonly fs: FileSystem.FileSystem
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
}

/** Far above what a busy machine prints (1.3 MB for 670 processes): past it the list is cut and counts as not read. */
const listLimit = 64 * 1024 * 1024

/** `p<pid>` and `c<command>` once per process, then `f<kind>` and `n<path>` per open file, as `lsof -F pcfn` prints them. */
const parse = (output: string) => {
  const found: Array<{ readonly pid: string; readonly command: string; readonly kind: string; readonly path: string }> = []
  let pid = ''
  let command = ''
  let kind = ''
  for (const line of output.split('\n')) {
    const value = line.slice(1)
    if (line.startsWith('p')) {
      pid = value
      command = ''
    }
    if (line.startsWith('c')) command = value
    if (line.startsWith('f')) kind = value
    if (line.startsWith('n')) found.push({ pid, command, kind, path: value })
  }

  return found
}

/**
 * The processes that work in `folder` or below it, or hold a file open there, in the words a refusal shows: one line per
 * process. The system names a folder by its real path, so both names are compared. A list that cannot be read whole is
 * itself a holder: nobody can then tell whether something works there, and the folder stays. Files this server itself has
 * open do not count: its own reads of a folder would refuse the removal that reads it.
 */
const workingIn = Effect.fn('workspace folder processes')(function* (deps: Deps, folder: string) {
  const real = yield* deps.fs.realPath(folder).pipe(Effect.orElseSucceed(() => folder))
  const isInside = (file: string) => [folder, real].some(root => file === root || file.startsWith(`${root}/`))
  const unknown = (reason: string) => [`nobody can tell which processes work in it (${reason}; check that lsof is installed and works)`]

  return yield* captureProcess({ command: 'lsof', args: ['-nP', '-Fpcfn'], timeout: '30 seconds', maxBytes: listLimit }).pipe(
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, deps.spawner),
    Effect.map(listed => {
      if (listed.timedOut) return unknown('lsof did not answer in 30 seconds')
      if (listed.truncated) return unknown('lsof listed more than can be read')
      // 1 also means that some files could not be read, which is usual on Linux: whether this process is listed decides then.
      if (listed.exitCode === null || listed.exitCode > 1) return unknown(`lsof ended with ${listed.exitCode ?? 'a signal'}`)
      const files = parse(listed.stdout)
      if (files.length === 0) return unknown('lsof listed none')
      const own = String(process.pid)
      if (!files.some(file => file.pid === own)) return unknown('lsof did not list this server itself')
      const inside = files.filter(file => isInside(file.path) && (file.kind === 'cwd' || file.pid !== own))
      const holders = new Map(inside.map(file => [file.pid, file]))
      // The working folder says more than an open file, so it is written last.
      for (const file of inside) if (file.kind === 'cwd') holders.set(file.pid, file)

      return [...holders.values()].map(file =>
        file.kind === 'cwd' ? `${file.command} (process ${file.pid}) works in ${file.path}` : `${file.command} (process ${file.pid}) has ${file.path} open`,
      )
    }),
    Effect.catch(error => Effect.succeed(unknown(`lsof failed: ${error.message}`))),
  )
})

export class FolderProcesses {
  static readonly workingIn = workingIn
}
