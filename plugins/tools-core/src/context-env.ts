import { Host, type HostShape } from '@notrecode/host'
import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { isLoaded, Kernel } from '@notrecode/kernel/kernel-service'
import { threadsGet } from '@notrecode/threads/contracts'
import { Context, Effect, Option, Record } from 'effect'
import { orNoFolder, shellRun, workspaceRoot } from './contracts.ts'
import { installationHome } from './installation-home.ts'
import { contextVariables, WrittenCommand } from './written-command.ts'

/** A server token can carry the server project. When threads are installed, only the record can name a thread's project. */
export const invocationProject = Effect.fn('invocation project')(function* (scope: {
  readonly thread?: string | undefined
  readonly project?: string | undefined
}) {
  if (scope.thread === undefined) return scope.project
  const kernel = yield* Kernel
  if (!(yield* isLoaded(kernel, threadsGet.id))) return scope.project
  const found = yield* kernel.invoke(threadsGet, { thread: scope.thread }).pipe(Effect.option)

  return Option.isSome(found) ? (found.value.project ?? undefined) : undefined
})

const reserved = new Set<string>(contextVariables)

/** The environment without the context variables this plugin sets per command: a daemon's inherited values never leak. */
export const withoutContextVariables = (environment: Record.ReadonlyRecord<string, string | undefined>): Record.ReadonlyRecord<string, string> =>
  Record.filter(environment, (value, name): value is string => value !== undefined && !reserved.has(name))

/** How a nested call reaches this CLI: the compiled binary itself, or `node <entry>` when running from a script (sources or the bundle). */
const cliCommand = (host: HostShape): string => {
  const entry = host.script
  if (entry === undefined || !/\.(?:[cm]?[jt]s)$/u.test(entry)) return host.execPath
  return `${host.execPath} ${entry}`
}

/**
 * The scope `runs.drive` publishes around the body it drives. Its key is the runs plugin's: this plugin reads the run id
 * out of it by key, like an operation id, so a kernel that drives no run simply has none — a one-shot command, the dev
 * app and this plugin's own tests never import `@notrecode/runs`.
 */
const RunScope = Context.Service<{ readonly runId: string }>('notrecode/runs/RunScope')

/**
 * Exports the turn's context into every `shell.run` (BB's `BB_THREAD_ID` pattern, plan 13 §4.13). It wraps the call
 * (`around`) rather than rewriting it in `prepare`: the kernel re-admits a prepared input, so a rewritten command would no
 * longer match the approval a person gave for the command the agent wrote. The prefix only adds `export NAME='value';` for
 * the values this call has (a call outside a turn has no thread or run), all quoted.
 *
 * Every value comes from an operation, a service tag or the host, never from the CLI or another plugin: the run id out of
 * the runs scope, the workspace root out of `workspace.root`, the home out of `runtime.info`. A kernel that carries none
 * of them (a one-shot `notre` command outside a turn, a plugin test) exports what it has and nothing else.
 */
export const contextEnv = Effect.fn('context env')(function* (options: { readonly project?: string | undefined }) {
  const cli = cliCommand(yield* Host)
  const home = yield* Effect.cached(installationHome)

  return contribute(shellRun).around({
    name: 'context-env',
    band: 'innermost',
    wrap: next => input =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const invocation = yield* CurrentInvocation
        const run = yield* Effect.serviceOption(RunScope)
        // A thread with no folder exports no `NOTRE_WORKSPACE` rather than failing the command that does the refusing.
        const root = yield* kernel.invoke(workspaceRoot, {}).pipe(
          Effect.option,
          orNoFolder(() => Effect.succeed(Option.none<{ readonly root: string }>())),
        )
        const project = (yield* invocationProject(invocation.scope)) ?? (invocation.scope.thread === undefined ? options.project : undefined)
        const values: ReadonlyArray<readonly [(typeof contextVariables)[number], string | undefined]> = [
          ['NOTRE_THREAD_ID', invocation.scope.thread],
          // The agent whose turn runs the command, so a nested `notre` call acts as that agent rather than as the person.
          ['NOTRE_AGENT_ID', invocation.participant.kind === 'agent' ? invocation.participant.id : undefined],
          ['NOTRE_RUN_ID', Option.getOrUndefined(Option.map(run, scope => scope.runId))],
          ['NOTRE_PROJECT', project],
          ['NOTRE_WORKSPACE', Option.getOrUndefined(Option.map(root, found => found.root))],
          ['NOTRE_HOME', Option.getOrUndefined(yield* home)],
          ['NOTRE_CLI', cli],
        ]
        return yield* next({ ...input, command: WrittenCommand.withContext(values, input.command) })
      }),
  })
})
