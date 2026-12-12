import { ResourceIds } from '@maocode/federation/contracts'
import { type InvokeError, Kernel } from '@maocode/kernel'
import { threadsGet } from '@maocode/threads/contracts'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Effect, Option, Schema, Stream } from 'effect'
import { TeamFailure, type TeamResolution } from './contracts.ts'
import { threadTrailerKey } from './settings.ts'

/**
 * `mao thread-of <commit>` and `mao open <link>`: one thread id out of a commit or a link. A commit names its thread only
 * through the `Maocode-Thread` trailer the team plugin stamps; a link is the `mao://<owner key>/thread/<id>` id itself, or
 * a served UI URL that carries it. The answer says whether this installation holds the thread, a peer does, or nothing
 * matches — never a dead end: an unknown ref is a refusal with the recovery command.
 */

const failure = (reason: TeamFailure['reason'], message: string, hint: string) => new TeamFailure({ reason, message, hint })

const httpLink = /^https?:\/\//u
const trailerLine = /^Maocode-Thread:[ \t]*(.*)$/iu
/** One Git trailer: a token, a colon, then a space or a tab. Anything else in the block means it is prose. */
const trailerToken = /^[A-Za-z0-9][A-Za-z0-9-]*:[ \t]/u
/** A trailer's continuation line: indented, and not empty. */
const trailerContinuation = /^[ \t]+\S/u

interface CommandResult {
  readonly stdout: string
  readonly exitCode: number
}

/** A served UI link embeds the thread id; a percent-decoded segment may or may not be one, never a crash. */
const decodeSegment = (segment: string): string | undefined => {
  try {
    return decodeURIComponent(segment)
  } catch {
    return undefined
  }
}

export class Resolve {
  /** The canonical `mao://…/thread/…` id a ref names, when the ref is a link rather than a commit. */
  static readonly linkOf = (ref: string): Option.Option<string> => {
    const direct = ResourceIds.parse(ref)
    if (direct !== undefined) return Option.some(ResourceIds.of({ owner: direct.owner, thread: direct.thread }))
    if (!httpLink.test(ref)) return Option.none()
    const path = (ref.split(/[?#]/u)[0] ?? ref).replace(/\/+$/u, '')
    const segment = path.slice(path.lastIndexOf('/') + 1)
    const decoded = decodeSegment(segment)
    const parsed = decoded === undefined ? undefined : ResourceIds.parse(decoded)
    return parsed === undefined ? Option.none() : Option.some(ResourceIds.of({ owner: parsed.owner, thread: parsed.thread }))
  }

  /**
   * The `Maocode-Thread` trailer value in a commit description, read from the final trailer block only: a description
   * whose prose quotes the key resolves to nothing rather than to the thread it quotes. The block is the last
   * paragraph — there is none when the description is one paragraph, because that paragraph is then the subject — and
   * every line of it is a trailer or a continuation line. Git keeps the last trailer, and so does this.
   */
  static readonly trailerOf = (description: string): Option.Option<string> => {
    const lines = description.replaceAll('\r\n', '\n').split('\n')
    let last = lines.length - 1
    while (last >= 0 && (lines[last] ?? '').trim().length === 0) last -= 1
    let first = last
    while (first >= 0 && (lines[first] ?? '').trim().length > 0) first -= 1
    // No blank line before the last paragraph: it is the subject line, which is never a trailer block.
    if (first < 0) return Option.none()
    let found = Option.none<string>()
    for (let index = first + 1; index <= last; index += 1) {
      const line = lines[index] ?? ''
      if (!trailerToken.test(line) && !trailerContinuation.test(line)) return Option.none()
      const value = trailerLine.exec(line)?.[1]?.trim()
      if (value !== undefined && value.length > 0) found = Option.some(value)
    }
    return found
  }

  /** Reads one commit's description: jj first, git when the project is not a jj repository or has no such revision. */
  private static readonly descriptionOf = (options: {
    readonly project: string
    readonly ref: string
    readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  }): Effect.Effect<Option.Option<string>> =>
    Effect.gen(function* () {
      const attempt = (command: string, args: ReadonlyArray<string>) =>
        Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* options.spawner.spawn(ChildProcess.make(command, args, { cwd: options.project, stdin: 'ignore', forceKillAfter: '1 second' }))
            // Drain stdout before waiting on the exit code: a full pipe would block the child.
            const stdout = yield* Stream.decodeText(handle.stdout).pipe(Stream.mkString)
            const exitCode = yield* handle.exitCode
            return { stdout, exitCode: Number(exitCode) } satisfies CommandResult
          }),
        ).pipe(
          // A missing binary and an unknown revision are both reasons to ask the next tool; neither is an answer.
          Effect.option,
        )
      const jj = yield* attempt('jj', ['--no-pager', '--color=never', '--ignore-working-copy', 'log', '--no-graph', '-r', options.ref, '-T', 'description'])
      if (Option.isSome(jj) && jj.value.exitCode === 0) return Option.some(jj.value.stdout)
      const git = yield* attempt('git', ['log', '-1', '--format=%B', options.ref])
      if (Option.isSome(git) && git.value.exitCode === 0) return Option.some(git.value.stdout)
      return Option.none<string>()
    })

  /** The project commits are read in: the one the caller named, else the runtime's (`mao` runs inside a project). */
  private static readonly projectOf = (named: string | undefined): Effect.Effect<Option.Option<string>, never, Kernel> =>
    Effect.gen(function* () {
      if (named !== undefined) return Option.some(named)
      const kernel = yield* Kernel
      if (Option.isNone(yield* Effect.option(kernel.operation('runtime.info')))) return Option.none<string>()
      // No runtime plugin (a bare kernel in a test) or a failed read leaves the caller to name the project.
      const info = yield* Effect.option(kernel.invokeEncoded('runtime.info', {}))
      if (Option.isNone(info)) return Option.none<string>()
      const decoded = Schema.decodeUnknownOption(Schema.Struct({ project: Schema.NullOr(Schema.String) }))(info.value)
      return Option.flatMap(decoded, each => (each.project === null ? Option.none<string>() : Option.some(each.project)))
    })

  /**
   * The thread a resource id names here, when this installation can read it. An id of our own owner key is read locally
   * by its thread id; anyone else's goes through `threads.get` with the resource id, which federation routes to the host
   * that holds it. A member guard's refusal is not "none": it stays a refusal, with the guard's hint.
   */
  private static readonly threadOf = (options: {
    readonly resource: string
    readonly installation: string
  }): Effect.Effect<Option.Option<{ readonly title: string }>, TeamFailure | InvokeError, Kernel> =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      if (Option.isNone(yield* Effect.option(kernel.operation(threadsGet.id))))
        return yield* failure(
          'not-found',
          'the threads plugin is not loaded, so no thread can be resolved here',
          'Enable it (`plugins.builtin.threads.enabled`), then retry.',
        )
      const parsed = ResourceIds.parse(options.resource)
      if (parsed === undefined)
        return yield* failure('invalid', `${options.resource} is not a thread link`, 'A thread link is `mao://<owner key>/thread/<id>`.')
      const target = { thread: parsed.owner === options.installation ? parsed.thread : options.resource }
      return yield* kernel.invoke(threadsGet, target).pipe(
        Effect.map(thread => Option.some({ title: thread.title })),
        // "Not held here" is a real answer; a storage failure or a guard's refusal is not.
        Effect.catchTag('ThreadNotFound', () => Effect.succeed(Option.none<{ readonly title: string }>())),
        Effect.catchTag('ThreadsStorageFailure', error => Effect.fail(failure('storage', `reading ${options.resource} failed: ${error.message}`, error.hint))),
        Effect.catchTag('OperationDenied', error =>
          Effect.fail(
            failure(
              'forbidden',
              `${options.resource} is not readable by this caller: ${error.reason}`,
              error.hint ?? 'Ask the thread’s owner to share it with you.',
            ),
          ),
        ),
      )
    })

  static readonly resolve = (options: {
    readonly input: { readonly ref: string; readonly project?: string | undefined }
    readonly installation: string
    readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  }): Effect.Effect<TeamResolution, TeamFailure | InvokeError, Kernel> =>
    Effect.gen(function* () {
      const answer = (resource: string) =>
        Effect.gen(function* () {
          const foreign = ResourceIds.ownerOf(resource) !== options.installation
          // Without federation this installation can never hold a peer's thread: the link is real, the thread is elsewhere.
          const fed = Option.isSome(yield* Effect.option((yield* Kernel).operation('peers.ask')))
          const found = foreign && !fed ? Option.none<{ readonly title: string }>() : yield* Resolve.threadOf({ resource, installation: options.installation })
          const access = Option.isSome(found) ? (foreign ? 'held' : 'local') : 'none'
          return {
            ref: options.input.ref,
            thread: resource,
            access,
            title: Option.match(found, { onNone: () => null, onSome: thread => thread.title }),
            hint:
              access === 'none'
                ? foreign && !fed
                  ? `${resource} belongs to another installation. Enable federation (federation.enabled) to follow a teammate’s thread, then ask its owner to share it.`
                  : `${resource} is not a thread this installation holds. Ask its owner to share it (\`mao threads remote list\` after they grant you read access).`
                : null,
          } satisfies TeamResolution
        })
      const direct = Resolve.linkOf(options.input.ref)
      if (Option.isSome(direct)) return yield* answer(direct.value)

      const project = yield* Resolve.projectOf(options.input.project)
      if (Option.isNone(project))
        return yield* failure(
          'invalid',
          `mao thread-of reads commits, and this shell is not in a project`,
          'Run it inside the project, or pass `--project <path>`. A thread link needs no project: `mao thread-of mao://…/thread/…`.',
        )
      const description = yield* Resolve.descriptionOf({ project: project.value, ref: options.input.ref, spawner: options.spawner })
      if (Option.isNone(description))
        return yield* failure(
          'not-found',
          `no commit ${options.input.ref} in ${project.value}`,
          `Check the revision (\`jj log -r ${options.input.ref}\`, or \`git log ${options.input.ref}\`); a commit made outside a thread workspace links to no thread.`,
        )
      const trailer = Resolve.trailerOf(description.value)
      if (Option.isNone(trailer))
        return yield* failure(
          'not-found',
          `commit ${options.input.ref} carries no ${threadTrailerKey} trailer`,
          `A commit made by a workspace snapshot or integrate carries one when \`team.commitTrailers\` is on (default). Turn it on (\`mao config set team.commitTrailers true\`), clear NOTRECODE_NO_TRAILERS, then land the work again; or pass the thread link directly.`,
        )
      const parsed = ResourceIds.parse(trailer.value)
      if (parsed === undefined)
        return yield* failure(
          'invalid',
          `${threadTrailerKey} on ${options.input.ref} is not a thread link: ${trailer.value}`,
          `The value must be \`mao://<owner key>/thread/<id>\`, as a workspace snapshot or integrate writes it. Fix the commit description (\`jj describe -r ${options.input.ref}\`) or pass the thread link directly.`,
        )
      return yield* answer(ResourceIds.of({ owner: parsed.owner, thread: parsed.thread }))
    })
}
