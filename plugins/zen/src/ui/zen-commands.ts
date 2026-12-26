/* oxlint-disable antislop/no-export-bag -- Zen UI Effect commands and subscriptions, exported for the Zen app and its tests */

import { Command, Subscription } from '@effect/ui'
import { agentEvents, agentInterrupt, agentRun, agentSteer, isAgentProgress } from '@notrecode/agent-loop/contracts'
import { agentQueueAdd } from '@notrecode/agent-loop/queue'
import { type PendingApproval, RunStates, runsApprove, runsList, runsReject, runsWatch } from '@notrecode/runs/contracts'
import { messagesWatch, threadsCreate, threadsGet } from '@notrecode/threads/contracts'
import { projectsList } from '@notrecode/threads/projects'
import { Attachments, Pending, PickedFile } from '@notrecode/threads/web/attachments'
import { loadChunk } from '@notrecode/web-plugin/chunk-load'
import { Intent, KernelClient } from '@notrecode/web-plugin/client'
import { describeError } from '@notrecode/web-plugin/errors'
import { PageThemeHost } from '@notrecode/web-plugin/page-theme'
import { registryVersions } from '@notrecode/web-plugin/slot-items'
import { Effect, Match, Option, Schema, Stream } from 'effect'
import { buildFullUrl, buildZenUrl, writeStoredMode, writeZenUiPrefs, ZenUiPrefs } from './zen-mode-pref.ts'
import {
  toZenMessageItem,
  ZenAccountOption,
  ZenApproval,
  ZenMessage,
  ZenSymbolInspection,
  ZenThreadItem,
  ZenWaitingReview,
  ZenWorkspaceMode,
} from './zen-state.ts'
import type { ZenModel } from './zen-state.ts'

type ZenMessageValue = typeof ZenMessage.Type

const failed = (error: unknown): ZenMessageValue => ZenMessage.Failed({ message: describeError(error) })

const approvalOf = (runId: string, pending: PendingApproval | null): typeof ZenApproval.Type | null =>
  pending === null ? null : { runId, key: pending.key, tool: pending.request?.tool ?? '', reason: pending.reason, digest: pending.request?.digest ?? null }

const toZenProject = (project: { readonly path: string; readonly name: string; readonly threads: number; readonly lastUsedAt: number }) => ({
  path: project.path,
  name: project.name,
  threads: project.threads,
  lastUsedAt: project.lastUsedAt,
})

const toZenThread = (thread: {
  readonly id: string
  readonly title: string
  readonly project: string | null
  readonly updatedAt: number
}): typeof ZenThreadItem.Type => ({
  id: thread.id,
  title: thread.title,
  project: thread.project,
  updatedAt: thread.updatedAt,
  state: 'idle',
  waitingOn: '',
  activity: '',
  settled: false,
  unread: false,
  host: '',
})

export class LoadProjects extends Command.Service<LoadProjects>()('zen/LoadProjects', { args: {}, success: ZenMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.map(
      KernelClient,
      client => () =>
        client.invoke(projectsList, { images: false }).pipe(
          Effect.map(({ projects }) => ZenMessage.ProjectsLoaded({ projects: projects.map(toZenProject) })),
          Effect.catch(error => Effect.succeed(failed(error))),
        ),
    ),
  )
}

export class LoadThread extends Command.Service<LoadThread>()('zen/LoadThread', { args: { threadId: Schema.String }, success: ZenMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.map(
      KernelClient,
      client =>
        ({ threadId }: { readonly threadId: string }) =>
          client.invoke(threadsGet, { thread: threadId }).pipe(
            Effect.map(thread => ZenMessage.ActiveThreadLoaded({ thread: toZenThread(thread) })),
            Effect.catch(error => Effect.succeed(failed(error))),
          ),
    ),
  )
}

export class LoadActiveRuns extends Command.Service<LoadActiveRuns>()('zen/LoadActiveRuns', {
  args: { threadId: Schema.String },
  success: ZenMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      KernelClient,
      client =>
        ({ threadId }: { readonly threadId: string }) =>
          client.invoke(runsList, { threadId }).pipe(
            Effect.map(runs => {
              const active = runs.find(run => !RunStates.isTerminal(run.state))
              return active === undefined
                ? ZenMessage.RunCleared()
                : ZenMessage.RunUpdated({ runId: active.runId, state: active.state, approval: approvalOf(active.runId, active.pendingApproval) })
            }),
            Effect.catch(error => Effect.succeed(failed(error))),
          ),
    ),
  )
}

const WaitingReviewRead = Schema.Struct({
  id: Schema.String,
  title: Schema.optionalKey(Schema.String),
  summary: Schema.optionalKey(Schema.String),
  additions: Schema.optionalKey(Schema.Number),
  deletions: Schema.optionalKey(Schema.Number),
  filesCount: Schema.optionalKey(Schema.Number),
  files: Schema.optionalKey(Schema.Number),
})

const WaitingReviewAnswer = Schema.Struct({ review: Schema.NullOr(WaitingReviewRead) })
const decodeWaitingReview = Schema.decodeUnknownOption(WaitingReviewAnswer)

const waitingReviewOf = (raw: Schema.Json): typeof ZenWaitingReview.Type | null => {
  const decoded = decodeWaitingReview(raw)
  if (Option.isNone(decoded)) return null
  const review = decoded.value.review
  if (review === null) return null
  return {
    id: review.id,
    title: review.title ?? '',
    summary: review.summary ?? '',
    additions: review.additions ?? 0,
    deletions: review.deletions ?? 0,
    filesCount: review.filesCount ?? review.files ?? 0,
  }
}

export class LoadWaitingReview extends Command.Service<LoadWaitingReview>()('zen/LoadWaitingReview', {
  args: { threadId: Schema.String },
  success: ZenMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.map(KernelClient, client => ({ threadId }: { readonly threadId: string }) => {
      if (threadId === '') return Effect.succeed(ZenMessage.WaitingReviewLoaded({ threadId, review: null }))
      return client.invokeById('reviews.waiting', { threadId }, { readOnly: true }).pipe(
        Effect.map(raw => ZenMessage.WaitingReviewLoaded({ threadId, review: waitingReviewOf(raw) })),
        Effect.catch(() => Effect.succeed(ZenMessage.WaitingReviewLoaded({ threadId, review: null }))),
      )
    }),
  )
}

const AccountQuotaWindowRead = Schema.Struct({
  usedPercent: Schema.optionalKey(Schema.Number),
  leftPercent: Schema.optionalKey(Schema.Number),
})

const AccountQuotaRead = Schema.Struct({
  exhausted: Schema.optionalKey(Schema.Boolean),
  windows: Schema.optionalKey(Schema.Array(AccountQuotaWindowRead)),
})

const AccountViewRead = Schema.Struct({
  account: Schema.Struct({
    id: Schema.String,
    displayName: Schema.optionalKey(Schema.String),
    enabled: Schema.optionalKey(Schema.Boolean),
  }),
  quota: Schema.optionalKey(Schema.NullOr(AccountQuotaRead)),
})

const AccountFlatRead = Schema.Struct({
  id: Schema.String,
  displayName: Schema.optionalKey(Schema.String),
  enabled: Schema.optionalKey(Schema.Boolean),
  exhausted: Schema.optionalKey(Schema.Boolean),
  leftPercent: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  remainingPercent: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  windows: Schema.optionalKey(Schema.Array(AccountQuotaWindowRead)),
})

const decodeAccountViews = Schema.decodeUnknownOption(Schema.Array(AccountViewRead))
const decodeAccountFlats = Schema.decodeUnknownOption(Schema.Array(AccountFlatRead))

const quotaExhausted = (quota: typeof AccountQuotaRead.Type | null | undefined): boolean => {
  if (quota === null || quota === undefined) return false
  if (quota.exhausted === true) return true
  return (quota.windows ?? []).some(window => {
    if (window.leftPercent !== undefined) return window.leftPercent <= 0
    if (window.usedPercent !== undefined) return window.usedPercent >= 100
    return false
  })
}

const quotaLeftPercent = (quota: typeof AccountQuotaRead.Type | null | undefined): number | null => {
  if (quota === null || quota === undefined) return null
  const values: Array<number> = []
  for (const window of quota.windows ?? []) {
    if (window.leftPercent !== undefined) values.push(Math.max(0, Math.min(100, window.leftPercent)))
    else if (window.usedPercent !== undefined) values.push(Math.max(0, Math.min(100, 100 - window.usedPercent)))
  }
  return values.length === 0 ? null : Math.min(...values)
}

const alternateAccountsOf = (raw: Schema.Json): Array<typeof ZenAccountOption.Type> => {
  const views = decodeAccountViews(raw)
  if (Option.isSome(views)) {
    return views.value
      .filter(view => view.account.enabled !== false && !quotaExhausted(view.quota))
      .map(view => ({
        id: view.account.id,
        displayName: view.account.displayName ?? view.account.id,
        leftPercent: quotaLeftPercent(view.quota),
      }))
  }
  const flats = decodeAccountFlats(raw)
  if (Option.isSome(flats)) {
    return flats.value
      .filter(flat => flat.enabled !== false && flat.exhausted !== true && flat.leftPercent !== 0 && flat.leftPercent !== null && flat.remainingPercent !== 0)
      .map(flat => ({
        id: flat.id,
        displayName: flat.displayName ?? flat.id,
        leftPercent: flat.leftPercent ?? flat.remainingPercent ?? null,
      }))
  }
  return []
}

export class LoadFallbackAccounts extends Command.Service<LoadFallbackAccounts>()('zen/LoadFallbackAccounts', {
  args: {},
  success: ZenMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      KernelClient,
      client => () =>
        client.invokeById('accounts.list', {}, { readOnly: true }).pipe(
          Effect.map(raw => ZenMessage.FallbackAccountsLoaded({ accounts: alternateAccountsOf(raw) })),
          Effect.catch(() => Effect.succeed(ZenMessage.FallbackAccountsLoaded({ accounts: [] }))),
        ),
    ),
  )
}

const HoverAnswer = Schema.Struct({
  markdown: Schema.optionalKey(Schema.NullOr(Schema.String)),
  note: Schema.optionalKey(Schema.NullOr(Schema.String)),
  hint: Schema.optionalKey(Schema.NullOr(Schema.String)),
})

const NavigationLocation = Schema.Struct({
  path: Schema.String,
  line: Schema.Int,
})

const DefinitionAnswer = Schema.Struct({
  locations: Schema.optionalKey(Schema.Array(NavigationLocation)),
  note: Schema.optionalKey(Schema.NullOr(Schema.String)),
  hint: Schema.optionalKey(Schema.NullOr(Schema.String)),
})

const ReferenceFileRead = Schema.Struct({
  path: Schema.String,
  references: Schema.Array(
    Schema.Struct({
      line: Schema.Int,
      preview: Schema.optionalKey(Schema.String),
    }),
  ),
})

const ReferencesAnswer = Schema.Struct({
  files: Schema.optionalKey(Schema.Array(ReferenceFileRead)),
  note: Schema.optionalKey(Schema.NullOr(Schema.String)),
  hint: Schema.optionalKey(Schema.NullOr(Schema.String)),
})

const decodeHover = Schema.decodeUnknownOption(HoverAnswer)
const decodeDefinition = Schema.decodeUnknownOption(DefinitionAnswer)
const decodeReferences = Schema.decodeUnknownOption(ReferencesAnswer)

interface InspectSymbolInput {
  readonly threadId: string
  readonly file: string
  readonly line: number
  readonly col: number
  readonly name: string
  readonly side: 'head' | 'base'
}

const nonEmpty = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim() ?? ''
  return trimmed === '' ? null : trimmed
}

const inspectSymbol = Effect.fn('inspect symbol')(function* (client: typeof KernelClient.Service, input: InspectSymbolInput) {
  const position = {
    source: { _tag: 'Thread', thread: input.threadId },
    side: input.side,
    path: input.file,
    line: input.line,
    col: input.col,
  }
  const [hoverResult, definitionResult, referencesResult] = yield* Effect.all(
    [
      client.invokeById('code.hover', position, { readOnly: true }).pipe(Effect.option),
      client.invokeById('code.definition', position, { readOnly: true }).pipe(Effect.option),
      client.invokeById('code.references', position, { readOnly: true }).pipe(Effect.option),
    ],
    { concurrency: 'unbounded' },
  )
  const hoverAnswer = Option.isSome(hoverResult) ? decodeHover(hoverResult.value) : Option.none()
  const definitionAnswer = Option.isSome(definitionResult) ? decodeDefinition(definitionResult.value) : Option.none()
  const referencesAnswer = Option.isSome(referencesResult) ? decodeReferences(referencesResult.value) : Option.none()

  const hover = Option.isSome(hoverAnswer) ? nonEmpty(hoverAnswer.value.markdown) : null
  const note =
    (Option.isSome(hoverAnswer) ? nonEmpty(hoverAnswer.value.note) : null) ??
    (Option.isSome(definitionAnswer) ? nonEmpty(definitionAnswer.value.note) : null) ??
    (Option.isSome(referencesAnswer) ? nonEmpty(referencesAnswer.value.note) : null)
  const hint =
    (Option.isSome(hoverAnswer) ? nonEmpty(hoverAnswer.value.hint) : null) ??
    (Option.isSome(definitionAnswer) ? nonEmpty(definitionAnswer.value.hint) : null) ??
    (Option.isSome(referencesAnswer) ? nonEmpty(referencesAnswer.value.hint) : null)
  const firstLocation = Option.isSome(definitionAnswer) ? definitionAnswer.value.locations?.[0] : undefined
  const definition = firstLocation === undefined ? null : { path: firstLocation.path, line: firstLocation.line }
  const references = Option.isSome(referencesAnswer)
    ? (referencesAnswer.value.files ?? []).flatMap(file =>
        file.references.map(reference => ({
          path: file.path,
          line: reference.line,
          preview: reference.preview ?? '',
        })),
      )
    : []
  const untrustedFork = [note, hint].some(text => text !== null && /untrusted|fork/iu.test(text))

  const inspection: typeof ZenSymbolInspection.Type = {
    name: input.name,
    file: input.file,
    line: input.line,
    side: input.side,
    loading: false,
    hover,
    note,
    hint,
    definition,
    references,
    untrustedFork,
  }
  return inspection
})

export class InspectSymbol extends Command.Service<InspectSymbol>()('zen/InspectSymbol', {
  args: { threadId: Schema.String, file: Schema.String, line: Schema.Int, col: Schema.Int, name: Schema.String, side: Schema.Literals(['head', 'base']) },
  success: ZenMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      KernelClient,
      client => (input: InspectSymbolInput) => inspectSymbol(client, input).pipe(Effect.map(inspection => ZenMessage.SymbolInspectionUpdated({ inspection }))),
    ),
  )
}

export class TrustForkHead extends Command.Service<TrustForkHead>()('zen/TrustForkHead', {
  args: { threadId: Schema.String, file: Schema.String, line: Schema.Int, col: Schema.Int, name: Schema.String, side: Schema.Literals(['head', 'base']) },
  success: ZenMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      KernelClient,
      client => (input: InspectSymbolInput) =>
        client.invokeById('vcs.source.trust', { source: { _tag: 'ChangeSet', thread: input.threadId }, confirm: true }).pipe(
          Effect.catch(() => Effect.succeed(null)),
          Effect.flatMap(() => inspectSymbol(client, input)),
          Effect.map(inspection => ZenMessage.SymbolInspectionUpdated({ inspection })),
        ),
    ),
  )
}

const VcsFileAnswer = Schema.Struct({
  path: Schema.String,
  text: Schema.String,
  binary: Schema.optionalKey(Schema.Boolean),
  truncated: Schema.optionalKey(Schema.Boolean),
})
const decodeVcsFile = Schema.decodeUnknownOption(VcsFileAnswer)

export class ReadExternalFile extends Command.Service<ReadExternalFile>()('zen/ReadExternalFile', {
  args: { project: Schema.String, threadId: Schema.String, path: Schema.String, line: Schema.Int },
  success: ZenMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      KernelClient,
      client =>
        ({ project, threadId, path, line }: { readonly project: string; readonly threadId: string; readonly path: string; readonly line: number }) =>
          client.invokeById('vcs.file', { root: project, thread: threadId, revision: '@', path }, { readOnly: true }).pipe(
            Effect.map(raw =>
              Option.match(decodeVcsFile(raw), {
                onNone: () => ZenMessage.ExternalFileLoaded({ path, text: '', line, note: 'Could not read this file.' }),
                onSome: file =>
                  ZenMessage.ExternalFileLoaded({
                    path: file.path,
                    text: file.text,
                    line,
                    note: file.binary === true ? 'Binary file cannot be previewed.' : file.truncated === true ? 'File truncated to 1 MB.' : null,
                  }),
              }),
            ),
            Effect.catch(error => Effect.succeed(ZenMessage.ExternalFileLoaded({ path, text: '', line, note: describeError(error) }))),
          ),
    ),
  )
}

const attachmentIo = loadChunk(() => import('@notrecode/threads/web/attachment-io'))

const uploadImages = (client: KernelClient['Service'], input: { readonly threadId: string; readonly attachments: ReadonlyArray<Pending> }) =>
  input.attachments.length === 0
    ? Effect.succeed([])
    : Effect.all([attachmentIo, Effect.sync(Intent.fresh)]).pipe(
        Effect.flatMap(([io, correlationId]) => io.uploadAttachments(client, { threadId: input.threadId, files: input.attachments, correlationId })),
      )

export class ReadImages extends Command.Service<ReadImages>()('zen/ReadImages', { args: { files: Schema.Array(PickedFile) }, success: ZenMessage }) {
  static readonly layer = this.toLayer(
    Effect.map(
      KernelClient,
      client =>
        ({ files }: { readonly files: ReadonlyArray<globalThis.File> }) =>
          attachmentIo.pipe(
            Effect.flatMap(io => io.readFiles(client, files, { deferUpload: true })),
            Effect.map(read =>
              ZenMessage.ImagesRead({
                items: read.items.filter(item => Attachments.isImage(item.mediaType)),
                skipped: [...read.tooLarge, ...read.unreadable, ...read.items.filter(item => !Attachments.isImage(item.mediaType)).map(item => item.name)],
              }),
            ),
            Effect.catch(error => Effect.succeed(failed(error))),
          ),
    ),
  )
}

export class SendPrompt extends Command.Service<SendPrompt>()('zen/SendPrompt', {
  args: {
    threadId: Schema.String,
    text: Schema.String,
    newThreadProject: Schema.String,
    workspaceMode: ZenWorkspaceMode,
    branch: Schema.String,
    model: Schema.optionalKey(Schema.String),
    account: Schema.optionalKey(Schema.String),
    effort: Schema.optionalKey(Schema.String),
    attachments: Schema.Array(Pending),
  },
  success: ZenMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      KernelClient,
      client =>
        ({
          threadId,
          text,
          newThreadProject,
          workspaceMode,
          branch,
          model,
          account,
          effort,
          attachments,
        }: {
          readonly threadId: string
          readonly text: string
          readonly newThreadProject: string
          readonly workspaceMode: typeof ZenWorkspaceMode.Type
          readonly branch: string
          readonly model?: string
          readonly account?: string
          readonly effort?: string
          readonly attachments: ReadonlyArray<Pending>
        }) => {
          const parsedEffort = effort === 'low' || effort === 'medium' || effort === 'high' ? effort : null
          const trimmedModel = (model ?? '').trim()
          const trimmedAccount = (account ?? '').trim()
          const routeOptions =
            trimmedModel !== ''
              ? {
                  route: {
                    model: trimmedModel,
                    account: trimmedAccount === '' ? null : trimmedAccount,
                    effort: parsedEffort,
                    ...(trimmedAccount === '' ? {} : { pickedBy: 'person' as const }),
                  },
                }
              : {}
          const runWithImages = (targetId: string) =>
            uploadImages(client, { threadId: targetId, attachments }).pipe(
              Effect.flatMap(refs =>
                client.invoke(agentRun, {
                  threadId: targetId,
                  message: { parts: [...(text === '' ? [] : [{ _tag: 'Text' as const, text }]), ...refs] },
                  ...routeOptions,
                }),
              ),
            )
          const start = (targetId: string, threadTitle: string, threadProject: string | null) =>
            runWithImages(targetId).pipe(Effect.map(run => ZenMessage.PromptStarted({ threadId: targetId, threadTitle, threadProject, runId: run.runId })))

          if (threadId !== '') {
            return runWithImages(threadId).pipe(
              Effect.flatMap(run =>
                client.invoke(threadsGet, { thread: threadId }).pipe(
                  Effect.map(thread => ZenMessage.PromptStarted({ threadId, threadTitle: thread.title, threadProject: thread.project, runId: run.runId })),
                  Effect.catch(() => Effect.succeed(ZenMessage.PromptStarted({ threadId, threadTitle: '', threadProject: null, runId: run.runId }))),
                ),
              ),
              Effect.catch(error => Effect.succeed(failed(error))),
            )
          }

          const title = text.trim().slice(0, 60).trim() || 'New chat'
          const createInput =
            newThreadProject === '__none__' ? { title, folder: 'none' as const } : newThreadProject === '' ? { title } : { title, project: newThreadProject }
          return client.invoke(threadsCreate, createInput).pipe(
            Effect.flatMap(thread => {
              const createWorkspace =
                workspaceMode === 'workspace' && newThreadProject !== '__none__'
                  ? client
                      .invokeById('workspaces.create', {
                        thread: thread.id,
                        ...(newThreadProject !== '' ? { project: newThreadProject } : {}),
                        ...(branch !== '' ? { base: branch } : {}),
                      })
                      .pipe(Effect.timeoutOption('8 seconds'), Effect.ignore)
                  : Effect.void
              return createWorkspace.pipe(Effect.andThen(start(thread.id, thread.title, thread.project)))
            }),
            Effect.catch(error => Effect.succeed(failed(error))),
          )
        },
    ),
  )
}

export class SteerRun extends Command.Service<SteerRun>()('zen/SteerRun', {
  args: { runId: Schema.String, threadId: Schema.String, text: Schema.String, attachments: Schema.Array(Pending) },
  success: ZenMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      KernelClient,
      client =>
        ({
          runId,
          threadId,
          text,
          attachments,
        }: {
          readonly runId: string
          readonly threadId: string
          readonly text: string
          readonly attachments: ReadonlyArray<Pending>
        }) =>
          uploadImages(client, { threadId, attachments }).pipe(
            Effect.flatMap(refs => client.invoke(agentSteer, { runId, text, ...(refs.length === 0 ? {} : { attachments: refs }) })),
            Effect.as(ZenMessage.SteerSent({ runId })),
            Effect.catch(error => Effect.succeed(failed(error))),
          ),
    ),
  )
}

export class QueueMessage extends Command.Service<QueueMessage>()('zen/QueueMessage', {
  args: { threadId: Schema.String, text: Schema.String, attachments: Schema.Array(Pending) },
  success: ZenMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      KernelClient,
      client =>
        ({ threadId, text, attachments }: { readonly threadId: string; readonly text: string; readonly attachments: ReadonlyArray<Pending> }) =>
          Effect.all([uploadImages(client, { threadId, attachments }), Effect.sync(Intent.fresh)]).pipe(
            Effect.flatMap(([refs, clientId]) =>
              client.invoke(agentQueueAdd, { threadId, text, clientId, ...(refs.length === 0 ? {} : { attachments: refs }) }),
            ),
            Effect.as(ZenMessage.MessageQueued()),
            Effect.catch(error => Effect.succeed(failed(error))),
          ),
    ),
  )
}

export class InterruptRun extends Command.Service<InterruptRun>()('zen/InterruptRun', { args: { runId: Schema.String }, success: ZenMessage }) {
  static readonly layer = this.toLayer(
    Effect.map(
      KernelClient,
      client =>
        ({ runId }: { readonly runId: string }) =>
          client.invoke(agentInterrupt, { runId }).pipe(
            Effect.as(ZenMessage.InterruptDone()),
            Effect.catch(error => Effect.succeed(failed(error))),
          ),
    ),
  )
}

export class ApproveRun extends Command.Service<ApproveRun>()('zen/ApproveRun', {
  args: { runId: Schema.String, key: Schema.String, digest: Schema.NullOr(Schema.String), remember: Schema.Boolean },
  success: ZenMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      KernelClient,
      client =>
        ({ runId, key, digest, remember }: { readonly runId: string; readonly key: string; readonly digest: string | null; readonly remember: boolean }) => {
          const base = { runId, approval: key }
          const input =
            digest === null
              ? remember
                ? { ...base, remember: 'thread' as const }
                : base
              : remember
                ? { ...base, request: digest, remember: 'thread' as const }
                : { ...base, request: digest }
          return client.invoke(runsApprove, input).pipe(
            Effect.as(ZenMessage.ApprovalSettled({ error: null })),
            Effect.catch(error => Effect.succeed(ZenMessage.ApprovalSettled({ error: describeError(error) }))),
          )
        },
    ),
  )
}

export class RejectRun extends Command.Service<RejectRun>()('zen/RejectRun', {
  args: { runId: Schema.String, key: Schema.String, digest: Schema.NullOr(Schema.String) },
  success: ZenMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.map(KernelClient, client => ({ runId, key, digest }: { readonly runId: string; readonly key: string; readonly digest: string | null }) => {
      const base = { runId, approval: key }
      return client.invoke(runsReject, digest === null ? base : { ...base, request: digest }).pipe(
        Effect.as(ZenMessage.ApprovalSettled({ error: null })),
        Effect.catch(error => Effect.succeed(ZenMessage.ApprovalSettled({ error: describeError(error) }))),
      )
    }),
  )
}

export class PaintTheme extends Command.Service<PaintTheme>()('zen/PaintTheme', {
  args: { mode: Schema.Literals(['system', 'light', 'dark']) },
  success: ZenMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      PageThemeHost,
      host =>
        ({ mode }: { readonly mode: 'system' | 'light' | 'dark' }) =>
          host.paint({ mode }).pipe(Effect.as(ZenMessage.ThemePainted({ mode }))),
    ),
  )
}

export class SaveZenPrefs extends Command.Service<SaveZenPrefs>()('zen/SaveZenPrefs', {
  args: { prefs: ZenUiPrefs },
  success: ZenMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ prefs }: { readonly prefs: typeof ZenUiPrefs.Type }) =>
      Effect.sync(() => writeZenUiPrefs(prefs)).pipe(Effect.as(ZenMessage.DismissedError())),
    ),
  )
}

export class SaveDefaultZenMode extends Command.Service<SaveDefaultZenMode>()('zen/SaveDefaultZenMode', {
  args: { enabled: Schema.Boolean },
  success: ZenMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ enabled }: { readonly enabled: boolean }) =>
      Effect.sync(() => writeStoredMode(enabled ? 'zen' : 'full')).pipe(Effect.as(ZenMessage.DismissedError())),
    ),
  )
}

const openFull = (threadId: string): void => {
  writeStoredMode('full')
  if (typeof globalThis.location === 'undefined') return
  try {
    globalThis.location.assign(buildFullUrl({ search: globalThis.location.search, threadId }))
  } catch {
    return
  }
}

export class NavigateFull extends Command.Service<NavigateFull>()('zen/NavigateFull', { args: { threadId: Schema.String }, success: ZenMessage }) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ threadId }: { readonly threadId: string }) => Effect.sync(() => openFull(threadId)).pipe(Effect.as(ZenMessage.DismissedError()))),
  )
}

const syncThreadUrl = (threadId: string): void => {
  if (typeof globalThis.history === 'undefined' || typeof globalThis.location === 'undefined') return
  try {
    globalThis.history.replaceState(null, '', buildZenUrl({ search: globalThis.location.search, threadId }))
  } catch {
    return
  }
}

export class SyncThreadUrl extends Command.Service<SyncThreadUrl>()('zen/SyncThreadUrl', { args: { threadId: Schema.String }, success: ZenMessage }) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ threadId }: { readonly threadId: string }) => Effect.sync(() => syncThreadUrl(threadId)).pipe(Effect.as(ZenMessage.DismissedError()))),
  )
}

export const zenCommandLayers = [
  LoadProjects.layer,
  LoadThread.layer,
  LoadActiveRuns.layer,
  LoadWaitingReview.layer,
  LoadFallbackAccounts.layer,
  InspectSymbol.layer,
  TrustForkHead.layer,
  ReadExternalFile.layer,
  ReadImages.layer,
  SendPrompt.layer,
  SteerRun.layer,
  QueueMessage.layer,
  InterruptRun.layer,
  ApproveRun.layer,
  RejectRun.layer,
  PaintTheme.layer,
  SaveZenPrefs.layer,
  SaveDefaultZenMode.layer,
  NavigateFull.layer,
  SyncThreadUrl.layer,
]

const connectionChanges = (): Stream.Stream<ZenMessageValue, never, KernelClient> =>
  Stream.unwrap(KernelClient.use(client => Effect.succeed(client.status.pipe(Stream.map(status => ZenMessage.ConnectionChanged({ status }))))))

const messagesFor = (threadId: string): Stream.Stream<ZenMessageValue, never, KernelClient> =>
  Stream.unwrap(
    KernelClient.use(client =>
      Effect.succeed(
        client.stream(messagesWatch, { thread: threadId, tail: 50, view: 'page' }).pipe(
          Stream.map(event =>
            event._tag === 'Snapshot'
              ? ZenMessage.MessagesSnapshot({ threadId: event.thread, messages: event.messages.map(toZenMessageItem) })
              : ZenMessage.MessageDelta({ threadId, message: toZenMessageItem(event.message) }),
          ),
          Stream.catch(() => Stream.empty),
        ),
      ),
    ),
  )

const eventsFor = (threadId: string): Stream.Stream<ZenMessageValue, never, KernelClient> =>
  Stream.unwrap(
    KernelClient.use(client =>
      Effect.succeed(
        client.stream(agentEvents, { threadId }).pipe(
          Stream.filter(isAgentProgress),
          Stream.map(({ event }): ZenMessageValue | null =>
            Match.valueTags(event, {
              StepStarted: () => null,
              TextDelta: event => ZenMessage.StreamTextDelta({ runId: event.runId, step: event.step, delta: event.delta }),
              ReasoningDelta: () => null,
              PartialDropped: event => ZenMessage.StreamPartialDropped({ runId: event.runId, step: event.step }),
              ToolCalled: event => ZenMessage.StreamToolCalled({ runId: event.runId, step: event.step, callId: event.callId, tool: event.operationId }),
              ToolFinished: event => ZenMessage.StreamToolFinished({ runId: event.runId, step: event.step, callId: event.callId, isError: event.isError }),
              ApprovalNeeded: () => null,
              Compacted: () => null,
              StepFinished: () => null,
              TurnFinished: event => ZenMessage.StreamTurnEnded({ runId: event.runId }),
              SteerDelivery: () => null,
              Interrupted: event => ZenMessage.StreamTurnEnded({ runId: event.runId }),
            }),
          ),
          Stream.filter((message): message is ZenMessageValue => message !== null),
          Stream.catch(() => Stream.empty),
        ),
      ),
    ),
  )

const runsFor = (threadId: string): Stream.Stream<ZenMessageValue, never, KernelClient> =>
  Stream.unwrap(
    KernelClient.use(client =>
      Effect.succeed(
        client.stream(runsWatch, { threadId }).pipe(
          Stream.map((entry): ZenMessageValue | null => {
            const event = entry.event
            if (event._tag !== 'Lifecycle') return null
            if (RunStates.isTerminal(event.state)) {
              const reason = event.reason ?? ''
              return event.state === 'failed' && reason !== '' ? ZenMessage.RunFailed({ message: reason }) : ZenMessage.RunCleared()
            }
            return ZenMessage.RunUpdated({ runId: entry.runId, state: event.state, approval: approvalOf(entry.runId, event.pendingApproval) })
          }),
          Stream.filter((message): message is ZenMessageValue => message !== null),
          Stream.catch(() => Stream.empty),
        ),
      ),
    ),
  )

export const zenSubscriptions = (model: typeof ZenModel.Type): ReadonlyArray<Subscription.Subscription<ZenMessageValue, KernelClient>> => [
  Subscription.make('zen/connection', connectionChanges()),
  Subscription.make('zen/registry', registryVersions.pipe(Stream.map(version => ZenMessage.RegistryChanged({ version })))),
  ...(model.activeThreadId === ''
    ? []
    : [
        Subscription.make(`zen/messages/${model.activeThreadId}`, messagesFor(model.activeThreadId)),
        Subscription.make(`zen/events/${model.activeThreadId}`, eventsFor(model.activeThreadId)),
        Subscription.make(`zen/runs/${model.activeThreadId}`, runsFor(model.activeThreadId)),
      ]),
]
