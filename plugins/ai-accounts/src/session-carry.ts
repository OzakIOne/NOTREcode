import { Effect, type FileSystem, type Path } from 'effect'

interface CarryResult {
  readonly carried: boolean
  readonly detail: string
}

/**
 * Claude Code keeps a session as `<profile>/projects/<project>/<session>.jsonl`, beside a `<session>/` folder of subagent
 * transcripts and spilled tool results. The project folder is found by the session file rather than derived from the
 * workspace path, so a path Claude Code names its own way (`/tmp` read as `/private/tmp`) still matches.
 *
 * The copy keeps complete lines only (a CLI killed mid-write leaves half a record), lands through a rename with the
 * source's mode, and never touches the source: the original profile stays the rollback. A copy that already extends the
 * source (the session ran on in that profile) is kept, so carrying back never resumes a stale copy over the newer one.
 * The session's `todos/<session>-*.json` follow, so a resumed session keeps its plan. The id names files, so one that is
 * not a plain name is refused rather than read as a path.
 */
const carryClaude = Effect.fn('claude session carry')(function* (input: {
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly from: string
  readonly to: string
  readonly sessionId: string
}) {
  const fs = input.fs
  const path = input.path
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(input.sessionId) || input.sessionId.includes('..'))
    return { carried: false, detail: `the session id ${JSON.stringify(input.sessionId)} is not a plain file name` } satisfies CarryResult
  const fileName = `${input.sessionId}.jsonl`
  const projectsOf = (profile: string) => path.join(profile, 'projects')
  const projects = yield* fs.readDirectory(projectsOf(input.from)).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
  const found = yield* Effect.findFirst(projects, project =>
    fs.exists(path.join(projectsOf(input.from), project, fileName)).pipe(Effect.orElseSucceed(() => false)),
  )
  if (found._tag === 'None') return { carried: false, detail: `no session ${input.sessionId} in ${projectsOf(input.from)}` } satisfies CarryResult
  const project = found.value
  const source = path.join(projectsOf(input.from), project, fileName)
  const targetDirectory = path.join(projectsOf(input.to), project)
  const target = path.join(targetDirectory, fileName)
  const content = yield* fs.readFileString(source)
  const complete = content.slice(0, content.lastIndexOf('\n') + 1)
  if (complete.length === 0) return { carried: false, detail: `${source} holds no complete record` } satisfies CarryResult
  const existing = yield* fs.readFileString(target).pipe(Effect.option)
  if (existing._tag === 'Some' && existing.value.startsWith(complete))
    return { carried: true, detail: `${target} already holds the session and what followed it` } satisfies CarryResult
  yield* fs.makeDirectory(targetDirectory, { recursive: true })
  const staging = `${target}.carry-${globalThis.crypto.randomUUID()}`
  yield* fs.writeFileString(staging, complete, { mode: (yield* fs.stat(source)).mode & 0o777 })
  yield* fs.rename(staging, target)
  // The session file alone resumes the session: its side folder and plan files are extras whose failure is reported, not
  // a reason to start blank.
  const extras = Effect.gen(function* () {
    const sideFolder = path.join(projectsOf(input.from), project, input.sessionId)
    if (yield* fs.exists(sideFolder)) yield* fs.copy(sideFolder, path.join(targetDirectory, input.sessionId), { overwrite: true })
    const todos = path.join(input.from, 'todos')
    const plans = (yield* fs.readDirectory(todos).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))).filter(name =>
      name.startsWith(`${input.sessionId}-`),
    )
    if (plans.length > 0) yield* fs.makeDirectory(path.join(input.to, 'todos'), { recursive: true })
    yield* Effect.forEach(plans, name => fs.copyFile(path.join(todos, name), path.join(input.to, 'todos', name)), { discard: true })
  })
  const extrasFailed = yield* extras.pipe(
    Effect.as(null),
    Effect.catch(error => Effect.succeed(error.message)),
  )
  return {
    carried: true,
    detail: extrasFailed === null ? `copied ${source} to ${target}` : `copied ${source} to ${target}; its side files were not: ${extrasFailed}`,
  } satisfies CarryResult
})

export class SessionCarry {
  static readonly claude = carryClaude
}
