import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Path, Schema, Stdio } from 'effect'
import { WorkstreamCheck } from '../../plugins/workstream/src/check.ts'
import { WorkstreamRepo } from '../../plugins/workstream/src/repo.ts'

/**
 * `node --run plans:check`: every work file under `plans/` (front matter `work: workstream | phase | plan`) decodes
 * through its Schema, every id is unique, every `workstream:` and `phases:` reference names a file of that kind, and
 * every revision this change would land (`trunk()..@`) names only ids a work file holds. The rules are
 * `WorkstreamCheck.run`, the same the `workstream.check` operation applies. A pending revision with no `Changelog:`
 * line is a warning: printed, never failing (WH29). `--revset <revset>` reads other revisions than `trunk()..@`: the
 * landing line (`tooling/land-line`) passes `main@origin..<tip>`.
 */
class PlansCheckFailed extends Schema.TaggedError<PlansCheckFailed>()('PlansCheckFailed', { message: Schema.String, hint: Schema.String }) {}

const program = Effect.gen(function* () {
  const path = yield* Path.Path
  const root = path.resolve(import.meta.dirname, '../..')
  const files = yield* WorkstreamRepo.workingFiles({ root, roots: ['plans'] })
  // A git checkout (the fleet lander's worktree) has no change graph to read: the files are still checked, and the
  // trailers are checked where the change is written, in the jj workspace.
  const fs = yield* FileSystem.FileSystem
  const inJj = yield* fs.exists(path.join(root, '.jj'))
  const args = yield* (yield* Stdio.Stdio).args
  const flag = args.indexOf('--revset')
  const revset = flag === -1 ? 'trunk()..@' : (args[flag + 1] ?? 'trunk()..@')
  const revisions = inJj ? yield* WorkstreamRepo.pending({ root, revset }) : []
  if (!inJj) yield* Console.log('plans: not a jj repository, pending revisions not read.')
  const proven = inJj ? yield* WorkstreamRepo.ancestors({ root, revisions: WorkstreamCheck.landedRevs(files) }) : undefined
  const issues = proven === undefined ? WorkstreamCheck.run({ files, revisions }) : WorkstreamCheck.run({ files, revisions, proven })
  const errors = issues.filter(issue => issue.severity === 'error')
  for (const issue of issues) yield* Console.error(`${issue.path}:${String(issue.line)} ${issue.severity} ${issue.rule}: ${issue.message}`)
  if (errors.length === 0)
    return yield* Console.log(
      `plans: ${String(files.length)} markdown files, ${String(revisions.length)} pending revisions, no workstream error${issues.length === 0 ? '' : ` (${String(issues.length)} warning(s) above)`}.`,
    )
  return yield* new PlansCheckFailed({
    message: `${String(errors.length)} workstream error(s) in plans/ or the pending revisions.`,
    hint: 'Fix each line above: the front matter keys and ids plans/work/work-hierarchy.md §3 lists, one id per node, references to existing workstream and phase files, and trailers naming ids a work file holds.',
  })
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
