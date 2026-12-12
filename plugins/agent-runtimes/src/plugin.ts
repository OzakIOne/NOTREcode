import {
  agentEventsTopic,
  type AgentInfo,
  AgentLoopFailure,
  AgentNotFound,
  agentInterrupt,
  agentRun,
  agentsGet,
  agentSteer,
  agentsList,
  NothingToRun,
  SteerUnsupported,
} from '@notrecode/agent-loop'
import { agentQueueAdd } from '@notrecode/agent-loop/queue'
import { ThreadModelRoute } from '@notrecode/agent-loop/contracts'
import { EventBus } from '@notrecode/events-bus'
import { Host } from '@notrecode/host'
import { contribute, CurrentInvocation, definePlugin, Kernel, Verdict, whenLoaded } from '@notrecode/kernel'
import {
  awaitEvent,
  makeApprovalGrants,
  RunStateConflict,
  runKind,
  runsCancel,
  runsGet,
  runsList,
  runsRecord,
  runsRecover,
  runsRetry,
  runsSignal,
  runsStart,
  type RunSummary,
} from '@notrecode/runs'
import { messagesSend, ThreadArchived, threadsGet } from '@notrecode/threads/contracts'
import { ChildProcessSpawner } from 'effect/process'
import { workspaceRoot } from '@notrecode/tools-core/contracts'
import { resolveSetting } from '@notrecode/runtime-contracts/config-resolve'
import { contributeUi } from '@notrecode/runtime-contracts/ui'
import { Config, Deferred, Duration, Effect, FileSystem, Option, Path, Schema, Semaphore } from 'effect'
import {
  type ExternalAgentDefinition,
  ExternalAgentDefinition as ExternalAgentDefinitionSchema,
  type ExternalProtocol,
  agentExternalModels,
  claudeCodeProtocolId,
  codexProtocolId,
  externalTurnKindOf,
  type ExternalModelCatalog,
  ExternalReasoningEffort,
  ExternalTurnInput,
  ExternalTurnOutput,
  harnessProcesses,
  harnessVersionTargets,
  protocolRegistry,
  UnknownProtocol,
  vibeProtocolId,
} from '@notrecode/agent-runtime-contracts'
import { ExternalThreadHistory, steeredPartKind } from './history.ts'
import { cliModel, codexAppServerProtocol, Protocols } from './protocols.ts'
import { McpGateway, PlainChatRoot } from './mcp-gateway.ts'
import { cliQuestionApprovalView, cliToolViews } from './tool-views.ts'
import { externalTurnBody } from './turn.ts'
import { ExternalReceipt, intentStep, launchStep } from './external-receipt.ts'
import { cliInstalled } from './cli-installed.ts'
import { CliLedger, makeCliLedger } from './cli-ledger.ts'
import { KeeperClient } from './keeper/client.ts'
import { RunStates } from '@notrecode/runs/contracts'
import { ClaudeSessions, type WarmTurn } from './claude-session.ts'

const activeStates = ['queued', 'running', 'waitingApproval', 'waiting', 'paused'] as const
const runErrorTags = ['RunNotFound', 'UnknownRunKind', 'RunStateConflict', 'JournalError', 'StaleEpoch'] as const

const runsFailure = (error: { readonly _tag: string }) =>
  new AgentLoopFailure({ message: `runs failed: ${error._tag}`, hint: 'Inspect the run with runs.get or runs.list, then retry.' })

const decodeTurnInput = Schema.decodeUnknownOption(ExternalTurnInput)

/** A wake a warm session's turn left pending: the turn, the session line it settled at and its tasks still running. */
/**
 * A warm session's background work after its turn settled, as a run of its own: it waits until the session reports the
 * work ended, so the thread reads as working meanwhile (owner 2026-12-11: a session still running tasks looked idle).
 * Its own kind, so `activeRun` never joins it and a new message still starts a turn.
 */
const BackgroundWork = Schema.Struct({ threadId: Schema.String, keeperId: Schema.String, after: Schema.Int, tasks: Schema.Int })
const backgroundEventOf = (work: { readonly keeperId: string; readonly after: number }) => `agent.background:${work.keeperId}:${String(work.after)}`
const backgroundRunIdOf = (work: { readonly keeperId: string; readonly after: number }) => `background-${work.keeperId}-${String(work.after)}`

const PendingWake = Schema.Struct({ turn: ExternalTurnInput, keeperId: Schema.String, after: Schema.Int, taskIds: Schema.Array(Schema.String) })
type PendingWake = typeof PendingWake.Type
const encodePendingWake = Schema.encodeSync(Schema.fromJsonString(PendingWake))
const decodePendingWake = Schema.decodeUnknownOption(Schema.fromJsonString(PendingWake))

/** A warm session's line after its turn that means background work reported: a task's end or the CLI's own next result. */
const decodeLateLine = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Struct({ type: Schema.Literal('system'), subtype: Schema.Literal('task_notification') }),
      Schema.Struct({ type: Schema.Literal('result') }),
    ]),
  ),
)

/** How many idle warm Claude Code sessions this machine keeps by default (`ClaudeSessions.idleCapFor`, D1.6). */
const warmIdleDefault = Effect.map(
  Effect.flatMap(Effect.service(Host), host => host.totalMemory),
  ClaudeSessions.idleCapFor,
)

/**
 * The installation's strict quota mode: a turn checks an account's own reading before it starts a CLI, waits on disk for
 * the reset a spent plan names, and never runs the CLI's ambient login. Read once per claim, then carried by the turn.
 */
const externalQuotaHolds = 'NOTRECODE_EXTERNAL_QUOTA_HOLDS'

/** The executor a turn runs as: the worker that holds `account`, that account, and the model it was asked for. */
type TurnExecution = (typeof ExternalTurnInput.Type)['execution']

/** This process's claim on one thread's turn, taken before the journal has the row. */
interface TurnClaim {
  readonly runId: string
  readonly execution: TurnExecution
}

/** What a call may join: a turn this process claimed but has not recorded yet, or one the journal already holds. */
interface JoinedTurn {
  readonly runId: string
  readonly state: RunSummary['state']
  readonly execution: TurnExecution
}

/** After this agent claimed or started a run for the thread, a later call joins it instead of spawning a second CLI. */
/** Why a turn opens a new CLI session although the thread recorded one (`ExternalTurnInput.freshCause`). */
const freshCauseOf = (input: { readonly neverResumes: boolean; readonly asked: boolean; readonly dropped: boolean }) => {
  if (input.neverResumes) return 'never-resumes' as const
  if (input.asked) return 'asked' as const
  if (input.dropped) return 'model-changed' as const
  return undefined
}

const activeRun = (threadId: string, agent: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const runs = yield* kernel
      .invoke(runsList, { kind: externalTurnKindOf(agent), threadId, states: [...activeStates], limit: 10 })
      .pipe(Effect.catchTag(runErrorTags, error => Effect.fail(runsFailure(error))))
    for (const run of runs) {
      const detail = yield* kernel.invoke(runsGet, { runId: run.runId }).pipe(Effect.catchTag(runErrorTags, error => Effect.fail(runsFailure(error))))
      const input = decodeTurnInput(detail.input)
      if (input._tag === 'Some' && input.value.agent === agent)
        return { runId: run.runId, state: run.state, execution: input.value.execution } satisfies JoinedTurn
    }
    return null
  })

/**
 * Whether a caller naming `asked` joins `recorded`: the same worker, the same account and the same requested model. An
 * absent recorded binding is no match, because nothing proves the turn runs where the caller asked.
 */
const sameExecution = (asked: NonNullable<TurnExecution>, recorded: TurnExecution) =>
  recorded !== undefined && recorded.workerId === asked.workerId && recorded.account === asked.account && recorded.model === asked.model

/** The state of a claimed turn: the journal's once it recorded the row, `queued` while it has not. */
const claimedState = (runId: string) =>
  Effect.fn('claimed turn read')(function* () {
    const kernel = yield* Kernel
    return yield* kernel.invoke(runsGet, { runId }).pipe(
      Effect.map(run => run.state),
      Effect.catchTag('RunNotFound', () => Effect.succeed<RunSummary['state']>('queued')),
      Effect.catchTag(['UnknownRunKind', 'RunStateConflict', 'JournalError', 'StaleEpoch'], error => Effect.fail(runsFailure(error))),
    )
  })()

/** The one refusal a mismatched join gets: the run that holds the thread, how to watch it, and no second CLI. */
const joinRefusal = (runId: string, asked: NonNullable<TurnExecution>, recorded: TurnExecution) =>
  new AgentLoopFailure({
    message:
      recorded === undefined
        ? `run ${runId} already holds this thread and recorded no executor, so a turn bound to ${asked.account} on ${asked.workerId} was not started`
        : `run ${runId} already holds this thread as ${recorded.account} on ${recorded.workerId}, so a turn bound to ${asked.account} on ${asked.workerId} was not started`,
    hint: `Watch run ${runId} with runs.watch and inspect the executor it recorded with runs.get, or call agent.run without \`execution\` to join it as it already runs.`,
  })

const infoOf = (definition: ExternalAgentDefinition): AgentInfo => ({
  id: definition.id,
  description: definition.description,
  model: definition.model ?? null,
  systemPrompt: '',
  // The CLI runs its own tools; notrecode offers it none, and includes no notrecode prompt.
  tools: [],
  approvalMode: 'inherit',
  maxSteps: 50,
  isDefault: false,
  // A native model id cannot run here: the CLI takes only its own provider's ids, and its ids run nowhere else.
  external: true,
})

/**
 * The model choice a journaled turn carries: an absent `model`/`selectedModel` is a turn that selected none, which is not
 * the same as one that selected a value, so each is left out rather than written as undefined.
 */
const choiceOf = (model: string | undefined, selectedModel: string | undefined): Pick<typeof ExternalTurnInput.Type, 'model' | 'selectedModel'> => {
  if (model !== undefined && selectedModel !== undefined) return { model, selectedModel }
  if (model !== undefined) return { model }
  if (selectedModel !== undefined) return { selectedModel }
  return {}
}

/** What `config.get` answers for the selected default agent: the first setting's value, by scope precedence. */
const DefaultAgentView = Schema.Struct({ settings: Schema.Array(Schema.Struct({ value: Schema.Unknown })) })

/**
 * The agent an unnamed turn runs (`agent-loop.defaultAgent`); `default` when the config plugin is not loaded. The native
 * loop keeps its own id and hands the turn over, so the runtime marks itself default from this one setting.
 */
const selectedDefaultAgent = Effect.gen(function* () {
  const kernel = yield* Kernel
  const read = yield* Effect.option(kernel.invokeEncoded('config.get', { key: 'agent-loop.defaultAgent' }))
  const value = Option.flatMap(read, Schema.decodeUnknownOption(DefaultAgentView)).pipe(
    Option.flatMap(decoded => Option.fromNullishOr(decoded.settings[0]?.value)),
  )
  return Option.isSome(value) && typeof value.value === 'string' ? value.value : 'default'
})

/**
 * The generic external-agent runtime: one `agent.run` impl for `definition.id`, its own `agent.external.<id>` run kind, an
 * `agents.list`/`agents.get` entry, and an `agent.interrupt` that kills the CLI's process group. The two built-ins
 * (`claudeCodeRuntime`, `codexRuntime`) only choose the protocol, id and defaults. The protocols it may name come from
 * the `Protocols` layer; `extra.protocols` adds to them for this one runtime, for a test or a one-off adapter.
 */
export const externalAgentPlugin = (options: ExternalAgentDefinition, extra?: { readonly protocols?: ReadonlyArray<ExternalProtocol> }) =>
  definePlugin({
    id: `agent-runtimes-${options.id}`,
    version: '0.1.0',
    setup: Effect.gen(function* () {
      const definition = yield* Schema.decodeUnknownEffect(ExternalAgentDefinitionSchema)(options)
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const bus = yield* EventBus
      // A CLI whose stream cannot name its session or its usage writes a report file instead: its directory and its
      // contents are the caller's filesystem, once per attempt.
      const fileSystem = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const forkScope = yield* Effect.scope
      // The protocols this boot resolves, from the layer (`Protocols` defaults to the five adapters), plus any a caller
      // hands this one runtime: a provider adds itself instead of editing the built-ins.
      const registry = protocolRegistry([...(yield* Protocols), ...(extra?.protocols ?? [])])
      const resolved = registry.of(definition.protocol)
      if (Option.isNone(resolved))
        return yield* new UnknownProtocol({
          protocol: definition.protocol,
          known: registry.known(),
          hint: `Set this runtime's protocol to one of the loaded ids (${registry.known().join(', ')}), or pass the protocol that speaks this CLI.`,
        })
      const protocol = resolved.value
      const binary = definition.binary ?? protocol.binary
      const args = definition.args ?? []
      /**
       * A steer on a warm session's running turn: posted to the thread, then written to the CLI's stdin named by the
       * message id (`next` joins the turn at its next tool boundary or becomes the next one; `now` interrupts first). The
       * turn waits for its answer too. SteerDelivery events say when the CLI started it (`delivered`) and answered it
       * (`applied`).
       */
      const steerLive = (input: { readonly runId: string; readonly warm: WarmTurn; readonly text: string; readonly mode: 'next-step' | 'now' }) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const message = yield* kernel.invoke(messagesSend, {
            thread: input.warm.threadId,
            parts: [
              { _tag: 'Text', text: input.text },
              { _tag: 'Extension', kind: steeredPartKind, data: { runId: input.runId } },
            ],
          })
          const progress = yield* input.warm.expect(message.id)
          const requestId = `req_${globalThis.crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`
          yield* input.warm.write(ClaudeSessions.steerInput({ text: input.text, uuid: message.id, mode: input.mode, requestId }))
          const event = (state: 'queued' | 'delivered' | 'applied') =>
            bus.publish(agentEventsTopic, {
              _tag: 'SteerDelivery',
              runId: input.runId,
              threadId: input.warm.threadId,
              step: 0,
              messageId: message.id,
              messageSeq: message.seq,
              mode: input.mode,
              state,
            })
          yield* event('queued')
          yield* Deferred.await(progress.delivered).pipe(
            Effect.andThen(event('delivered')),
            Effect.andThen(Deferred.await(progress.applied)),
            Effect.andThen(event('applied')),
            Effect.forkIn(forkScope),
          )
          return { runId: input.runId, messageSeq: message.seq, messageId: message.id, mode: input.mode, delivered: 'next-step' as const }
        })
      /** Where a pending wake waits on disk, so a server that restarts while the task runs follows it again. */
      const wakeFile = (wake: { readonly keeperId: string; readonly after: number }) =>
        keeperHome === null
          ? null
          : path.join(path.dirname(KeeperClient.recordOf({ path, home: keeperHome, runId: 'any' })), `${wake.keeperId}.${String(wake.after)}.wake.json`)
      /**
       * A warm turn settled while its CLI's background tasks run (S10): wait, attached to the session, for the first sign
       * of their end (a `task_notification`, or the CLI's own next result), then start a wake turn that reads the session
       * from that turn's last line and posts the late output on the thread. Gives up after `backgroundPinMs`. The pending
       * wake (its turn, the session line and the running task ids) is written down first and removed once the wake run
       * exists, and the wake run's id is fixed by the session line, so a restart re-arms it and never starts it twice.
       */
      const watchBackground = (wake: PendingWake) =>
        Effect.gen(function* () {
          const file = wakeFile(wake)
          if (keeperHome === null || file === null) return
          yield* fileSystem.writeFileString(file, encodePendingWake(wake), { mode: 0o600 })
          const kernel = yield* Kernel
          // Shown while the work runs; a re-armed wake finds its run already started (its id is fixed by the session line).
          const work = { threadId: wake.turn.threadId, keeperId: wake.keeperId, after: wake.after, tasks: wake.taskIds.length }
          yield* kernel
            .invoke(runsStart, { kind: backgroundKind, runId: backgroundRunIdOf(work), input: work, threadId: work.threadId })
            .pipe(Effect.catchCause(cause => Effect.logDebug('the background-work run was not started', { cause })))
          const settled = kernel
            .invoke(runsSignal, { event: backgroundEventOf(work), runId: backgroundRunIdOf(work) })
            .pipe(Effect.catchCause(cause => Effect.logDebug('the background-work run was not settled', { cause })))
          const record = yield* KeeperClient.find({ home: keeperHome, runId: wake.keeperId })
          const reported = Option.isNone(record)
            ? Option.none()
            : yield* KeeperClient.attach({
                record: record.value,
                authorize: Effect.void,
                launch: { input: null, end: false },
                after: wake.after,
                onAttached: () => Effect.void,
                onLine: () => Effect.void,
                until: text => Effect.succeed(Option.isSome(decodeLateLine(text))),
              }).pipe(
                Effect.scoped,
                Effect.timeoutOption(Duration.millis(definition.claudeBackgroundPinMs ?? 14_400_000)),
                Effect.option,
                Effect.map(Option.flatten),
              )
          yield* settled
          if (Option.isSome(reported)) {
            yield* kernel.invoke(runsStart, {
              kind,
              runId: `wake-${wake.keeperId}-${String(wake.after)}`,
              input: { ...wake.turn, wake: { keeperId: wake.keeperId, after: wake.after } },
              threadId: wake.turn.threadId,
            })
            yield* followUp({ threadId: wake.turn.threadId, through: wake.turn.through })
          }
          yield* fileSystem.remove(file).pipe(Effect.ignore)
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
          Effect.catchCause(cause => Effect.logWarning('a background task of a warm Claude Code session was not followed to its end', { cause })),
          Effect.forkIn(forkScope),
          Effect.asVoid,
        )
      /** At boot: every wake a previous server of this home was waiting on is followed again. */
      const rearmWakes = Effect.gen(function* () {
        if (keeperHome === null || protocol.id !== claudeCodeProtocolId) return
        const directory = path.dirname(KeeperClient.recordOf({ path, home: keeperHome, runId: 'any' }))
        const names = yield* fileSystem.readDirectory(directory).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
        const pending = yield* Effect.forEach(
          names.filter(name => name.endsWith('.wake.json')),
          name =>
            fileSystem.readFileString(path.join(directory, name)).pipe(
              Effect.map(decodePendingWake),
              Effect.orElseSucceed(() => Option.none<PendingWake>()),
            ),
        )
        yield* Effect.forEach(
          pending.flatMap(each => (Option.isSome(each) ? [each.value] : [])),
          watchBackground,
          { discard: true },
        )
      }).pipe(Effect.catchCause(cause => Effect.logWarning('the pending wakes of warm Claude Code sessions were not re-armed', { cause })))
      /** How to stop each CLI this process started, by run. */
      const kills = new Map<string, Effect.Effect<void>>()
      /** Each CLI this process runs on this machine, by run: `harness.processes` names its thread to the host dashboard. */
      const cliProcesses = new Map<string, (typeof harnessProcesses.output.Type)[number]>()
      const locks = new Map<string, Semaphore.Semaphore>()
      const lockFor = (threadId: string) => {
        const lock = locks.get(threadId) ?? Semaphore.makeUnsafe(1)
        locks.set(threadId, lock)
        return lock
      }
      /**
       * The thread's turn as this process claimed it: taken under the thread lock before `runs.start` records the row, so
       * two callers that arrive together join one claim instead of consuming the same prompt twice.
       */
      const claims = new Map<string, TurnClaim>()
      /** Drops a thread's claim only when it is still that claim's run: the journal owns it once the row exists. */
      const releaseClaim = (threadId: string, runId: string) => {
        if (claims.get(threadId)?.runId === runId) claims.delete(threadId)
      }
      const info = infoOf(definition)
      /**
       * Whether this runtime may be asked for `model`: a model of another runtime (`claude-code/…` asked of codex) is
       * refused with the call that runs it there; another provider's id with no runtime of its own, with the way to pick
       * one of this CLI's models.
       */
      const modelVerdict = (input: { readonly threadId: string; readonly model: string | undefined }) =>
        Effect.gen(function* () {
          if (input.model === undefined || Option.isSome(cliModel(definition.id, input.model))) return Verdict.allow
          const namespace = input.model.split('/', 1)[0] ?? ''
          const kernel = yield* Kernel
          const agents = yield* kernel.invoke(agentsList, {}).pipe(Effect.orElseSucceed(() => []))
          const elsewhere = agents.some(agent => agent.id === namespace)
            ? ` That id names the ${namespace} runtime: notre ops run agent.run '{"threadId":"${input.threadId}","agent":"${namespace}","model":"${input.model}","wait":true}' (or leave the agent out, and the model picks it).`
            : ` Pick a ${definition.id} model instead (notre models list shows the ones this installation can reach).`
          return Verdict.deny(`${definition.id} cannot run ${input.model}: it is another provider's model id, so no turn was started.${elsewhere}`)
        })
      // Probed at most once a minute: a CLI installed while notrecode runs shows up without a restart.
      const installed = yield* Effect.cachedWithTTL(cliInstalled({ fs: fileSystem, path })(binary), '1 minute')
      const kind = externalTurnKindOf(definition.id)
      const backgroundKind = `${kind}.background`
      const keeperHome = (yield* CliLedger).home
      /**
       * The boot sweep, once `runs.recover` re-drove the runs this home left running (each settles from its keeper or its
       * spool): a spool whose run of this runtime has settled, or no longer exists, is the leftover of a crash between the
       * receipt and `finish`, and is removed with its record.
       */
      const sweepSpools = Effect.gen(function* () {
        if (keeperHome === null) return
        const kernel = yield* Kernel
        const directory = path.dirname(KeeperClient.spoolOf({ path, home: keeperHome, runId: 'any' }))
        const names = yield* fileSystem.readDirectory(directory).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
        // A warm session's spool is read by the turn that resumes it (S11), never swept here; a new session of the same id
        // starts over it.
        const runIds = names.filter(name => name.endsWith('.spool.jsonl') && !name.startsWith('session-')).map(name => name.slice(0, -'.spool.jsonl'.length))
        yield* Effect.forEach(
          runIds,
          runId =>
            Effect.gen(function* () {
              if (Option.isSome(yield* KeeperClient.find({ home: keeperHome, runId }))) return
              const detail = yield* kernel.invoke(runsGet, { runId }).pipe(Effect.option)
              if (Option.isSome(detail) && (detail.value.kind !== kind || !RunStates.isTerminal(detail.value.state))) return
              yield* KeeperClient.finish({ home: keeperHome, runId })
            }),
          { discard: true },
        )
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
        Effect.catchCause(cause => Effect.logWarning('the keeper spool sweep did not finish; it runs again at the next boot', { cause })),
      )
      // Before any turn of this boot: groups a killed server left running are stopped, and every new one is written down.
      const ledger = yield* makeCliLedger({ fs: fileSystem, path, runtime: definition.id, scope: forkScope })
      const body = externalTurnBody({
        binary,
        args,
        protocol,
        model: definition.model,
        accountAttempts: definition.accountAttempts ?? 3,
        auth: definition.auth ?? 'cli',
        // Only a remote turn runs it: a local CLI starts in the workspace it already installed its dependencies in.
        remoteSetup: definition.remoteSetup,
        /** Four hours: a worker turn survives a long build, and a lost worker still leaves a limit that ends it. */
        remoteTurnTimeoutMs: definition.remoteTurnTimeoutMs ?? 14_400_000,
        /** One minute (plans/work/claude-runtime.md D9): long enough for a quiet build step, short enough to beat a person's doubt. */
        remoteStallMs: definition.remoteStallMs ?? 60_000,
        /** Two minutes: a keeper on a loaded host (load 27 seen) took longer than 10 s to listen. */
        keeperAttachTimeoutMs: definition.keeperAttachTimeoutMs ?? 120_000,
        onBackground: wake => watchBackground({ turn: wake.turn, keeperId: wake.keeperId, after: wake.after, taskIds: [...wake.taskIds] }),
        warmSessions:
          definition.claudeSessions === true && protocol.id === claudeCodeProtocolId
            ? {
                /** Ten minutes: dshfiles keeps 30, t3code 2, opencode 5 (plans/work/claude-runtime.md D1). */
                idleMs: definition.claudeIdleMs ?? 600_000,
                /** Four hours, as t3code pins a session that still runs background work. */
                backgroundPinMs: definition.claudeBackgroundPinMs ?? 14_400_000,
                maxWarmIdle: definition.maxWarmIdleSessions ?? (yield* warmIdleDefault),
              }
            : null,
        globalInstructions: definition.globalInstructions ?? true,
        mcpGateway: yield* McpGateway,
        plainChatRoot: yield* PlainChatRoot,
        publish: event => bus.publish(agentEventsTopic, event),
        spawner,
        fileSystem,
        path,
        register: run => {
          kills.set(run.runId, run.started.kill)
          if (run.started.pid === null) return
          cliProcesses.set(run.runId, { pid: run.started.pid, agent: definition.id, thread: run.thread, runId: run.runId })
          // A keeper's CLI outlives this server on purpose: the next boot re-attaches to it, never stops it.
          if (run.started.kept !== true) ledger.record(run.started.pid, run.runId)
        },
        keeperHome,
        remembered: yield* makeApprovalGrants,
        unregister: runId => {
          const pid = cliProcesses.get(runId)?.pid
          if (pid !== undefined) ledger.forget(pid)
          kills.delete(runId)
          cliProcesses.delete(runId)
        },
      })

      /**
       * Once a turn of `threadId` settled, a person's message it never read starts the next one: a message that arrived
       * while that turn was finishing joined it after its prompt was read, and a wake run reads no new input (owner
       * 2026-12-11: such a message waited, unanswered, until the next message). Only input past the settled turn's prompt
       * (`through`) counts, so a turn that failed on its own prompt is not started again.
       */
      const followUp = (input: { readonly threadId: string; readonly through: number }) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const messages = yield* ExternalThreadHistory.messages(input.threadId)
          const frontier = ExternalThreadHistory.lastOwnSeq(messages, definition.id)
          const pending = ExternalThreadHistory.pendingThrough(messages, { after: frontier, agent: definition.id })
          // Only input that arrived while the turn ran, before its last answer: a message posted after it settled belongs
          // to whoever posts it next, who runs it.
          const lastAnswer = messages.findLast(message => message.author.id === `agent:${definition.id}`)?.seq ?? 0
          const unread = ExternalThreadHistory.pending(messages, { after: input.through, through: lastAnswer, agent: definition.id })
          if (pending === null || unread.length === 0) return
          yield* kernel.invoke(agentRun, { threadId: input.threadId, agent: definition.id })
        }).pipe(Effect.catchCause(cause => Effect.logWarning('a message posted while a turn settled did not start the next turn', { cause })))
      const start = (input: typeof agentRun.input.Type) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          if (input.agent !== definition.id)
            return yield* new AgentNotFound({
              agent: input.agent ?? 'default',
              known: [definition.id],
              hint: `Call agent.run with agent: "${definition.id}", or load the runtime that serves that agent.`,
            })
          const caller = yield* CurrentInvocation
          if (Option.isNone(yield* Effect.option(kernel.operation(workspaceRoot.id))))
            return yield* new AgentLoopFailure({
              message: 'workspace.root is not registered, so there is no directory to run the external agent in',
              hint: 'Load a workspace plugin (workspace-jj or tools-core) before calling agent.run.',
            })
          const thread = yield* kernel.invoke(threadsGet, { thread: input.threadId })
          if (thread.archivedAt !== null)
            return yield* new ThreadArchived({ thread: thread.id, hint: 'Unarchive the thread with threads.unarchive, then retry.' })
          // Strict quota is an installation's choice and is frozen here, before the claim: a replay after a restart keeps
          // the mode the turn was claimed in, whatever the environment says by then.
          const strictQuota = yield* Config.Boolean(externalQuotaHolds).pipe(
            Config.withDefault(false),
            Effect.orElseSucceed(() => false),
          )
          // The brief of the role this turn carries (`profile`, the composer's agent select), frozen with the turn so a replay
          // keeps the brief it was claimed with.
          const instructions =
            input.profile === undefined
              ? undefined
              : yield* kernel.invoke(agentsGet, { id: input.profile }).pipe(
                  Effect.map(profile => profile.instructions),
                  Effect.catch(() =>
                    Effect.fail(
                      new AgentLoopFailure({
                        message: `the agent profile ${input.profile} could not be read, so its brief cannot ride on this turn`,
                        hint: "Pick the agent again in the composer's agent select (`notre agents list` names them), then send again.",
                      }),
                    ),
                  ),
                )
          // The caller's message is posted under the claim, once nothing refuses the turn: a refused run leaves no message.
          const post = (message: NonNullable<typeof input.message>) =>
            Effect.map(kernel.invoke(messagesSend, { thread: thread.id, parts: message.parts }), posted => ({ messageId: posted.id }))
          const claimed = yield* lockFor(thread.id).withPermit(
            Effect.gen(function* () {
              // The claim under this lock is read before the journal: a caller that arrives while the first one is waiting
              // for `runs.start` to record its row finds no run yet, and must join that claim instead of claiming again.
              const pending = claims.get(thread.id)
              const running: JoinedTurn | null =
                pending === undefined
                  ? yield* activeRun(thread.id, definition.id)
                  : { runId: pending.runId, state: yield* claimedState(pending.runId), execution: pending.execution }
              if (running !== null && input.execution !== undefined && !sameExecution(input.execution, running.execution))
                return yield* joinRefusal(running.runId, input.execution, running.execution)
              const posted = input.message === undefined ? {} : yield* post(input.message)
              if (running !== null) return { _tag: 'Joined' as const, ...running, posted }
              const messages = yield* ExternalThreadHistory.messages(thread.id)
              const frontier = ExternalThreadHistory.lastOwnSeq(messages, definition.id)
              const pendingThrough = ExternalThreadHistory.pendingThrough(messages, { after: frontier, agent: definition.id })
              // A fresh session asked for with nothing pending sends the latest input again: the reviewed way out of a turn
              // that failed or whose delivery is uncertain (its message was already read, so nothing else is pending).
              const range =
                pendingThrough !== null
                  ? { after: frontier, through: pendingThrough }
                  : input.freshSession === true
                    ? ExternalThreadHistory.lastInput(messages, definition.id)
                    : null
              if (range === null)
                return yield* new NothingToRun({
                  thread: thread.id,
                  hint: 'Post a message with messages.send (or agent.steer), then call agent.run.',
                })
              const after = range.after
              const through = range.through
              // The thread's own `agent-loop.defaultModel` selects the model when the caller names none, read here at the
              // turn's boundary: this turn runs what the thread asked for, not what the next one sets.
              const selected = yield* resolveSetting({ key: 'agent-loop.defaultModel', threadId: thread.id, schema: Schema.String, threadOnly: true })
              const ambient = Option.getOrUndefined(selected)
              // An ambient default from another provider is dropped here, not refused: a thread can hold `opencode-go/…`
              // while this runtime runs its own model (a Claude login beside an opencode-go key), and the runtime's model
              // is what an unasked turn runs. Only the thread's own namespace is kept — never dropped silently as if it
              // were absent — and an explicit `agent.run { model }` is still refused by the turn when it is foreign.
              const ambientModel = ambient === undefined || Option.isSome(cliModel(definition.id, ambient)) ? ambient : undefined
              const storedRoute = Option.getOrUndefined(
                yield* resolveSetting({ key: 'agent-loop.modelRoute', threadId: thread.id, schema: ThreadModelRoute, threadOnly: true }),
              )
              const route = input.route ?? (input.model === undefined || input.model === storedRoute?.model ? storedRoute : undefined)
              const selectedModel = route?.model ?? ambientModel
              // The effort a native turn on this thread would ask for: the caller's, else the thread's setting (and the
              // project's and installation's under it), frozen with the turn like its model.
              const effort =
                route === undefined
                  ? (input.reasoningEffort ??
                    Option.getOrUndefined(yield* resolveSetting({ key: 'agent-loop.reasoningEffort', threadId: thread.id, schema: ExternalReasoningEffort })))
                  : (route.effort ?? undefined)
              const stored = definition.resume === false || input.freshSession === true ? null : ExternalThreadHistory.session(messages, definition.id)
              // A CLI that takes a model only when it opens a session (Vibe) keeps running the one that session started
              // with: a different requested model starts a fresh session instead of running the previous model unasked.
              const asked = route?.model ?? input.model ?? selectedModel
              const requested = asked === undefined ? undefined : Option.getOrUndefined(cliModel(definition.id, asked))
              const session = stored !== null && definition.protocol === vibeProtocolId && requested !== undefined && stored.model !== requested ? null : stored
              const freshCause = freshCauseOf({
                neverResumes: definition.resume === false,
                asked: input.freshSession === true,
                dropped: stored !== null && session === null,
              })
              const runId = input.runId ?? crypto.randomUUID()
              // The claim is recorded before the lock is released, with the binding it runs as, so the next caller joins
              // this run id and this executor rather than the empty journal.
              claims.set(thread.id, { runId, execution: input.execution })
              return {
                _tag: 'Claimed' as const,
                runId,
                posted,
                after,
                through,
                session,
                freshCause,
                selectedModel,
                route,
                effort,
                spent: session === null ? null : ExternalThreadHistory.spent(messages, definition.id, session.sessionId),
              }
            }),
          )
          if (claimed._tag === 'Joined') return { runId: claimed.runId, started: false, state: claimed.state, ...claimed.posted }
          /** The model choice the turn froze: it rides along only when one was made, so an unselected model stays unset. */
          const choice = choiceOf(claimed.route?.model ?? input.model, claimed.selectedModel)
          const fromThread: typeof ExternalTurnInput.Type = {
            threadId: thread.id,
            agent: definition.id,
            user: caller.participant,
            after: claimed.after,
            through: claimed.through,
            sessionId: claimed.session?.sessionId ?? null,
            sessionAccount: claimed.session?.account ?? null,
          }
          const anyAccount: typeof ExternalTurnInput.Type = claimed.freshCause === undefined ? fromThread : { ...fromThread, freshCause: claimed.freshCause }
          // A picked route names the exact account: the turn leases only that one.
          const pinned = claimed.route?.account ?? null
          const unbound: typeof ExternalTurnInput.Type = pinned === null ? anyAccount : { ...anyAccount, account: pinned }
          // The account and worker this turn must run as, journaled with the turn so a replay reads the same binding.
          const opened: typeof ExternalTurnInput.Type = input.execution === undefined ? unbound : { ...unbound, execution: input.execution }
          // A CLI that refuses `--model` on a resume keeps running the alias the session was opened with: the turn
          // carries it, so its messages, its usage and the next marker name that alias and not the runtime's default.
          const session = claimed.session?.model
          const modelled = session === null || session === undefined ? opened : { ...opened, sessionModel: session }
          const based = claimed.spent === null ? modelled : { ...modelled, sessionSpent: claimed.spent }
          const chosen: typeof ExternalTurnInput.Type = { ...based, ...choice }
          const plainTurn: typeof ExternalTurnInput.Type = claimed.effort === undefined ? chosen : { ...chosen, reasoningEffort: claimed.effort }
          // The thread's project rides along so the usage it records is grouped under it.
          const basedTurn: typeof ExternalTurnInput.Type = thread.project === null ? plainTurn : { ...plainTurn, project: thread.project }
          const briefed: typeof ExternalTurnInput.Type = instructions === undefined || instructions === '' ? basedTurn : { ...basedTurn, instructions }
          const turn: typeof ExternalTurnInput.Type = strictQuota ? { ...briefed, strictQuota: true } : briefed
          const startRun = kernel.invoke(runsStart, { kind, input: turn, threadId: thread.id, runId: claimed.runId }).pipe(
            Effect.catchTag(runErrorTags, error => Effect.fail(runsFailure(error))),
            // The claim lives until the journal owns the turn: recorded, this run needs no claim (activeRun finds it), and a
            // refusal or an interrupt before that clears it so the next caller claims a new turn instead of joining nothing.
            Effect.ensuring(Effect.sync(() => releaseClaim(thread.id, claimed.runId))),
            Effect.tap(run =>
              RunStates.isTerminal(run.state) ? Effect.forkIn(followUp({ threadId: thread.id, through: claimed.through }), forkScope) : Effect.void,
            ),
          )
          if (input.wait !== true) {
            yield* Effect.forkIn(
              startRun.pipe(Effect.catchCause(cause => Effect.logWarning('external agent turn failed outside its run; inspect it with runs.get', cause))),
              forkScope,
            )
            return { runId: claimed.runId, started: true, state: 'queued' as const, ...claimed.posted }
          }
          const run: RunSummary = yield* startRun
          return { runId: run.runId, started: true, state: run.state, ...claimed.posted }
        })

      // The CLI's own tools read like notrecode's in the timeline: this runtime declares its protocol's rows.
      // A runtime whose turns ask questions also says how a run waiting on one is answered.
      const views = [
        ...cliToolViews(`agent-runtimes-${options.id}`, protocol),
        ...(protocol.asksQuestions === true ? [cliQuestionApprovalView(`agent-runtimes-${options.id}`)] : []),
      ]
      return [
        ...(views.length === 0 ? [] : [contributeUi({ plugin: `agent-runtimes-${options.id}`, entries: views })]),
        whenLoaded(
          contribute(harnessProcesses).finalize({
            name: definition.id,
            map: recorded => Effect.sync(() => [...recorded, ...cliProcesses.values()]),
          }),
        ),
        whenLoaded(
          contribute(harnessVersionTargets).finalize({
            name: definition.id,
            map: targets => {
              const target = { agent: definition.id, protocol: definition.protocol, binary, args }
              return Effect.succeed([...targets, protocol.testedVersions === undefined ? target : { ...target, tested: protocol.testedVersions }])
            },
          }),
        ),
        ...runKind({
          kind,
          description: 'One external agent CLI turn on a thread: spawn the CLI in the workspace, post its output, record its usage.',
          input: ExternalTurnInput,
          output: ExternalTurnOutput,
          startOperation: agentRun.id,
          // The CLI runs on the owner's subscription login: only a caller rooted at the owner starts it, never a grant.
          ownerOnly: true,
          run: body,
        }),
        ...runKind({
          kind: backgroundKind,
          description: "A warm CLI session's background work after its turn settled: waits until the session reports it ended.",
          input: BackgroundWork,
          output: Schema.Struct({}),
          // Spends nothing: it only waits for the session this runtime already runs.
          startOperation: null,
          ownerOnly: true,
          run: work =>
            awaitEvent(backgroundEventOf(work), {
              key: 'background',
              timeout: Duration.millis(definition.claudeBackgroundPinMs ?? 14_400_000),
              reason: {
                label: work.tasks === 1 ? 'A background task is still running' : `${String(work.tasks)} background tasks are still running`,
                detail: `${definition.id} reports their end on this thread`,
                hint: null,
                attempt: null,
                attempts: null,
                retryNow: null,
              },
            }).pipe(Effect.as({})),
        }),
        contribute(agentRun).impl({
          name: definition.id,
          strength: 'normal',
          match: { keys: [definition.id] },
          run: start,
        }),
        // A model id names its runtime: this runtime asked for another runtime's model is refused at the call, before a
        // run exists, with the call that runs it there (a run that started only to fail at once told nobody how).
        contribute(agentRun).admit({
          name: `${definition.id}-model`,
          guard: input =>
            input.agent === definition.id
              ? modelVerdict({ threadId: input.threadId, model: input.route?.model ?? input.model })
              : Effect.succeed(Verdict.allow),
        }),
        contribute(runsStart).admit({
          name: `${definition.id}-model`,
          guard: input =>
            input.kind !== kind
              ? Effect.succeed(Verdict.allow)
              : Option.match(decodeTurnInput(input.input), {
                  onNone: () => Effect.succeed(Verdict.allow),
                  onSome: turn => modelVerdict({ threadId: turn.threadId, model: turn.model }),
                }),
        }),
        /**
         * This runtime's row, and — when the caller asked (`includeModels: true`) — this CLI's own model ids on it, read
         * through the account plugin's seam: a picker then offers a (agent, model) pair the CLI can run, instead of a name
         * it may refuse. The read decorates the row this finalize publishes, so it runs after the list exists and never
         * on a plain list, whichever plugin put the row there and whatever an installation without an account plugin
         * answers.
         */
        contribute(agentsList).finalize({
          name: definition.id,
          map: (agents, input) =>
            Effect.gen(function* () {
              // `agent-loop.defaultAgent` selects this runtime's agent by id: add its entry and mark it the default where
              // the caller reads it, leaving every other entry as its own plugin described it.
              const selected = yield* selectedDefaultAgent
              const listed = agents.some(agent => agent.id === definition.id) ? agents : [...agents, { ...info, isDefault: selected === definition.id }]
              const available = yield* installed
              const marked = listed.map(agent => {
                const isDefault = selected === definition.id ? agent.id === definition.id : agent.isDefault
                return agent.id === definition.id ? { ...agent, isDefault, available } : isDefault === agent.isDefault ? agent : { ...agent, isDefault }
              })
              if (input.includeModels !== true) return marked
              const kernel = yield* Kernel
              const knows = Option.isSome(yield* Effect.option(kernel.operation(agentExternalModels.id)))
              if (!knows) return marked
              const catalog = yield* kernel
                .invoke(agentExternalModels, { agent: definition.id, read: input.readModels === true })
                .pipe(Effect.orElseSucceed((): ExternalModelCatalog => ({ choices: [], state: 'unavailable', detail: 'the catalog read failed' })))
              return marked.map(row =>
                row.id === definition.id ? { ...row, modelChoices: catalog.choices, modelCatalog: { state: catalog.state, detail: catalog.detail } } : row,
              )
            }),
        }),
        contribute(agentsGet).around({
          name: definition.id,
          band: 'policy',
          wrap: next => input =>
            input.id === definition.id ? Effect.map(selectedDefaultAgent, selected => ({ ...info, isDefault: selected === definition.id })) : next(input),
        }),
        /**
         * A CLI turn reads its prompt once, at spawn (stdin is closed after it), so its next safe point is the end of the
         * turn: while it runs, the message goes into the thread's queue (`agent.queue.add`, stored before this answers)
         * and is sent as the next turn, resuming the same CLI session, once this one completes, also after a restart. A
         * turn that already ended gets its new turn at once. `now` would need the CLI to accept input mid-turn, which
         * `claude -p` and `codex exec` do not here (plans/work/claude-runtime.md D1).
         */
        contribute(agentSteer).around({
          name: definition.id,
          band: 'policy',
          wrap: next => input =>
            Effect.gen(function* () {
              const kernel = yield* Kernel
              const detail = yield* kernel
                .invoke(runsGet, { runId: input.runId })
                .pipe(Effect.catchTag(runErrorTags, error => (error._tag === 'RunNotFound' ? Effect.succeed(null) : Effect.fail(runsFailure(error)))))
              if (detail === null || detail.kind !== kind) return yield* next(input)
              // Codex cannot take a new prompt mid-turn here; accept it with the same durable queue as plain steering.
              const queuesNow = definition.protocol === codexProtocolId || definition.protocol === codexAppServerProtocol.id
              const mode = queuesNow ? 'next-step' : (input.mode ?? 'next-step')
              // A warm session's running turn reads the message on its live stdin (plans/work/claude-runtime.md S9).
              const warm = activeStates.some(state => state === detail.state) ? ClaudeSessions.turnOf(input.runId) : undefined
              if (warm !== undefined) return yield* steerLive({ runId: input.runId, warm, text: input.text, mode })
              if (mode === 'now')
                return yield* new SteerUnsupported({
                  runId: input.runId,
                  mode,
                  hint: `${definition.id} reads its prompt only when it starts; steer with mode "next-step" (the message starts the next turn), or agent.interrupt the run and send it.`,
                })
              const turn = decodeTurnInput(detail.input)
              if (turn._tag === 'None') return yield* next(input)
              const threadId = turn.value.threadId
              /** The turn that answers the steering message: it keeps the explicit model the journaled turn was asked for. */
              const nextTurn = (thread: string, model: string | undefined): typeof agentRun.input.Type =>
                model === undefined ? { threadId: thread, agent: definition.id } : { threadId: thread, agent: definition.id, model }
              if (activeStates.some(state => state === detail.state)) {
                const queued = yield* kernel.invoke(agentQueueAdd, { threadId, text: input.text }).pipe(
                  Effect.mapError(
                    error =>
                      new AgentLoopFailure({
                        message: `the message could not be stored for the next turn: ${error._tag}`,
                        hint: 'Send it again once the turn ends, or check the agent-loop plugin with notre plugins list.',
                      }),
                  ),
                )
                if (queued.sent !== null) return { runId: queued.sent.runId, mode, delivered: 'new-run' as const }
                return queued.queued === null
                  ? { runId: input.runId, mode, delivered: 'queued' as const }
                  : { runId: input.runId, queuedId: queued.queued.id, mode, delivered: 'queued' as const }
              }
              const message = yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: input.text }] })
              const started = yield* start(nextTurn(threadId, turn.value.model))
              return { runId: started.runId, messageSeq: message.seq, messageId: message.id, mode, delivered: 'new-run' as const }
            }),
        }),
        /**
         * Retrying a turn whose CLI provably never started (its dispatch went through a keeper and no launch was
         * committed) starts the turn again as a new run on the same thread and session: re-driving the failed run would
         * refuse on its own dispatch forever, and nothing ran, so nothing repeats. Like a re-drive, it answers once the new
         * run settled. Any other failed run retries as usual.
         */
        contribute(runsRetry).around({
          name: definition.id,
          band: 'policy',
          wrap: next => input =>
            Effect.gen(function* () {
              const kernel = yield* Kernel
              const detail = yield* kernel.invoke(runsGet, { runId: input.runId })
              if (detail.kind !== kind || detail.state !== 'failed') return yield* next(input)
              const record = yield* kernel.invoke(runsRecord, { runId: input.runId })
              const entry = (name: string) => Option.fromNullishOr(record.entries.find(each => each.name === name))
              const intent = Option.flatMap(entry(intentStep), each => ExternalReceipt.readIntent(each.data))
              const launch = Option.flatMap(entry(launchStep), each => ExternalReceipt.readLaunch(each.data))
              const turn = decodeTurnInput(detail.input)
              if (Option.isNone(intent) || Option.isNone(turn) || ExternalReceipt.mayHaveRun({ intent: intent.value, launch })) return yield* next(input)
              // A turn that ran with no session (a fresh one, as the failure hints print) starts with none again: its message
              // may be one an earlier turn answered, which only a fresh session sends again.
              const resumed: typeof agentRun.input.Type = { threadId: turn.value.threadId, agent: definition.id, wait: true }
              const plain: typeof agentRun.input.Type = turn.value.sessionId === null ? { ...resumed, freshSession: true } : resumed
              const again: typeof agentRun.input.Type = turn.value.model === undefined ? plain : { ...plain, model: turn.value.model }
              const started = yield* start(again).pipe(
                Effect.mapError(
                  error =>
                    new RunStateConflict({
                      runId: input.runId,
                      state: 'failed',
                      // `NothingToRun` carries no message of its own: the reason is never left empty.
                      message: `the turn's CLI never started, and starting it again as a new run failed: ${error.message !== '' ? error.message : error._tag === 'NothingToRun' ? 'no message on the thread is waiting for an answer' : error._tag}`,
                      hint:
                        error.hint ??
                        `Start it yourself: notre ops run agent.run '{"threadId":"${turn.value.threadId}","agent":"${definition.id}","wait":true}'.`,
                    }),
                ),
              )
              return yield* kernel.invoke(runsGet, { runId: started.runId })
            }),
        }),
        /**
         * `runs.cancel` journals a signal the drive reads at its next boundary, which a CLI turn reaches only when its CLI
         * ends: so the CLI of a cancelled turn is stopped here, through the connection this server follows it on, or
         * through its keeper when no drive here follows it (a run cancelled after a restart).
         */
        contribute(runsCancel).finalize({
          name: definition.id,
          map: output =>
            Effect.gen(function* () {
              if (output.run.kind !== kind) return output
              const kill = kills.get(output.run.runId)
              if (kill !== undefined) {
                yield* kill
                return output
              }
              if (keeperHome === null) return output
              const kept = yield* KeeperClient.find({ home: keeperHome, runId: output.run.runId })
              if (Option.isSome(kept)) yield* KeeperClient.stop(kept.value).pipe(Effect.timeout('15 seconds'), Effect.ignore)
              return output
            }).pipe(Effect.provideService(FileSystem.FileSystem, fileSystem), Effect.provideService(Path.Path, path)),
        }),
        contribute(runsRecover).observe({
          name: `${definition.id}-keeper-spools`,
          tap: event => (event._tag === 'Succeeded' ? Effect.andThen(sweepSpools, rearmWakes) : Effect.void),
        }),
        // The native interrupt expects an `agent.turn`; this one handles external turns without replacing it.
        contribute(agentInterrupt).around({
          name: definition.id,
          band: 'policy',
          wrap: next => input =>
            Effect.gen(function* () {
              const kernel = yield* Kernel
              const detail = yield* kernel
                .invoke(runsGet, { runId: input.runId })
                .pipe(Effect.catchTag(runErrorTags, error => (error._tag === 'RunNotFound' ? Effect.succeed(null) : Effect.fail(runsFailure(error)))))
              // Only this agent's runs: another external runtime (or the native loop) handles its own.
              if (detail === null || detail.kind !== kind) return yield* next(input)
              // Record the cancel first: a CLI killed before the signal is journaled could reach the settle boundary
              // and complete the run before the cancel is seen.
              const cancelled = yield* kernel
                .invoke(runsCancel, input.reason === undefined ? { runId: input.runId } : { runId: input.runId, reason: input.reason })
                .pipe(Effect.catchTag(runErrorTags, error => Effect.fail(runsFailure(error))))
              const kill = kills.get(input.runId)
              if (kill !== undefined) yield* kill
              return { runId: input.runId, state: cancelled.run.state }
            }),
        }),
      ]
    }),
  })
