/* oxlint-disable antislop/no-export-bag -- Zen UI state schema and pure reducers */

import { UiSchema } from '@effect/ui'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'
import type { Message as ThreadMessage } from '@notrecode/threads/contracts'
import { Pending, PickedFile } from '@notrecode/threads/web/attachments'
import { Schema } from 'effect'
import { defaultZenUiPrefs, ZenUiPrefs, type ZenUiPrefsValue } from './zen-mode-pref.ts'
import { ZenAnnotation } from './zen-annotations.ts'

export const ZenProject = Schema.Struct({
  path: Schema.String,
  name: Schema.String,
  threads: Schema.Int,
  lastUsedAt: Schema.Int,
})

const ZenViewScreen = Schema.Literals(['tabs', 'thread'])

const ZenStatusFilter = Schema.Literals(['all', 'working', 'waiting', 'settled'])

const ZenPrFilter = Schema.Literals(['open', 'all'])

export const ZenWorkspaceMode = Schema.Literals(['checkout', 'workspace'])

export const ZenThreadFact = Schema.Struct({
  state: Schema.Literals(['idle', 'working', 'waiting', 'failed']),
  waitingOn: Schema.String,
  activity: Schema.String,
  settled: Schema.Boolean,
  unread: Schema.Boolean,
  host: Schema.String,
})

export const ZenThreadItem = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  project: Schema.NullOr(Schema.String),
  updatedAt: Schema.Int,
  state: Schema.Literals(['idle', 'working', 'waiting', 'failed']),
  waitingOn: Schema.String,
  activity: Schema.String,
  settled: Schema.Boolean,
  unread: Schema.Boolean,
  host: Schema.String,
})

export const ZenToolNote = Schema.Struct({
  callId: Schema.String,
  tool: Schema.String,
  status: Schema.Literals(['running', 'done', 'error']),
  input: Schema.String,
  output: Schema.String,
  isError: Schema.Boolean,
})

const ZenExtensionPart = Schema.Struct({
  kind: Schema.String,
  data: Schema.String,
  text: Schema.String,
})

export const ZenMessageItem = Schema.Struct({
  id: Schema.String,
  seq: Schema.Int,
  role: Schema.Literals(['user', 'assistant']),
  authorLabel: Schema.String,
  text: Schema.String,
  /** The names of the files a person attached to the message. */
  attachmentNames: Schema.Array(Schema.String),
  tools: Schema.Array(ZenToolNote),
  extensions: Schema.Array(ZenExtensionPart),
  at: Schema.Int,
})

export const ZenApproval = Schema.Struct({
  runId: Schema.String,
  key: Schema.String,
  tool: Schema.String,
  reason: Schema.String,
  digest: Schema.NullOr(Schema.String),
})

export const ZenPrItem = Schema.Struct({
  id: Schema.String,
  repo: Schema.String,
  number: Schema.Int,
  title: Schema.String,
  url: Schema.NullOr(Schema.String),
  state: Schema.String,
  phase: Schema.String,
  head: Schema.NullOr(Schema.String),
  checks: Schema.Literals(['none', 'pending', 'passing', 'failing']),
  failingChecks: Schema.Array(Schema.String),
  review: Schema.NullOr(Schema.String),
  summary: Schema.String,
  threadId: Schema.String,
  updatedAt: Schema.NullOr(Schema.Int),
})

export const ZenQuotaWindow = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  kind: Schema.String,
  leftPercent: Schema.Number,
  resetsAt: Schema.NullOr(Schema.Int),
  windowMinutes: Schema.NullOr(Schema.Int),
})

export const ZenAccountUsage = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  displayName: Schema.String,
  enabled: Schema.Boolean,
  authState: Schema.String,
  plan: Schema.NullOr(Schema.String),
  state: Schema.String,
  exhausted: Schema.Boolean,
  windows: Schema.Array(ZenQuotaWindow),
})

const ZenStreaming = Schema.Struct({
  runId: Schema.String,
  step: Schema.Int,
  text: Schema.String,
  tools: Schema.Array(ZenToolNote),
})

const ZenThemeMode = Schema.Literals(['system', 'light', 'dark'])
const ZenConnectionStatus = Schema.Literals(['connected', 'reconnecting', 'closed'])
const ZenReaderMode = Schema.Literals(['code', 'files', 'outline', 'review'])
const ZenReviewDecision = Schema.Literals(['request-changes', 'accept', 'reject'])

const ZenSymbolDefinition = Schema.Struct({
  path: Schema.String,
  line: Schema.Int,
})

const ZenSymbolReference = Schema.Struct({
  path: Schema.String,
  line: Schema.Int,
  preview: Schema.String,
})

export const ZenSymbolInspection = Schema.Struct({
  name: Schema.String,
  file: Schema.String,
  line: Schema.Int,
  side: Schema.Literals(['head', 'base']),
  loading: Schema.Boolean,
  hover: Schema.NullOr(Schema.String),
  note: Schema.NullOr(Schema.String),
  hint: Schema.NullOr(Schema.String),
  definition: Schema.NullOr(ZenSymbolDefinition),
  references: Schema.Array(ZenSymbolReference),
  untrustedFork: Schema.Boolean,
})

const ZenSymbolTarget = Schema.Struct({
  file: Schema.String,
  line: Schema.Int,
  col: Schema.Int,
  name: Schema.String,
  side: Schema.Literals(['head', 'base']),
})

const ZenReaderLocation = Schema.Struct({
  file: Schema.String,
  line: Schema.Int,
})

const ZenExternalFile = Schema.Struct({
  path: Schema.String,
  text: Schema.String,
  line: Schema.Int,
  loading: Schema.Boolean,
  note: Schema.NullOr(Schema.String),
})

export const ZenWaitingReview = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  summary: Schema.String,
  additions: Schema.Int,
  deletions: Schema.Int,
  filesCount: Schema.Int,
})

export const ZenAccountOption = Schema.Struct({
  id: Schema.String,
  displayName: Schema.String,
  leftPercent: Schema.optionalKey(Schema.NullOr(Schema.Number)),
})

export const ZenModel = Schema.Struct({
  activeTab: Schema.String,
  registryVersion: Schema.Int,
  screen: ZenViewScreen,
  projects: Schema.Array(ZenProject),
  projectsLoaded: Schema.Boolean,
  newThreadProject: Schema.String,
  projectPickerOpen: Schema.Boolean,
  projectQuery: Schema.String,
  selectedHost: Schema.String,
  workspaceMode: ZenWorkspaceMode,
  selectedBranch: Schema.String,
  activeThreadId: Schema.String,
  activeThreadTitle: Schema.String,
  activeThreadProject: Schema.NullOr(Schema.String),
  messages: Schema.Array(ZenMessageItem),
  messagesLoading: Schema.Boolean,
  streaming: Schema.NullOr(ZenStreaming),
  activeRunId: Schema.NullOr(Schema.String),
  runState: Schema.NullOr(Schema.String),
  pendingApproval: Schema.NullOr(ZenApproval),
  approvalBusy: Schema.Boolean,
  diffOpen: Schema.Boolean,
  diffLoading: Schema.Boolean,
  diffPatch: Schema.NullOr(Schema.String),
  diffError: Schema.NullOr(Schema.String),
  selectedModel: Schema.String,
  selectedAccount: Schema.String,
  selectedEffort: Schema.String,
  readerMode: ZenReaderMode,
  readerFile: Schema.String,
  readerHighlightLine: Schema.NullOr(Schema.Int),
  readerViewed: Schema.Array(Schema.String),
  readerQuery: Schema.String,
  readerExternalFile: Schema.NullOr(ZenExternalFile),
  readerBackStack: Schema.Array(ZenReaderLocation),
  symbolInspection: Schema.NullOr(ZenSymbolInspection),
  symbolTarget: Schema.NullOr(ZenSymbolTarget),
  previewOpen: Schema.Boolean,
  previewLoading: Schema.Boolean,
  previewUrl: Schema.NullOr(Schema.String),
  previewTitle: Schema.String,
  previewError: Schema.NullOr(Schema.String),
  previewReloadNonce: Schema.Int,
  waitingReview: Schema.NullOr(ZenWaitingReview),
  fallbackAccounts: Schema.Array(ZenAccountOption),
  annotations: Schema.Array(ZenAnnotation),
  annotationsOpen: Schema.Boolean,
  inspectedAnnotationId: Schema.NullOr(Schema.String),
  editingAnnotationId: Schema.NullOr(Schema.String),
  annotateTarget: Schema.NullOr(
    Schema.Struct({
      quote: Schema.String,
      file: Schema.NullOr(Schema.String),
      line: Schema.NullOr(Schema.Int),
      messageId: Schema.NullOr(Schema.String),
    }),
  ),
  annotateDraft: Schema.String,
  composerFocused: Schema.Boolean,
  prefs: ZenUiPrefs,
  defaultZenOnPhone: Schema.Boolean,
  draft: Schema.String,
  /** Pictures read into the composer, uploaded with the next message. */
  attachments: Schema.Array(Pending),
  /** Messages queued for after the running turn (`agent.queue.add`) and not yet sent as a turn. */
  queued: Schema.Int,
  sending: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  themeMode: ZenThemeMode,
  connectionStatus: ZenConnectionStatus,
})

export const ZenMessage = UiSchema.TaggedEnum({
  ProjectsLoaded: { projects: Schema.Array(ZenProject) },
  ActiveThreadLoaded: { thread: ZenThreadItem },
  MessagesSnapshot: { threadId: Schema.String, messages: Schema.Array(ZenMessageItem) },
  MessageDelta: { threadId: Schema.String, message: ZenMessageItem },
  StreamTextDelta: { runId: Schema.String, step: Schema.Int, delta: Schema.String },
  StreamToolCalled: { runId: Schema.String, step: Schema.Int, callId: Schema.String, tool: Schema.String },
  StreamToolFinished: { runId: Schema.String, step: Schema.Int, callId: Schema.String, isError: Schema.Boolean },
  StreamPartialDropped: { runId: Schema.String, step: Schema.Int },
  StreamTurnEnded: { runId: Schema.String },
  RunUpdated: { runId: Schema.String, state: Schema.String, approval: Schema.NullOr(ZenApproval) },
  RunCleared: {},
  RunFailed: { message: Schema.String },
  PromptStarted: { threadId: Schema.String, threadTitle: Schema.String, threadProject: Schema.NullOr(Schema.String), runId: Schema.String },
  SteerSent: { runId: Schema.String },
  MessageQueued: {},
  InterruptDone: {},
  ApprovalSettled: { error: Schema.NullOr(Schema.String) },
  Failed: { message: Schema.String },
  ConnectionChanged: { status: ZenConnectionStatus },
  ThemePainted: { mode: ZenThemeMode },
  RegistryChanged: { version: Schema.Int },
  SelectedTab: { tab: Schema.String },
  ReturnedToTabs: {},
  SelectedThread: { threadId: Schema.String, title: Schema.String, project: Schema.NullOr(Schema.String) },
  StartedNewChat: { project: Schema.optionalKey(Schema.String), draft: Schema.optionalKey(Schema.String) },
  ToggledProjectPicker: { open: Schema.Boolean },
  TypedProjectQuery: { query: Schema.String },
  SelectedNewThreadProject: { project: Schema.String },
  SelectedHost: { host: Schema.String },
  SelectedWorkspaceOption: { mode: ZenWorkspaceMode, branch: Schema.String },
  UpdatedDiffState: { open: Schema.Boolean, loading: Schema.Boolean, patch: Schema.NullOr(Schema.String), error: Schema.NullOr(Schema.String) },
  ClosedDiff: {},
  UpdatedPreviewState: {
    open: Schema.Boolean,
    loading: Schema.Boolean,
    url: Schema.NullOr(Schema.String),
    title: Schema.String,
    error: Schema.NullOr(Schema.String),
  },
  ReloadedPreview: {},
  ClosedPreview: {},
  RequestedStartDev: {},
  WaitingReviewLoaded: { threadId: Schema.String, review: Schema.NullOr(ZenWaitingReview) },
  FallbackAccountsLoaded: { accounts: Schema.Array(ZenAccountOption) },
  InspectSymbolRequested: { file: Schema.String, line: Schema.Int, col: Schema.Int, name: Schema.String, side: Schema.Literals(['head', 'base']) },
  SymbolInspectionUpdated: { inspection: Schema.NullOr(ZenSymbolInspection) },
  DismissedSymbol: {},
  TrustForkRequested: {},
  JumpedToLocation: { path: Schema.String, line: Schema.Int, inPatch: Schema.Boolean },
  ExternalFileLoaded: { path: Schema.String, text: Schema.String, line: Schema.Int, note: Schema.NullOr(Schema.String) },
  ReturnedFromJump: {},
  TypedReaderQuery: { query: Schema.String },
  ContinuedWithAccount: { accountId: Schema.String },
  SelectedModel: { model: Schema.String, account: Schema.optionalKey(Schema.String), effort: Schema.String },
  ChangedReaderMode: { mode: ZenReaderMode },
  SelectedReaderFile: { path: Schema.String },
  ToggledReaderViewed: { path: Schema.String },
  StartedAnnotation: {
    quote: Schema.String,
    file: Schema.NullOr(Schema.String),
    line: Schema.NullOr(Schema.Int),
    messageId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  },
  InspectedAnnotation: { id: Schema.NullOr(Schema.String) },
  StartedEditAnnotation: { id: Schema.String },
  TypedAnnotationDraft: { text: Schema.String },
  CancelledAnnotation: {},
  AddedAnnotation: {},
  ToggledAnnotationsBar: {},
  DeletedAnnotation: { id: Schema.String },
  DeletedAllAnnotations: {},
  ComposerFocusChanged: { focused: Schema.Boolean },
  SubmittedReviewDecision: { decision: ZenReviewDecision },
  PickedSuggestion: { text: Schema.String },
  TypedDraft: { text: Schema.String },
  PickedImages: { files: Schema.Array(PickedFile) },
  ImagesRead: { items: Schema.Array(Pending), skipped: Schema.Array(Schema.String) },
  RemovedImage: { index: Schema.Int },
  SubmittedPrompt: { steer: Schema.optionalKey(Schema.Boolean) },
  PressedStop: {},
  PressedApprove: { remember: Schema.Boolean },
  PressedReject: {},
  DismissedError: {},
  SelectedThemeMode: { mode: ZenThemeMode },
  ToggledHiddenItem: { id: Schema.String },
  ToggledDefaultZenOnPhone: { enabled: Schema.Boolean },
  SwitchedToFull: {},
})

export const initialZenModel = (options: {
  readonly threadId: string
  readonly themeMode: 'system' | 'light' | 'dark'
  readonly prefs?: ZenUiPrefsValue
  readonly defaultZenOnPhone?: boolean
}): typeof ZenModel.Type => ({
  activeTab: 'zen.tab.threads',
  registryVersion: 0,
  screen: options.threadId === '' ? 'tabs' : 'thread',
  projects: [],
  projectsLoaded: false,
  newThreadProject: '',
  projectPickerOpen: false,
  projectQuery: '',
  selectedHost: 'local',
  workspaceMode: 'checkout',
  selectedBranch: '',
  activeThreadId: options.threadId,
  activeThreadTitle: '',
  activeThreadProject: null,
  messages: [],
  messagesLoading: options.threadId !== '',
  streaming: null,
  activeRunId: null,
  runState: null,
  pendingApproval: null,
  approvalBusy: false,
  diffOpen: false,
  diffLoading: false,
  diffPatch: null,
  diffError: null,
  selectedModel: '',
  selectedAccount: '',
  selectedEffort: 'auto',
  readerMode: 'code',
  readerFile: '',
  readerHighlightLine: null,
  readerViewed: [],
  readerQuery: '',
  readerExternalFile: null,
  readerBackStack: [],
  symbolInspection: null,
  symbolTarget: null,
  previewOpen: false,
  previewLoading: false,
  previewUrl: null,
  previewTitle: '',
  previewError: null,
  previewReloadNonce: 0,
  waitingReview: null,
  fallbackAccounts: [],
  annotations: [],
  annotationsOpen: false,
  inspectedAnnotationId: null,
  editingAnnotationId: null,
  annotateTarget: null,
  annotateDraft: '',
  composerFocused: false,
  prefs: options.prefs ?? defaultZenUiPrefs,
  defaultZenOnPhone: options.defaultZenOnPhone ?? false,
  draft: '',
  attachments: [],
  queued: 0,
  sending: false,
  error: null,
  themeMode: options.themeMode,
  connectionStatus: 'connected',
})

const jsonText = (value: Schema.Json): string => {
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return ''
  }
}

export const toZenMessageItem = (message: ThreadMessage): typeof ZenMessageItem.Type => {
  const textParts: Array<string> = []
  const attachmentNames: Array<string> = []
  const tools: Array<typeof ZenToolNote.Type> = []
  const extensions: Array<{ readonly kind: string; readonly data: Schema.Json }> = []

  for (const part of message.parts) {
    if (part._tag === 'Text') {
      if (part.audience !== 'agent') textParts.push(part.text)
      continue
    }
    if (part._tag === 'ToolCall') {
      tools.push({
        callId: part.callId,
        tool: part.tool,
        status: 'running',
        input: jsonText(part.input),
        output: '',
        isError: false,
      })
      continue
    }
    if (part._tag === 'Extension') {
      extensions.push({ kind: part.kind, data: part.data })
      continue
    }
    if (part._tag === 'AttachmentRef' && part.named === undefined) attachmentNames.push(part.name ?? part.mediaType)
  }

  for (const part of message.parts) {
    if (part._tag !== 'ToolResult') continue
    const index = tools.findIndex(tool => tool.callId === part.callId)
    if (index === -1) continue
    const current = tools[index]
    if (current === undefined) continue
    tools[index] = {
      ...current,
      status: part.isError ? 'error' : 'done',
      output: jsonText(part.output),
      isError: part.isError,
    }
  }

  const text = textParts.join('\n\n')

  return {
    id: message.id,
    seq: message.seq,
    role: message.author.kind === 'human' ? 'user' : 'assistant',
    authorLabel: message.author.id,
    text,
    attachmentNames,
    tools,
    extensions: extensions.map(extension => ({ kind: extension.kind, data: jsonText(extension.data), text })),
    at: message.at,
  }
}

export const upsertMessages = (
  existing: ReadonlyArray<typeof ZenMessageItem.Type>,
  incoming: ReadonlyArray<typeof ZenMessageItem.Type>,
): ReadonlyArray<typeof ZenMessageItem.Type> => {
  const byId = new Map<string, typeof ZenMessageItem.Type>()
  for (const item of existing) byId.set(item.id, item)
  for (const item of incoming) byId.set(item.id, item)
  return [...byId.values()].sort((a, b) => a.seq - b.seq)
}

const matchesThreadQuery = (thread: typeof ZenThreadItem.Type, query: string): boolean => {
  if (query === '') return true
  if (thread.title.toLowerCase().includes(query)) return true
  if ((thread.project ?? '').toLowerCase().includes(query)) return true
  return thread.waitingOn.toLowerCase().includes(query) || thread.activity.toLowerCase().includes(query)
}

const matchesThreadStatus = (thread: typeof ZenThreadItem.Type, status: typeof ZenStatusFilter.Type): boolean => {
  switch (status) {
    case 'all':
      return true
    case 'working':
      return thread.state === 'working'
    case 'waiting':
      return thread.state === 'waiting' || thread.waitingOn !== ''
    case 'settled':
      return thread.settled
  }
}

export const filterThreads = (
  threads: ReadonlyArray<typeof ZenThreadItem.Type>,
  filter: { readonly query: string; readonly status: typeof ZenStatusFilter.Type },
): ReadonlyArray<typeof ZenThreadItem.Type> => {
  const query = filter.query.trim().toLowerCase()
  return threads.filter(thread => matchesThreadStatus(thread, filter.status) && matchesThreadQuery(thread, query))
}

export const groupThreads = (threads: ReadonlyArray<typeof ZenThreadItem.Type>) => {
  const needsAnswer: Array<typeof ZenThreadItem.Type> = []
  const working: Array<typeof ZenThreadItem.Type> = []
  const active: Array<typeof ZenThreadItem.Type> = []
  const settled: Array<typeof ZenThreadItem.Type> = []

  for (const thread of threads) {
    if (thread.state === 'waiting' || thread.waitingOn !== '') needsAnswer.push(thread)
    else if (thread.state === 'working') working.push(thread)
    else if (thread.settled) settled.push(thread)
    else active.push(thread)
  }

  return { needsAnswer, working, active, settled }
}

export const mergeThreadFacts = (
  threads: ReadonlyArray<typeof ZenThreadItem.Type>,
  facts: Readonly<Record<string, typeof ZenThreadFact.Type>>,
): ReadonlyArray<typeof ZenThreadItem.Type> =>
  threads.map(thread => {
    const fact = facts[thread.id]
    if (fact === undefined) return thread
    return {
      ...thread,
      state: fact.state,
      waitingOn: fact.waitingOn,
      activity: fact.activity,
      settled: fact.settled,
      unread: fact.unread,
      host: fact.host,
    }
  })

const isOpenPr = (pr: typeof ZenPrItem.Type): boolean => {
  const state = pr.state.trim().toLowerCase()
  if (state !== '') return state === 'open'
  return pr.phase !== 'merged' && pr.phase !== 'closed'
}

export const filterPrs = (prs: ReadonlyArray<typeof ZenPrItem.Type>, filter: typeof ZenPrFilter.Type): ReadonlyArray<typeof ZenPrItem.Type> =>
  filter === 'all' ? prs : prs.filter(isOpenPr)

export const isBusyRunState = (state: string | null): boolean => state === 'running' || state === 'queued' || state === 'waitingApproval' || state === 'waiting'

export const isQuotaError = (message: string | null): boolean => message !== null && /quota|rate.?limit|exhausted|credit/iu.test(message)

interface DockInputs {
  readonly composerFocused: boolean
  readonly diffOpen: boolean
  readonly previewOpen: boolean
  readonly annotateTarget: unknown | null
}

/**
 * `typing` keeps the dock in the page for the stylesheet to hide: on an iPhone it goes with `data-keyboard`, in the same
 * frame as the height the keyboard leaves, instead of on focus and blur, a beat before and after the keyboard moves.
 */
export const dockPlacement = (model: DockInputs): 'shown' | 'typing' | 'hidden' =>
  model.diffOpen || model.previewOpen || model.annotateTarget !== null ? 'hidden' : model.composerFocused ? 'typing' : 'shown'

export const shouldHideDock = (model: DockInputs): boolean => dockPlacement(model) !== 'shown'

export const projectAccentHue = (project: string): number => {
  const key = project.trim()
  if (key === '' || key === '__none__') return 220
  let hash = 0
  for (let i = 0; i < key.length; i += 1) hash = (hash * 31 + key.charCodeAt(i)) % 360
  return Math.abs(hash)
}

export const projectLabel = (path: string | null): string => {
  const trimmed = path?.trim() ?? ''
  if (trimmed === '') return 'No folder'
  const segments = trimmed.split(/[\\/]/u).filter(segment => segment !== '')
  return segments.at(-1) ?? 'No folder'
}

const minuteMs = 60_000
const hourMs = 60 * minuteMs
const dayMs = 24 * hourMs

export const formatRelativeTime = (ms: number, now: number = WallClock.currentTimeMillis()): string => {
  const elapsed = Math.max(0, now - ms)
  if (elapsed < minuteMs) return 'now'
  if (elapsed < hourMs) return `${Math.floor(elapsed / minuteMs)}m`
  if (elapsed < dayMs) return `${Math.floor(elapsed / hourMs)}h`
  return `${Math.floor(elapsed / dayMs)}d`
}

export const formatResetCountdown = (resetsAt: number | null, now: number = WallClock.currentTimeMillis()): string => {
  if (resetsAt === null) return ''
  const remaining = resetsAt - now
  if (remaining <= 0) return 'now'
  const days = Math.floor(remaining / dayMs)
  const hours = Math.floor((remaining % dayMs) / hourMs)
  const minutes = Math.floor((remaining % hourMs) / minuteMs)
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`
  if (minutes > 0) return `${minutes}m`
  return '<1m'
}

const compactNumber = (value: number): string => {
  const rounded = Math.round(value * 10) / 10
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
}

export const formatTokens = (n: number): string => {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n < 1_000) return String(Math.round(n))
  if (n < 1_000_000) return `${compactNumber(n / 1_000)}k`
  if (n < 1_000_000_000) return `${compactNumber(n / 1_000_000)}M`
  return `${compactNumber(n / 1_000_000_000)}B`
}

export const formatCost = (micros: number): string => {
  if (!Number.isFinite(micros) || micros <= 0) return '$0.00'
  const dollars = micros / 1_000_000
  if (dollars < 0.01) return `$${dollars.toFixed(4)}`
  return `$${dollars.toFixed(2)}`
}

export const paceLabel = (window: typeof ZenQuotaWindow.Type, now: number = WallClock.currentTimeMillis()): string => {
  if (window.leftPercent <= 0) return 'Exhausted'
  if (window.resetsAt === null || window.windowMinutes === null || window.windowMinutes <= 0) return 'Under pace'
  const windowMs = window.windowMinutes * minuteMs
  const remaining = Math.max(0, Math.min(window.resetsAt - now, windowMs))
  const timeLeftPercent = (remaining / windowMs) * 100
  if (window.leftPercent + 5 < timeLeftPercent) return 'Ahead of pace'
  return 'Under pace'
}
