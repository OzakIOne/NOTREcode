import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { RunScope, StepRecords } from '@notrecode/runs/authoring'
import { runRecorder } from '@notrecode/runtime-contracts/run-recorder'
import { Effect, Schema } from 'effect'
import { assemblePrompt, type Prompt, threadMessages } from './context.ts'
import { registered } from './registry.ts'
import type { Toolset } from './tools.ts'

/**
 * What a model step depended on, in the shape both the run record (`runs.record`) and `runs.replay` compare: model,
 * agent, mode, system prompt hash, the conversation sent, each tool definition's hash, and the operation each tool
 * call resolved to. The record adds what a replay cannot recompute (prompt text ref, parameters, workspace revision).
 */
const stepInputs = (prompt: Prompt, toolset: Toolset, calls: ReadonlyArray<{ readonly toolName: string }>) => ({
  model: prompt.model,
  agent: prompt.agent,
  mode: prompt.mode,
  system: { hash: StepRecords.fingerprint(prompt.system) },
  messages: StepRecords.fingerprint(prompt.messages),
  tools: StepRecords.toolFingerprints(prompt.tools),
  calls: calls.map(call => ({ tool: call.toolName, operation: toolset.operationOf.get(call.toolName)?.id ?? null })),
})

const ArtifactId = Schema.Struct({ uri: Schema.String })
const decodeArtifact = Schema.decodeUnknownEffect(ArtifactId)
/**
 * One repository's revision inside a thread workspace. A single-repo project records the top-level pair; a project that
 * spans repositories records every member under `repos`, so a run record never hides one repository's work.
 */
const RepoRevision = Schema.Struct({ name: Schema.String, vcs: Schema.String, changeId: Schema.String, commitId: Schema.String })
const Revision = Schema.Struct({ changeId: Schema.String, commitId: Schema.String, repos: Schema.optionalKey(Schema.Array(RepoRevision)) })
const decodeRevision = Schema.decodeUnknownEffect(Revision)

/** Who stores a run record's prompt text: a service, so the agent's approval guards never ask for bookkeeping. */
const recorder = (as: Invocation): Invocation => ({ ...as, participant: runRecorder })

/** Per turn: the system prompt text is stored once per distinct hash, not once per step. */
export const makeStepRecorder = () => {
  const stored = new Map<string, string | null>()

  /** The system prompt as an artifact (`artifacts.put`, content-addressed), when the artifacts plugin is loaded. */
  const systemRef = (input: { readonly hash: string; readonly text: string; readonly threadId: string; readonly runId: string; readonly as: Invocation }) =>
    Effect.gen(function* () {
      const known = stored.get(input.hash)
      if (known !== undefined) return known
      const kernel = yield* Kernel
      const ref = (yield* registered('artifacts.put'))
        ? (yield* kernel
            .invokeEncoded('artifacts.put', {
              text: input.text,
              name: 'system-prompt.md',
              mediaType: 'text/markdown',
              holder: `run:${input.runId}`,
              thread: input.threadId,
            })
            .pipe(withInvocation(recorder(input.as)), Effect.flatMap(decodeArtifact))).uri
        : null

      stored.set(input.hash, ref)
      return ref
    })

  /** The thread workspace's revision, per repository, when a workspace plugin provides one for this thread. */
  const workspaceRevision = (threadId: string, as: Invocation) =>
    Effect.gen(function* () {
      if (!(yield* registered('workspaces.revision'))) return null
      const kernel = yield* Kernel
      return yield* kernel.invokeEncoded('workspaces.revision', { thread: threadId }).pipe(withInvocation(recorder(as)), Effect.flatMap(decodeRevision))
    }).pipe(Effect.orElseSucceed(() => null))

  /**
   * Stores the step's inputs in the run record. Bookkeeping, never the turn's failure: anything that goes wrong is
   * logged and the step keeps its answer.
   */
  const record = (input: {
    readonly name: string
    readonly prompt: Prompt
    readonly toolset: Toolset
    readonly calls: ReadonlyArray<{ readonly toolName: string }>
    readonly threadId: string
    readonly params: typeof Schema.Json.Type
    readonly as: Invocation
  }) =>
    Effect.gen(function* () {
      if (!(yield* StepRecords.recording)) return
      const scope = yield* RunScope
      const inputs = stepInputs(input.prompt, input.toolset, input.calls)
      const [ref, workspace] = yield* Effect.all(
        [
          systemRef({ hash: inputs.system.hash, text: input.prompt.system, threadId: input.threadId, runId: scope.runId, as: input.as }),
          workspaceRevision(input.threadId, input.as),
        ],
        { concurrency: 'unbounded' },
      )
      yield* StepRecords.record(input.name, { ...inputs, through: input.prompt.through, systemRef: ref, params: input.params, workspace })
    }).pipe(Effect.catchCause(cause => Effect.logWarning(`could not record ${input.name}; runs.record will miss it`, cause)))

  return { record }
}

/**
 * `runs.replay`'s check of a model step: the prompt this turn would assemble now from the messages the step saw (seq up
 * to its `promptThrough`), with the current plugins, tools, instructions and memory.
 */
export const replayModelStep =
  (options: Parameters<typeof assemblePrompt>[0]) =>
  (committed: { readonly promptThrough: number; readonly unread?: ReadonlyArray<number>; readonly toolCalls: ReadonlyArray<{ readonly toolName: string }> }) =>
    Effect.gen(function* () {
      const messages = (yield* threadMessages(options.threadId)).filter(message => message.seq <= committed.promptThrough)
      // Not the frozen prefix: the replay reads memory and instructions as they are now.
      const { prompt, toolset } = yield* assemblePrompt({ ...options, messages, unread: committed.unread ?? [], frozen: undefined })

      return stepInputs(prompt, toolset, committed.toolCalls)
    })
