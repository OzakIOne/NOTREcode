import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { LiveConfig } from '@notrecode/runtime-contracts/services'
import { workspaceRoot, WorkspaceRootMissing } from '@notrecode/tools-core/contracts'
import { Effect, Option, Schema } from 'effect'
import type { SqlClient } from 'effect/sql'

/** These reads decide where a subagent works, whoever asks, so no caller's view narrows them. */
const reader = withInvocation({ participant: { id: 'delegation', kind: 'service' }, scope: {}, correlationId: 'delegation-folder' })

const FolderRow = Schema.Struct({ coordinator: Schema.String, had_workspace: Schema.Number })
const decodeFolder = Schema.decodeUnknownEffect(Schema.Array(FolderRow))

const decodeNotFound = Schema.decodeUnknownOption(Schema.Struct({ _tag: Schema.Literal('WorkspaceNotFound') }))

/** Whether a thread has a workspace of its own; no thread has one while the workspace plugin is off. */
const hasWorkspace = (thread: string) =>
  Effect.flatMap(Kernel, kernel => kernel.invokeEncoded('workspaces.get', { thread })).pipe(
    reader,
    Effect.as(true),
    Effect.catch(error =>
      error._tag === 'ResolutionError' || (error._tag === 'OperationFailed' && Option.isSome(decodeNotFound(error.error)))
        ? Effect.succeed(false)
        : Effect.fail(error),
    ),
  )

/**
 * The folder a subagent started with `workspace: "shared"` works in: its coordinator's. Without this it is a thread like
 * any other, so an installation that gives each thread a workspace made one for it, a full checkout nobody asked for.
 */
const make = (sql: SqlClient.SqlClient) => {
  const recorded = (thread: string) =>
    sql`SELECT coordinator, had_workspace FROM delegation_folders WHERE child_thread = ${thread}`.pipe(
      Effect.flatMap(decodeFolder),
      Effect.map(rows => Option.fromUndefinedOr(rows[0])),
    )

  /** Records whose folder `child` works in, and turns off the workspace the installation would make for it. */
  const share = Effect.fn('delegation share.folder')(function* (input: {
    readonly child: string
    readonly coordinator: string
    readonly hadWorkspace: boolean
  }) {
    yield* sql`INSERT INTO delegation_folders (child_thread, coordinator, had_workspace)
      VALUES (${input.child}, ${input.coordinator}, ${input.hadWorkspace ? 1 : 0})`
    const live = yield* Effect.serviceOption(LiveConfig)
    // Copied from itself: a new thread holds no settings, and what it may write stays decided above it.
    if (Option.isSome(live)) yield* live.value.copySettings({ from: input.child, to: input.child, settings: { 'workspace.autoWorkspace': false } })
  })

  /** The thread whose folder `thread` works in: up the coordinators to the first one that shares nobody's. */
  const ownerOf = (thread: string) =>
    Effect.gen(function* () {
      let owner = thread
      let hadWorkspace = false
      // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- each step names the next one
      while (true) {
        const folder = yield* recorded(owner)
        if (Option.isNone(folder) || (yield* hasWorkspace(owner))) return { owner, hadWorkspace }
        owner = folder.value.coordinator
        hadWorkspace = folder.value.had_workspace === 1
      }
    })

  const root = whenLoaded(
    contribute(workspaceRoot).around({
      name: 'delegation-coordinator-folder',
      wrap: next => input =>
        Effect.gen(function* () {
          const invocation = yield* CurrentInvocation
          const thread = invocation.scope.thread
          if (thread === undefined) return yield* next(input)
          // `workspace.root` has no error channel, and another folder than the right one is worse than none.
          const { owner, hadWorkspace } = yield* ownerOf(thread).pipe(Effect.orDie)
          if (owner === thread) return yield* next(input)
          // The project's own checkout is what answers for a thread without a workspace: never for one that lost it.
          if (hadWorkspace && !(yield* hasWorkspace(owner).pipe(Effect.orDie)))
            return yield* Effect.die(
              new WorkspaceRootMissing({
                message: `This subagent worked in the workspace of its coordinator, thread ${owner}, and that workspace was removed.`,
                hint: `Give it one of its own with \`notre workspaces create ${thread}\`, then send again.`,
              }),
            )
          const kernel = yield* Kernel

          // Asked anew, so a coordinator whose folder another plugin decides (a side chat) gets that answer.
          return yield* kernel.invoke(workspaceRoot, input).pipe(withInvocation({ ...invocation, scope: { ...invocation.scope, thread: owner } }), Effect.orDie)
        }),
    }),
  )

  return { share, ownerOf, root }
}

export const SharedFolder = { make, hasWorkspace }
