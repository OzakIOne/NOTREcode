import { Component, Head } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'
import { Schema } from 'effect'
import {
  ApproveRun,
  InspectSymbol,
  InterruptRun,
  LoadActiveRuns,
  LoadFallbackAccounts,
  LoadProjects,
  LoadThread,
  LoadWaitingReview,
  NavigateFull,
  PaintTheme,
  RejectRun,
  SaveDefaultZenMode,
  SaveZenPrefs,
  SendPrompt,
  SteerRun,
  SyncThreadUrl,
  TrustForkHead,
  zenCommandLayers,
  zenSubscriptions,
} from './zen-commands.ts'
import { formatAnnotationsForPrompt, readThreadAnnotations, writeThreadAnnotations, ZenAnnotation } from './zen-annotations.ts'
import { readStoredMode, readZenUiPrefs, toggleHiddenItem } from './zen-mode-pref.ts'
import { initialZenModel, isBusyRunState, isQuotaError, upsertMessages, ZenMessage, ZenModel, ZenToolNote } from './zen-state.ts'
import { zenView } from './zen-view.ts'

const ZenAppProps = Schema.Struct({
  initialThreadId: Schema.String,
  initialThemeMode: Schema.Literals(['system', 'light', 'dark']),
})

const lockedHiddenItems: ReadonlyArray<string> = ['zen.tab.threads', 'zen.tab.settings']

const Def = Html.component({ name: 'ZenApp', props: ZenAppProps, model: ZenModel, message: ZenMessage })

export const ZenAppNoDeps = Def.make({
  init: $ => {
    const base = initialZenModel({
      threadId: $.props.initialThreadId,
      themeMode: $.props.initialThemeMode,
      prefs: readZenUiPrefs(),
      defaultZenOnPhone: readStoredMode() === 'zen',
    })
    const model = {
      ...base,
      annotations: $.props.initialThreadId === '' ? [] : [...readThreadAnnotations($.props.initialThreadId)],
    }
    const started = $.set(model).run(LoadProjects.make())
    return model.activeThreadId === ''
      ? started
      : started.run(
          LoadThread.make({ threadId: model.activeThreadId }),
          LoadActiveRuns.make({ threadId: model.activeThreadId }),
          LoadWaitingReview.make({ threadId: model.activeThreadId }),
        )
  },
  subscriptions: $ => zenSubscriptions($.model),
  head: $ => [Head.title($.model.activeThreadTitle === '' ? 'New chat · NOTREcode' : `${$.model.activeThreadTitle} · NOTREcode`)],
  update: {
    ProjectsLoaded: ($, { projects }) => $.evolve({ projects, projectsLoaded: true }),
    ActiveThreadLoaded: ($, { thread }) =>
      $.evolve({
        activeThreadId: thread.id,
        activeThreadTitle: thread.title,
        activeThreadProject: thread.project,
      }),
    MessagesSnapshot: ($, { threadId, messages }) => {
      if (threadId !== $.model.activeThreadId) return $
      return $.evolve({ messages: upsertMessages([], messages), messagesLoading: false })
    },
    MessageDelta: ($, { threadId, message }) => {
      if (threadId !== $.model.activeThreadId) return $
      return $.evolve({ messages: upsertMessages($.model.messages, [message]), messagesLoading: false })
    },
    StreamTextDelta: ($, { runId, step, delta }) => {
      const current = $.model.streaming
      const next = current === null || current.runId !== runId ? { runId, step, text: delta, tools: [] } : { ...current, step, text: current.text + delta }
      return $.evolve({ streaming: next })
    },
    StreamToolCalled: ($, { runId, step, callId, tool }) => {
      const current = $.model.streaming
      const base = current === null || current.runId !== runId ? { runId, step, text: '', tools: [] } : { ...current, step }
      const note: typeof ZenToolNote.Type = { callId, tool, status: 'running', input: '', output: '', isError: false }
      const tools = base.tools.some(entry => entry.callId === callId)
        ? base.tools.map(entry => (entry.callId === callId ? note : entry))
        : [...base.tools, note]
      return $.evolve({ streaming: { ...base, tools } })
    },
    StreamToolFinished: ($, { runId, step, callId, isError }) => {
      const current = $.model.streaming
      if (current === null || current.runId !== runId) return $
      const status: 'done' | 'error' = isError ? 'error' : 'done'
      return $.evolve({
        streaming: {
          ...current,
          step,
          tools: current.tools.map(entry => (entry.callId === callId ? { ...entry, status, isError } : entry)),
        },
      })
    },
    StreamPartialDropped: ($, { runId, step }) => {
      const current = $.model.streaming
      if (current === null || current.runId !== runId) return $
      return $.evolve({ streaming: { ...current, step, text: '' } })
    },
    StreamTurnEnded: ($, { runId }) => {
      const current = $.model.streaming
      if (current === null || current.runId !== runId) return $
      const ended = $.evolve({ streaming: null })
      return $.model.activeThreadId === '' ? ended : ended.run(LoadWaitingReview.make({ threadId: $.model.activeThreadId }))
    },
    RunUpdated: ($, { runId, state, approval }) => $.evolve({ activeRunId: runId, runState: state, pendingApproval: approval, approvalBusy: false }),
    RunCleared: $ => $.evolve({ activeRunId: null, runState: null, pendingApproval: null, approvalBusy: false, streaming: null }),
    PromptStarted: ($, { threadId, threadTitle, threadProject, runId }) => {
      const switching = $.model.activeThreadId !== threadId
      return $.evolve({
        screen: 'thread',
        activeThreadId: threadId,
        activeThreadTitle: threadTitle,
        activeThreadProject: threadProject,
        messages: switching ? [] : $.model.messages,
        messagesLoading: switching ? true : $.model.messagesLoading,
        streaming: null,
        activeRunId: runId,
        runState: 'running',
        pendingApproval: null,
        approvalBusy: false,
        diffOpen: false,
        diffLoading: false,
        diffPatch: null,
        diffError: null,
        draft: '',
        sending: false,
        error: null,
      }).run(SyncThreadUrl.make({ threadId }), ...(switching ? [LoadProjects.make()] : []))
    },
    SteerSent: $ => $.evolve({ sending: false, draft: '', error: null }),
    InterruptDone: $ => $.evolve({ sending: false }),
    ApprovalSettled: ($, { error }) =>
      $.evolve({
        approvalBusy: false,
        pendingApproval: error === null ? null : $.model.pendingApproval,
        error,
      }),
    Failed: ($, { message }) => {
      const next = $.evolve({
        error: message,
        sending: false,
        approvalBusy: false,
        messagesLoading: false,
        diffLoading: false,
      })
      return isQuotaError(message) ? next.run(LoadFallbackAccounts.make()) : next
    },
    ConnectionChanged: ($, { status }) => $.evolve({ connectionStatus: status }),
    ThemePainted: ($, { mode }) => $.evolve({ themeMode: mode }),
    RegistryChanged: ($, { version }) => $.evolve({ registryVersion: version }),
    SelectedTab: ($, { tab }) => $.evolve({ activeTab: tab, screen: 'tabs', diffOpen: false, previewOpen: false }),
    ReturnedToTabs: $ => $.evolve({ screen: 'tabs', diffOpen: false }),
    SelectedThread: ($, { threadId, title, project }) =>
      $.evolve({
        screen: 'thread',
        activeThreadId: threadId,
        activeThreadTitle: title,
        activeThreadProject: project,
        messages: [],
        messagesLoading: true,
        streaming: null,
        activeRunId: null,
        runState: null,
        pendingApproval: null,
        approvalBusy: false,
        diffOpen: false,
        diffLoading: false,
        diffPatch: null,
        diffError: null,
        previewOpen: false,
        previewLoading: false,
        previewUrl: null,
        previewTitle: '',
        previewError: null,
        waitingReview: null,
        fallbackAccounts: [],
        symbolInspection: null,
        symbolTarget: null,
        readerMode: 'code',
        readerFile: '',
        readerViewed: [],
        annotations: [...readThreadAnnotations(threadId)],
        annotationsOpen: false,
        annotateTarget: null,
        annotateDraft: '',
        error: null,
      }).run(LoadThread.make({ threadId }), LoadActiveRuns.make({ threadId }), LoadWaitingReview.make({ threadId }), SyncThreadUrl.make({ threadId })),
    StartedNewChat: ($, { project, draft }) =>
      $.evolve({
        screen: 'thread',
        activeThreadId: '',
        activeThreadTitle: '',
        activeThreadProject: null,
        messages: [],
        messagesLoading: false,
        streaming: null,
        activeRunId: null,
        runState: null,
        pendingApproval: null,
        approvalBusy: false,
        diffOpen: false,
        diffLoading: false,
        diffPatch: null,
        diffError: null,
        previewOpen: false,
        previewLoading: false,
        previewUrl: null,
        previewTitle: '',
        previewError: null,
        waitingReview: null,
        fallbackAccounts: [],
        symbolInspection: null,
        symbolTarget: null,
        readerMode: 'code',
        readerFile: '',
        readerViewed: [],
        annotations: [],
        annotationsOpen: false,
        annotateTarget: null,
        annotateDraft: '',
        projectPickerOpen: false,
        error: null,
        ...(project === undefined ? {} : { newThreadProject: project }),
        ...(draft === undefined ? {} : { draft }),
      }).run(SyncThreadUrl.make({ threadId: '' })),
    ToggledProjectPicker: ($, { open }) => $.evolve({ projectPickerOpen: open }),
    SelectedNewThreadProject: ($, { project }) =>
      $.evolve({
        newThreadProject: project,
        projectPickerOpen: false,
        selectedBranch: '',
      }),
    SelectedHost: ($, { host }) => $.evolve({ selectedHost: host }),
    SelectedWorkspaceOption: ($, { mode, branch }) => $.evolve({ workspaceMode: mode, selectedBranch: branch }),
    UpdatedDiffState: ($, { open, loading, patch, error }) =>
      $.evolve({ diffOpen: open, diffLoading: loading, diffPatch: patch, diffError: error, ...(open ? { previewOpen: false } : {}) }),
    ClosedDiff: $ => $.evolve({ diffOpen: false }),
    UpdatedPreviewState: ($, { open, loading, url, title, error }) =>
      $.evolve({
        previewOpen: open,
        previewLoading: loading,
        previewUrl: url,
        previewTitle: title,
        previewError: error,
        ...(open ? { diffOpen: false } : {}),
      }),
    ClosedPreview: $ => $.evolve({ previewOpen: false, previewLoading: false, previewError: null }),
    RequestedStartDev: $ => {
      if ($.model.sending) return $
      return $.evolve({ previewOpen: true, previewLoading: true, previewError: null, sending: true, error: null }).run(
        SendPrompt.make({
          threadId: $.model.activeThreadId,
          text: 'Start the dev server and open a portal preview for this thread.',
          newThreadProject: $.model.newThreadProject,
          workspaceMode: $.model.workspaceMode,
          branch: $.model.selectedBranch,
        }),
      )
    },
    WaitingReviewLoaded: ($, { threadId, review }) => {
      if (threadId !== $.model.activeThreadId) return $
      return $.evolve({ waitingReview: review })
    },
    FallbackAccountsLoaded: ($, { accounts }) => $.evolve({ fallbackAccounts: accounts }),
    InspectSymbolRequested: ($, { file, line, col, name }) =>
      $.evolve({
        symbolTarget: { file, line, col, name },
        symbolInspection: {
          name,
          file,
          line,
          loading: true,
          hover: null,
          note: null,
          hint: null,
          definition: null,
          references: [],
          untrustedFork: false,
        },
      }).run(InspectSymbol.make({ threadId: $.model.activeThreadId, file, line, col, name })),
    SymbolInspectionUpdated: ($, { inspection }) => $.evolve({ symbolInspection: inspection }),
    DismissedSymbol: $ => $.evolve({ symbolInspection: null, symbolTarget: null }),
    TrustForkRequested: $ => {
      const target = $.model.symbolTarget
      if (target === null) return $
      const current = $.model.symbolInspection
      return $.evolve({ symbolInspection: current === null ? null : { ...current, loading: true } }).run(
        TrustForkHead.make({ threadId: $.model.activeThreadId, ...target }),
      )
    },
    ContinuedWithAccount: $ => $.evolve({ error: null, fallbackAccounts: [] }),
    SelectedModel: ($, { model, effort }) => $.evolve({ selectedModel: model, selectedEffort: effort }),
    ChangedReaderMode: ($, { mode }) => $.evolve({ readerMode: mode }),
    SelectedReaderFile: ($, { path }) => $.evolve({ readerFile: path }),
    ToggledReaderViewed: ($, { path }) =>
      $.evolve({
        readerViewed: $.model.readerViewed.includes(path) ? $.model.readerViewed.filter(entry => entry !== path) : [...$.model.readerViewed, path],
      }),
    StartedAnnotation: ($, { quote, file, line }) => $.evolve({ annotateTarget: { quote, file, line }, annotateDraft: '' }),
    TypedAnnotationDraft: ($, { text }) => $.evolve({ annotateDraft: text }),
    CancelledAnnotation: $ => $.evolve({ annotateTarget: null, annotateDraft: '' }),
    AddedAnnotation: $ => {
      const target = $.model.annotateTarget
      if (target === null) return $
      const note = $.model.annotateDraft.trim()
      if (target.quote.trim() === '' && note === '') return $
      const annotation: typeof ZenAnnotation.Type = {
        id: WallClock.randomId(),
        quote: target.quote,
        note,
        file: target.file,
        line: target.line,
        sent: false,
        createdAt: WallClock.currentTimeMillis(),
      }
      const next = [...$.model.annotations, annotation]
      writeThreadAnnotations($.model.activeThreadId, next)
      return $.evolve({ annotations: next, annotateTarget: null, annotateDraft: '', annotationsOpen: true })
    },
    ToggledAnnotationsBar: $ => $.evolve({ annotationsOpen: !$.model.annotationsOpen }),
    DeletedAnnotation: ($, { id }) => {
      const next = $.model.annotations.filter(annotation => annotation.id !== id)
      writeThreadAnnotations($.model.activeThreadId, next)
      return $.evolve({ annotations: next })
    },
    DeletedAllAnnotations: $ => {
      const next: ReadonlyArray<typeof ZenAnnotation.Type> = []
      writeThreadAnnotations($.model.activeThreadId, next)
      return $.evolve({ annotations: next })
    },
    SubmittedReviewDecision: ($, { decision }) => {
      if ($.model.sending) return $
      const base = decision === 'accept' ? 'Approved the changes.' : decision === 'request-changes' ? 'Requested changes.' : 'Rejected the changes.'
      const text = formatAnnotationsForPrompt($.model.annotations, base).trim()
      const nextAnnotations = $.model.annotations.map(annotation => (annotation.sent ? annotation : { ...annotation, sent: true }))
      writeThreadAnnotations($.model.activeThreadId, nextAnnotations)
      return $.evolve({ annotations: nextAnnotations, diffOpen: false, sending: true, error: null }).run(
        SendPrompt.make({
          threadId: $.model.activeThreadId,
          text,
          newThreadProject: $.model.newThreadProject,
          workspaceMode: $.model.workspaceMode,
          branch: $.model.selectedBranch,
        }),
      )
    },
    PickedSuggestion: ($, { text }) => $.evolve({ draft: text }),
    TypedDraft: ($, { text }) => $.evolve({ draft: text }),
    SubmittedPrompt: $ => {
      if ($.model.sending) return $
      const text = formatAnnotationsForPrompt($.model.annotations, $.model.draft).trim()
      if (text === '') return $
      const hasUnsent = $.model.annotations.some(annotation => !annotation.sent)
      const nextAnnotations = hasUnsent
        ? $.model.annotations.map(annotation => (annotation.sent ? annotation : { ...annotation, sent: true }))
        : $.model.annotations
      const evolve = { annotations: nextAnnotations, annotateTarget: null, annotateDraft: '', sending: true, error: null }
      if (isBusyRunState($.model.runState)) {
        const runId = $.model.activeRunId
        if (runId === null) return $
        if (hasUnsent) writeThreadAnnotations($.model.activeThreadId, nextAnnotations)
        return $.evolve(evolve).run(SteerRun.make({ runId, text }))
      }
      if (hasUnsent) writeThreadAnnotations($.model.activeThreadId, nextAnnotations)
      return $.evolve(evolve).run(
        SendPrompt.make({
          threadId: $.model.activeThreadId,
          text,
          newThreadProject: $.model.newThreadProject,
          workspaceMode: $.model.workspaceMode,
          branch: $.model.selectedBranch,
        }),
      )
    },
    PressedStop: $ => {
      const runId = $.model.activeRunId
      if (runId === null) return $
      return $.run(InterruptRun.make({ runId }))
    },
    PressedApprove: ($, { remember }) => {
      const approval = $.model.pendingApproval
      if (approval === null || $.model.approvalBusy) return $
      return $.evolve({ approvalBusy: true, error: null }).run(ApproveRun.make({ runId: approval.runId, key: approval.key, digest: approval.digest, remember }))
    },
    PressedReject: $ => {
      const approval = $.model.pendingApproval
      if (approval === null || $.model.approvalBusy) return $
      return $.evolve({ approvalBusy: true, error: null }).run(RejectRun.make({ runId: approval.runId, key: approval.key, digest: approval.digest }))
    },
    DismissedError: $ => $.evolve({ error: null }),
    SelectedThemeMode: ($, { mode }) => $.evolve({ themeMode: mode }).run(PaintTheme.make({ mode })),
    ToggledHiddenItem: ($, { id }) => {
      if (lockedHiddenItems.includes(id)) return $
      const hiddenItems = toggleHiddenItem($.model.prefs.hiddenItems, id)
      const prefs = { ...$.model.prefs, hiddenItems }
      const activeTab = id === $.model.activeTab && hiddenItems.includes(id) ? 'zen.tab.threads' : $.model.activeTab
      return $.evolve({ prefs, activeTab }).run(SaveZenPrefs.make({ prefs }))
    },
    ToggledDefaultZenOnPhone: ($, { enabled }) => $.evolve({ defaultZenOnPhone: enabled }).run(SaveDefaultZenMode.make({ enabled })),
    SwitchedToFull: $ => $.run(NavigateFull.make({ threadId: $.model.activeThreadId })),
  },
  view: (h, model) => zenView(h, model),
})

export const ZenApp = ZenAppNoDeps.pipe(Component.provide(zenCommandLayers))
