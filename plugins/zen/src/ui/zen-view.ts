import type { Html } from '@effect/ui/html'
import { IslandEvents } from '@notrecode/web-plugin'
import { classes } from '@notrecode/web-plugin/design'
import { iconMasks, isMask } from '@notrecode/web-plugin/icons'
import { markdownNodes, type MarkdownRefs } from '@notrecode/web-plugin/markdown'
import { prose } from '@notrecode/web-plugin/markdown-blocks'
import { pageSlots, type SlotEntry } from '@notrecode/web-plugin/page-sources'
import { slotItems } from '@notrecode/web-plugin/slot-items'
import { Option, Predicate, Schema } from 'effect'
import { renderCodeReader } from './code-reader.ts'
import { renderAnnotateComposer, renderAnnotationsBar, renderAnnotationSheet } from './zen-annotations.ts'
import { zenStyles } from './zen-styles.ts'
import {
  formatRelativeTime,
  isBusyRunState,
  isQuotaError,
  projectAccentHue,
  projectLabel,
  dockPlacement,
  shouldHideDock,
  ZenMessage,
  ZenModel,
  ZenToolNote,
  ZenWorkspaceMode,
} from './zen-state.ts'

type ZenModelValue = typeof ZenModel.Type
type ZenMessageValue = typeof ZenMessage.Type
type ZenMessageValueItem = ZenModelValue['messages'][number]

const starterSuggestions: ReadonlyArray<string> = ['Explain this codebase', 'Find and fix a bug', 'Review my recent changes']

const toolSummaryText = (tools: ReadonlyArray<typeof ZenToolNote.Type>): string => {
  const names = [...new Set(tools.map(tool => tool.tool))]
  return `Used ${String(tools.length)} ${tools.length === 1 ? 'tool' : 'tools'} · ${names.join(', ')}`
}

const ZenAnswer = Schema.Union([
  Schema.Struct({ _zen: Schema.Literal('theme'), mode: Schema.Literals(['system', 'light', 'dark']) }),
  Schema.Struct({ _zen: Schema.Literal('toggleHidden'), id: Schema.String }),
  Schema.Struct({ _zen: Schema.Literal('defaultZenOnPhone'), enabled: Schema.Boolean }),
  Schema.Struct({ _zen: Schema.Literal('openFull') }),
  Schema.Struct({ _zen: Schema.Literal('host'), host: Schema.String }),
  Schema.Struct({ _zen: Schema.Literal('workspace'), mode: ZenWorkspaceMode, branch: Schema.String }),
  Schema.Struct({
    _zen: Schema.Literal('diffState'),
    open: Schema.Boolean,
    loading: Schema.Boolean,
    patch: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({
    _zen: Schema.Literal('previewState'),
    open: Schema.Boolean,
    loading: Schema.optionalKey(Schema.Boolean),
    url: Schema.optionalKey(Schema.NullOr(Schema.String)),
    title: Schema.optionalKey(Schema.String),
    error: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.Struct({ _zen: Schema.Literal('selectTab'), tab: Schema.String }),
  Schema.Struct({ _zen: Schema.Literal('model'), model: Schema.String, account: Schema.optionalKey(Schema.String), effort: Schema.String }),
])

const decodeZenAnswer = Schema.decodeUnknownOption(ZenAnswer)

const handleIslandEvent = (event: IslandEvents): ZenMessageValue | undefined => {
  if (event._tag === 'OpenPanel') {
    if (event.kind !== 'thread') return undefined
    const threadId = event.params.threadId
    if (!Predicate.isString(threadId) || threadId === '') return undefined
    const title = event.params.title
    const project = event.params.project
    return ZenMessage.SelectedThread({
      threadId,
      title: Predicate.isString(title) ? title : '',
      project: Predicate.isString(project) ? project : null,
    })
  }

  if (event._tag === 'RunCommand') {
    if (event.command !== 'page.thread.new') return undefined
    const project = event.input.project
    const draft = event.input.draft
    return ZenMessage.StartedNewChat({
      ...(Predicate.isString(project) ? { project } : {}),
      ...(Predicate.isString(draft) ? { draft } : {}),
    })
  }

  if (event._tag === 'Answered') {
    const answer = Option.getOrUndefined(decodeZenAnswer(event.value))
    if (answer === undefined) return undefined
    switch (answer._zen) {
      case 'theme':
        return ZenMessage.SelectedThemeMode({ mode: answer.mode })
      case 'toggleHidden':
        return ZenMessage.ToggledHiddenItem({ id: answer.id })
      case 'defaultZenOnPhone':
        return ZenMessage.ToggledDefaultZenOnPhone({ enabled: answer.enabled })
      case 'openFull':
        return ZenMessage.SwitchedToFull()
      case 'host':
        return ZenMessage.SelectedHost({ host: answer.host })
      case 'workspace':
        return ZenMessage.SelectedWorkspaceOption({ mode: answer.mode, branch: answer.branch })
      case 'diffState':
        return ZenMessage.UpdatedDiffState({ open: answer.open, loading: answer.loading, patch: answer.patch, error: answer.error })
      case 'previewState':
        return ZenMessage.UpdatedPreviewState({
          open: answer.open,
          loading: answer.loading ?? false,
          url: answer.url ?? null,
          title: answer.title ?? '',
          error: answer.error ?? null,
        })
      case 'selectTab':
        return ZenMessage.SelectedTab({ tab: answer.tab })
      case 'model':
        return ZenMessage.SelectedModel({
          model: answer.model,
          ...(answer.account === undefined ? {} : { account: answer.account }),
          effort: answer.effort,
        })
    }
  }

  return undefined
}

const renderDock = (h: Html.H<ZenMessageValue>, model: ZenModelValue, visibleTabs: ReadonlyArray<SlotEntry>, activeTab: string) => {
  const tabButton = (entry: SlotEntry) => {
    const shortId = entry.id.startsWith('zen.tab.') ? entry.id.slice('zen.tab.'.length) : entry.id.replace(/[^a-z0-9]+/giu, '-')
    return h.button
      .key(entry.id)
      .attr('type', 'button')
      .attr('id', `zen-tab-${shortId}`)
      .attr('data-zen-tab', entry.id)
      .attr('aria-label', entry.title ?? entry.id)
      .attr('aria-current', model.screen === 'tabs' && activeTab === entry.id ? 'true' : 'false')
      .class(zenStyles.tabBtn)
      .on('click', () => ZenMessage.SelectedTab({ tab: entry.id }))
      .children(
        h.span
          .class(entry.icon !== undefined && entry.icon !== '' ? (isMask(entry.icon) ? iconMasks[entry.icon] : entry.icon) : iconMasks.chat)
          .attr('aria-hidden', 'true'),
        entry.title ?? entry.id,
      )
  }

  const tabbar = h.nav
    .attr('id', 'zen-tabbar')
    .attr('aria-label', 'Tabs')
    .class(zenStyles.tabbar)
    .children(...visibleTabs.map(tabButton))

  const fab = h.button
    .attr('type', 'button')
    .attr('id', 'zen-new-fab')
    .attr('aria-label', 'New thread')
    .attr('data-tip', 'New thread')
    .class(zenStyles.fab)
    .on('click', () => ZenMessage.StartedNewChat({}))
    .children(h.span.class(iconMasks.compose).attr('aria-hidden', 'true'))

  return h.div.attr('data-zen-dock', '').class(zenStyles.dockWrap).children(tabbar, fab)
}

const zenTabsView = (h: Html.H<ZenMessageValue>, model: ZenModelValue) => {
  const visibleTabs = pageSlots
    .ordered('zen.tabs', { active: model.activeTab })
    .filter(entry => entry.id === 'zen.tab.threads' || entry.id === 'zen.tab.settings' || !model.prefs.hiddenItems.includes(entry.id))
  const activeTab = visibleTabs.some(tab => tab.id === model.activeTab) ? model.activeTab : (visibleTabs[0]?.id ?? model.activeTab)

  return h.div
    .attr('data-zen', '')
    .attr('data-zen-screen', 'tabs')
    .class(zenStyles.root)
    .children(
      h.div
        .class(zenStyles.tabsScreen)
        .children(
          ...slotItems(h, { slot: 'zen.tabs', params: { active: activeTab }, key: `zen-tab:${activeTab}`, only: activeTab, onEmit: handleIslandEvent }),
        ),
      renderDock(h, model, visibleTabs, activeTab),
    )
}

const zenThreadView = (h: Html.H<ZenMessageValue>, model: ZenModelValue) => {
  const glyph = (mask: string) => h.span.attr('aria-hidden', 'true').class(mask)
  const newThread = model.activeThreadId === ''

  const projectText = newThread
    ? model.newThreadProject === '__none__'
      ? 'No project'
      : model.newThreadProject === ''
        ? 'Default workspace'
        : projectLabel(model.newThreadProject)
    : projectLabel(model.activeThreadProject)

  const title = newThread ? 'New thread' : model.activeThreadTitle === '' ? 'Untitled thread' : model.activeThreadTitle

  const headerSlot =
    model.activeThreadId === ''
      ? []
      : slotItems(h, {
          slot: 'zen.thread.header',
          params: { threadId: model.activeThreadId, project: model.activeThreadProject ?? '' },
          key: `zen-hdr:${model.activeThreadId}`,
          skip: model.prefs.hiddenItems,
          onEmit: handleIslandEvent,
        })

  const header = h.header
    .attr('id', 'zen-header')
    .class(zenStyles.header)
    .children(
      h.button
        .attr('type', 'button')
        .attr('id', 'zen-back-btn')
        .attr('aria-label', 'Back to tabs')
        .class(zenStyles.iconButton)
        .on('click', () => ZenMessage.ReturnedToTabs())
        .children(glyph(iconMasks.arrowLeft)),
      h.div
        .class(zenStyles.headerCenter)
        .children(h.span.class(zenStyles.headerTitle).children(title), h.span.class(zenStyles.headerSubtitle).children(projectText)),
      h.div.class(zenStyles.headerActions).children(
        ...headerSlot,
        h.button
          .attr('type', 'button')
          .attr('id', 'zen-full-btn')
          .attr('aria-label', 'Open full workspace')
          .attr('data-tip', 'Open full workspace')
          .class(zenStyles.iconButton)
          .on('click', () => ZenMessage.SwitchedToFull())
          .children(glyph(iconMasks.monitor)),
      ),
    )

  const connectionBanner =
    model.connectionStatus === 'connected'
      ? []
      : [
          h.div
            .attr('role', 'status')
            .attr('data-zen-connection', model.connectionStatus)
            .class(zenStyles.banner)
            .children(
              h.span.class(zenStyles.bannerDot).attr('aria-hidden', 'true'),
              model.connectionStatus === 'reconnecting'
                ? 'Reconnecting… Your messages will update once the connection is back.'
                : 'Connection closed. Check your connection, then reload the page.',
            ),
        ]

  const errorBanner =
    model.error === null
      ? []
      : [
          h.div
            .attr('role', 'alert')
            .attr('data-zen-error', '')
            .class(zenStyles.errorBanner)
            .children(
              h.span.class(zenStyles.errorText).children(model.error),
              h.button
                .attr('type', 'button')
                .attr('id', 'zen-error-dismiss')
                .class(zenStyles.actionDangerGhost)
                .on('click', () => ZenMessage.DismissedError())
                .children('Dismiss'),
            ),
        ]

  const diffLineKind = (line: string): string => {
    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ') || line.startsWith('index ')) return 'file'
    if (line.startsWith('@@')) return 'hunk'
    if (line.startsWith('+')) return 'add'
    if (line.startsWith('-')) return 'del'
    return 'context'
  }

  const diffContent = () => {
    if (model.diffLoading) return [h.p.class(zenStyles.diffNote).children('Loading changes…')]
    if (model.diffError !== null) return [h.p.class(zenStyles.emptyNote).children(model.diffError)]
    if (model.diffPatch === null || model.diffPatch.trim() === '') return [h.p.class(zenStyles.diffNote).children('No changes')]
    return [
      h.div.class(zenStyles.diffBody).children(
        ...model.diffPatch.split('\n').map((line, index) =>
          h.div
            .key(`diff-${index}`)
            .attr('data-kind', diffLineKind(line))
            .class(zenStyles.diffLine)
            .children(line === '' ? ' ' : line),
        ),
      ),
    ]
  }

  const diffPane =
    model.diffPatch !== null && model.diffPatch.trim() !== '' && !model.diffLoading && model.diffError === null
      ? renderCodeReader(h, {
          patch: model.diffPatch,
          mode: model.readerMode,
          activeFile: model.readerFile,
          highlightLine: model.readerHighlightLine,
          viewed: model.readerViewed,
          query: model.readerQuery,
          externalFile: model.readerExternalFile,
          backStack: model.readerBackStack,
          annotations: model.annotations,
          symbolInspection: model.symbolInspection,
          onModeChange: mode => ZenMessage.ChangedReaderMode({ mode }),
          onSelectFile: path => ZenMessage.SelectedReaderFile({ path }),
          onToggleViewed: path => ZenMessage.ToggledReaderViewed({ path }),
          onQueryChange: query => ZenMessage.TypedReaderQuery({ query }),
          onClose: () => ZenMessage.ClosedDiff(),
          onAnnotateLine: ({ file, line, quote }) => ZenMessage.StartedAnnotation({ quote, file, line }),
          onInspectAnnotation: id => ZenMessage.InspectedAnnotation({ id }),
          onReviewDecision: decision => ZenMessage.SubmittedReviewDecision({ decision }),
          onJumpToLine: ({ file, line }) => ZenMessage.JumpedToLocation({ path: file, line, inPatch: true }),
          onJumpToLocation: ({ path, line, inPatch }) => ZenMessage.JumpedToLocation({ path, line, inPatch }),
          onReturnFromJump: () => ZenMessage.ReturnedFromJump(),
          onInspectSymbol: ({ file, line, col, name, side }) => ZenMessage.InspectSymbolRequested({ file, line, col, name, side }),
          onDismissSymbol: () => ZenMessage.DismissedSymbol(),
          onTrustFork: () => ZenMessage.TrustForkRequested(),
        })
      : h.section
          .attr('id', 'zen-diff-pane')
          .attr('aria-label', 'Changes')
          .class(zenStyles.diffPane)
          .children(
            h.div.class(zenStyles.diffHead).children(
              h.h2.class(zenStyles.diffTitle).children('Changes'),
              h.button
                .attr('type', 'button')
                .attr('id', 'zen-diff-close')
                .attr('aria-label', 'Close changes')
                .class(zenStyles.iconButton)
                .on('click', () => ZenMessage.ClosedDiff())
                .children(glyph(iconMasks.close)),
            ),
            ...diffContent(),
          )

  const openDiffFromPreview = () =>
    ZenMessage.UpdatedDiffState({
      open: true,
      loading: model.diffPatch === null && model.diffError === null,
      patch: model.diffPatch,
      error: model.diffError,
    })

  const previewBody = () => {
    if (model.previewLoading) return [h.p.class(zenStyles.diffNote).children('Opening preview…')]
    if (model.previewUrl !== null) {
      return [
        h.iframe
          .key(`preview-${String(model.previewReloadNonce)}`)
          .attr('src', model.previewUrl)
          .attr('sandbox', 'allow-scripts allow-same-origin allow-forms')
          .attr('aria-label', model.previewTitle === '' ? 'Preview' : model.previewTitle)
          .style({ width: '100%', flex: '1 1 auto', minHeight: '0px', borderWidth: '0px', borderRadius: '0px' })
          .class(zenStyles.diffBody),
      ]
    }
    return [
      h.div.class(zenStyles.empty).children(
        h.h2.class(zenStyles.emptyTitle).children('No dev server runs for this change'),
        h.p.class(zenStyles.emptyHint).children('Start the project Dev action to see the app, or read the changes.'),
        ...(model.previewError === null ? [] : [h.p.class(zenStyles.diffNote).children(model.previewError)]),
        h.div.class(zenStyles.approvalActions).children(
          h.button
            .attr('type', 'button')
            .attr('id', 'zen-preview-start-dev')
            .class(zenStyles.actionPrimary)
            .on('click', () => ZenMessage.RequestedStartDev())
            .children('Start Dev'),
          h.button
            .attr('type', 'button')
            .attr('id', 'zen-preview-see-changes')
            .class(zenStyles.actionSecondary)
            .on('click', openDiffFromPreview)
            .children('See changes'),
        ),
      ),
    ]
  }

  const previewPane = h.section
    .attr('id', 'zen-preview-pane')
    .attr('aria-label', 'Preview')
    .class(zenStyles.diffPane)
    .children(
      h.div.class(zenStyles.diffHead).children(
        h.div.class(zenStyles.detailTitleWrap).children(h.h2.class(zenStyles.diffTitle).children(model.previewTitle === '' ? 'Preview' : model.previewTitle)),
        h.div.class(zenStyles.inlineChipRow).children(
          ...(model.previewUrl === null
            ? []
            : [
                h.a
                  .attr('href', model.previewUrl)
                  .attr('target', '_blank')
                  .attr('rel', 'noopener noreferrer')
                  .attr('id', 'zen-preview-open')
                  .class(zenStyles.ghostControl)
                  .children('Open in new tab'),
              ]),
          h.button
            .attr('type', 'button')
            .attr('id', 'zen-preview-close')
            .attr('aria-label', 'Close preview')
            .class(zenStyles.iconButton)
            .on('click', () => ZenMessage.ClosedPreview())
            .children(glyph(iconMasks.close)),
        ),
      ),
      h.div
        .attr('data-zen-preview-address', '')
        .class(zenStyles.previewAddressBar)
        .children(
          h.span.class(zenStyles.rowMeta).children(model.previewUrl ?? 'No address yet'),
          h.button
            .attr('type', 'button')
            .attr('id', 'zen-preview-reload')
            .attr('aria-label', 'Reload preview')
            .disabled(model.previewUrl === null)
            .class(zenStyles.iconButton)
            .on('click', () => ZenMessage.ReloadedPreview())
            .children(glyph(iconMasks.refresh)),
        ),
      ...previewBody(),
    )

  const projectChip = (label: string, value: string) =>
    h.button
      .key(value === '' ? 'default' : value)
      .attr('type', 'button')
      .attr('data-zen-project-chip', value === '' ? 'default' : value)
      .attr('aria-pressed', model.newThreadProject === value ? 'true' : 'false')
      .class(zenStyles.chip)
      .on('click', () => ZenMessage.SelectedNewThreadProject({ project: value }))
      .children(label)

  const newThreadProjectName =
    model.newThreadProject === '__none__' ? 'No project' : model.newThreadProject === '' ? 'Default workspace' : projectLabel(model.newThreadProject)

  const projectHue = projectAccentHue(model.newThreadProject)
  const heroInitials = newThreadProjectName.slice(0, 2).toUpperCase()
  const projectQueryLower = model.projectQuery.trim().toLowerCase()
  const filteredProjects =
    projectQueryLower === ''
      ? model.projects
      : model.projects.filter(
          project =>
            project.name.toLowerCase().includes(projectQueryLower) ||
            project.path.toLowerCase().includes(projectQueryLower) ||
            projectLabel(project.path).toLowerCase().includes(projectQueryLower),
        )

  const emptyState = h.section
    .attr('id', 'zen-empty')
    .attr('data-zen-project-hue', String(projectHue))
    .style({ backgroundImage: `radial-gradient(circle at 50% 22%, hsla(${String(projectHue)}, 60%, 50%, 0.14), transparent 62%)` })
    .class(zenStyles.empty)
    .children(
      h.span.attr('aria-hidden', 'true').class(zenStyles.heroAvatar).children(heroInitials),
      h.h1.class(zenStyles.emptyTitle).children(
        'What should we build in ',
        h.button
          .attr('type', 'button')
          .attr('id', 'zen-project-btn')
          .attr('aria-label', 'Choose project')
          .attr('aria-pressed', model.projectPickerOpen ? 'true' : 'false')
          .class(zenStyles.heroProjectButton)
          .on('click', () => ZenMessage.ToggledProjectPicker({ open: !model.projectPickerOpen }))
          .children(newThreadProjectName),
        '?',
      ),
      ...(model.projectPickerOpen
        ? [
            h.div.class(zenStyles.searchWrap).children(
              h.span.attr('aria-hidden', 'true').class(`${iconMasks.search} ${zenStyles.searchIcon}`),
              h.input
                .attr('id', 'zen-project-search')
                .attr('type', 'search')
                .attr('aria-label', 'Search projects')
                .attr('placeholder', 'Search projects…')
                .class(zenStyles.searchInput)
                .value(model.projectQuery)
                .on('input', ({ value }) => ZenMessage.TypedProjectQuery({ query: value })),
            ),
            h.div
              .class(zenStyles.chipRow)
              .attr('role', 'group')
              .attr('aria-label', 'Project')
              .children(
                projectChip('Default', ''),
                projectChip('No project', '__none__'),
                ...filteredProjects.map(project => projectChip(project.name === '' ? projectLabel(project.path) : project.name, project.path)),
              ),
          ]
        : []),
      h.div
        .class(zenStyles.suggestionRow)
        .attr('role', 'group')
        .attr('aria-label', 'Suggestions')
        .children(
          ...starterSuggestions.map(text =>
            h.button
              .key(text)
              .attr('type', 'button')
              .attr('data-zen-suggestion', text)
              .class(zenStyles.suggestion)
              .on('click', () => ZenMessage.PickedSuggestion({ text }))
              .children(text),
          ),
        ),
    )

  const markdownRefs = (key: string): MarkdownRefs<ZenMessageValue> => ({
    threadId: model.activeThreadId,
    key,
    breaks: true,
    token: token => {
      const drawn = slotItems(h, {
        slot: `markdown.inline:${token.scheme}`,
        params: { threadId: model.activeThreadId, value: token.value, scheme: token.scheme },
        key: `${key}:tok:${token.scheme}:${token.value}`,
        inline: true,
        onEmit: handleIslandEvent,
      })
      return drawn.length === 0 ? null : drawn
    },
    image: (_image, label) => label,
  })

  const messageRow = (message: ZenMessageValueItem) =>
    message.role === 'user'
      ? h.div
          .key(message.id)
          .attr('data-zen-message', message.id)
          .attr('data-role', 'user')
          .class(zenStyles.userRow)
          .children(
            message.text !== '' && h.div.class(zenStyles.userBubble).children(message.text),
            message.attachmentNames.length > 0 &&
              h.div
                .class(zenStyles.userAttachments)
                .children(
                  ...message.attachmentNames.map((name, index) =>
                    h.span
                      .key(`${name}:${String(index)}`)
                      .attr('data-zen-msg-attachment', name)
                      .class(zenStyles.attachmentChip)
                      .children(glyph(iconMasks.image), name),
                  ),
                ),
          )
      : h.article
          .key(message.id)
          .attr('data-zen-message', message.id)
          .attr('data-role', 'assistant')
          .class(zenStyles.assistantMsg)
          .children(
            ...(message.tools.length > 0 ? [h.p.class(zenStyles.toolSummary).children(toolSummaryText(message.tools))] : []),
            ...(message.text === ''
              ? []
              : [h.div.class(classes(prose, zenStyles.assistantProse)).children(...markdownNodes(h, message.text, markdownRefs(message.id)))]),
            ...(message.text.trim() === ''
              ? []
              : [
                  ...model.annotations
                    .filter(annotation => annotation.messageId === message.id)
                    .map(annotation =>
                      h.button
                        .key(`ann-pill-${annotation.id}`)
                        .attr('type', 'button')
                        .attr('data-zen-msg-annotation', annotation.id)
                        .attr('data-sent', annotation.sent ? 'true' : 'false')
                        .class(zenStyles.annotationPill)
                        .on('click', () => ZenMessage.InspectedAnnotation({ id: annotation.id }))
                        .children(annotation.note.trim() !== '' ? annotation.note : annotation.quote.slice(0, 80)),
                    ),
                  h.button
                    .attr('type', 'button')
                    .attr('data-zen-annotate-msg', message.id)
                    .attr('aria-label', 'Annotate message')
                    .class(zenStyles.ghostControl)
                    .on('click', () => {
                      const selected = globalThis.getSelection?.()?.toString().trim() ?? ''
                      return ZenMessage.StartedAnnotation({
                        quote: selected === '' ? message.text.slice(0, 140) : selected.slice(0, 200),
                        file: null,
                        line: null,
                        messageId: message.id,
                      })
                    })
                    .children(glyph(iconMasks.pen), 'Annotate'),
                ]),
            ...message.tools.flatMap(tool =>
              slotItems(h, {
                slot: `timeline.card:${tool.tool}`,
                params: {
                  threadId: model.activeThreadId,
                  callId: tool.callId,
                  input: tool.input,
                  output: tool.output,
                  isError: tool.isError ? 'true' : 'false',
                },
                key: `card:${message.id}:${tool.callId}`,
                onEmit: handleIslandEvent,
              }),
            ),
            ...message.extensions.flatMap(extension =>
              slotItems(h, {
                slot: `timeline.part:${extension.kind}`,
                params: {
                  threadId: model.activeThreadId,
                  messageId: message.id,
                  at: String(message.at),
                  data: extension.data,
                  text: extension.text,
                },
                key: `part:${message.id}:${extension.kind}`,
                onEmit: handleIslandEvent,
              }),
            ),
          )

  const streaming = model.streaming
  const streamingPreview =
    streaming === null
      ? []
      : [
          h.div
            .key('zen-streaming')
            .attr('id', 'zen-streaming')
            .attr('data-zen-run', streaming.runId)
            .class(zenStyles.assistantMsg)
            .children(
              ...(streaming.text === ''
                ? [h.p.class(zenStyles.thinking).children('Thinking…')]
                : [h.div.class(classes(prose, zenStyles.assistantProse)).children(...markdownNodes(h, streaming.text, markdownRefs('zen-streaming')))]),
              ...(streaming.tools.some(tool => tool.status === 'running')
                ? [
                    h.p.class(zenStyles.activeTool).children(
                      `Running ${streaming.tools
                        .filter(tool => tool.status === 'running')
                        .map(tool => tool.tool)
                        .join(', ')}…`,
                    ),
                  ]
                : streaming.tools.length > 0
                  ? [h.p.class(zenStyles.toolSummary).children(toolSummaryText(streaming.tools))]
                  : []),
            ),
        ]

  const hostStatusParts = [
    model.selectedHost !== 'local' && model.selectedHost !== '' ? `Working on ${model.selectedHost}` : '',
    model.workspaceMode === 'workspace' ? (model.selectedBranch !== '' ? `New workspace from ${model.selectedBranch}` : 'New workspace') : '',
    model.selectedModel !== '' ? model.selectedModel : '',
  ].filter(part => part !== '')

  const timeline = h.div
    .class(zenStyles.timelineWrap)
    .children(
      h.div
        .attr('id', 'zen-timeline')
        .attr('role', 'log')
        .attr('aria-label', 'Messages')
        .class(zenStyles.timeline)
        .children(
          ...model.messages.map(messageRow),
          ...(model.messagesLoading && model.messages.length === 0 ? [h.p.class(zenStyles.loadingLine).children('Loading messages…')] : []),
          ...(model.activeThreadId !== '' && !model.messagesLoading && model.messages.length === 0 && streaming === null
            ? [h.p.class(zenStyles.loadingLine).children('No messages yet.')]
            : []),
          ...(isBusyRunState(model.runState) && hostStatusParts.length > 0
            ? [h.p.attr('data-zen-run-meta', '').class(zenStyles.toolSummary).children(hostStatusParts.join(' · '))]
            : []),
          ...streamingPreview,
        ),
    )

  const showEmpty = newThread && model.messages.length === 0

  const mainContent = () => {
    if (model.diffOpen) return diffPane
    if (model.previewOpen) return previewPane
    if (showEmpty) return emptyState
    return timeline
  }

  const main = h.main
    .attr('id', 'zen-main')
    .class(zenStyles.main)
    .children(...connectionBanner, ...errorBanner, mainContent())

  const startControls = newThread
    ? slotItems(h, {
        slot: 'zen.thread.start',
        params: { project: model.newThreadProject },
        key: `zen-start:${model.newThreadProject}`,
        skip: model.prefs.hiddenItems,
        onEmit: handleIslandEvent,
      })
    : []

  const optionsDock =
    startControls.length === 0 ? [] : [h.div.class(zenStyles.optionsDock).children(h.div.class(zenStyles.optionsInner).children(...startControls))]

  const approval = model.pendingApproval
  const approvalCard =
    approval === null
      ? []
      : [
          h.section
            .attr('id', 'zen-approval')
            .attr('role', 'region')
            .attr('aria-label', 'Approval needed')
            .class(zenStyles.approvalHost)
            .children(
              h.div.class(zenStyles.approvalCard).children(
                h.div
                  .class(zenStyles.approvalHead)
                  .children(h.span.class(zenStyles.approvalTool).children(approval.tool), h.span.class(zenStyles.approvalLabel).children('Needs approval')),
                h.p.class(zenStyles.approvalReason).children(approval.reason === '' ? 'This tool call needs your approval before it runs.' : approval.reason),
                h.div.class(zenStyles.approvalActions).children(
                  h.button
                    .attr('type', 'button')
                    .attr('id', 'zen-approve-btn')
                    .disabled(model.approvalBusy)
                    .class(zenStyles.actionPrimary)
                    .on('click', () => ZenMessage.PressedApprove({ remember: false }))
                    .children('Allow'),
                  h.button
                    .attr('type', 'button')
                    .attr('id', 'zen-approve-thread-btn')
                    .disabled(model.approvalBusy)
                    .class(zenStyles.actionSecondary)
                    .on('click', () => ZenMessage.PressedApprove({ remember: true }))
                    .children('Allow in thread'),
                  h.button
                    .attr('type', 'button')
                    .attr('id', 'zen-reject-btn')
                    .disabled(model.approvalBusy)
                    .class(zenStyles.actionDangerGhost)
                    .on('click', () => ZenMessage.PressedReject())
                    .children('Deny'),
                ),
              ),
            ),
        ]

  const alternateAccount = model.fallbackAccounts.find(account => account.id !== '')
  const alternateLabel = alternateAccount === undefined ? '' : alternateAccount.displayName === '' ? alternateAccount.id : alternateAccount.displayName
  const alternateHint =
    alternateAccount !== undefined && alternateAccount.leftPercent !== undefined && alternateAccount.leftPercent !== null
      ? ` ${alternateLabel} has ${String(Math.round(alternateAccount.leftPercent))}% left.`
      : ''
  const quotaBanner = !isQuotaError(model.error)
    ? []
    : [
        h.div.class(zenStyles.approvalHost).children(
          h.section
            .attr('id', 'zen-quota-banner')
            .class(zenStyles.detailSection)
            .style({ width: '100%', maxWidth: '720px', boxSizing: 'border-box' })
            .children(
              h.span.class(zenStyles.detailLabel).children('This account has no quota left'),
              h.p.class(zenStyles.detailText).children(`Your message is kept.${alternateHint}`),
              h.div.class(zenStyles.approvalActions).children(
                ...(alternateAccount === undefined
                  ? []
                  : [
                      h.button
                        .attr('type', 'button')
                        .attr('id', 'zen-quota-fallback')
                        .class(zenStyles.actionPrimary)
                        .on('click', () => ZenMessage.ContinuedWithAccount({ accountId: alternateAccount.id }))
                        .children(`Continue with ${alternateLabel}`),
                    ]),
                h.button
                  .attr('type', 'button')
                  .attr('id', 'zen-quota-usage')
                  .class(zenStyles.actionSecondary)
                  .on('click', () => ZenMessage.SelectedTab({ tab: 'zen.tab.usage' }))
                  .children('Open Usage'),
                h.button
                  .attr('type', 'button')
                  .attr('id', 'zen-quota-wait')
                  .class(zenStyles.ghostControl)
                  .on('click', () => ZenMessage.DismissedError())
                  .children('Wait'),
              ),
            ),
        ),
      ]

  const waitingReview = model.waitingReview
  const reviewReadyCard =
    waitingReview === null || model.diffOpen || model.previewOpen
      ? []
      : [
          h.div.class(zenStyles.approvalHost).children(
            h.section
              .attr('id', 'zen-review-ready')
              .class(zenStyles.detailSection)
              .style({ width: '100%', maxWidth: '720px', boxSizing: 'border-box' })
              .children(
                h.span.class(zenStyles.detailLabel).children('Ready for your review'),
                ...(waitingReview.title === '' ? [] : [h.p.class(zenStyles.detailText).children(waitingReview.title)]),
                ...(waitingReview.summary === '' ? [] : [h.p.class(zenStyles.detailHint).children(waitingReview.summary)]),
                ...(waitingReview.additions === 0 && waitingReview.deletions === 0 && waitingReview.filesCount === 0
                  ? []
                  : [
                      h.span
                        .class(zenStyles.detailMeta)
                        .children(
                          `+${String(waitingReview.additions)} -${String(waitingReview.deletions)} · ${String(waitingReview.filesCount)} ${waitingReview.filesCount === 1 ? 'file' : 'files'}`,
                        ),
                    ]),
                h.div.class(zenStyles.approvalActions).children(
                  h.button
                    .attr('type', 'button')
                    .attr('id', 'zen-review-preview')
                    .class(zenStyles.actionSecondary)
                    .on('click', () =>
                      ZenMessage.UpdatedPreviewState({
                        open: true,
                        loading: false,
                        url: null,
                        title: waitingReview.title,
                        error: null,
                      }),
                    )
                    .children('Open in preview'),
                  h.button
                    .attr('type', 'button')
                    .attr('id', 'zen-review-changes')
                    .class(zenStyles.actionPrimary)
                    .on('click', openDiffFromPreview)
                    .children('See changes'),
                ),
              ),
          ),
        ]

  const hasUnsentAnnotations = model.annotations.some(annotation => !annotation.sent)
  const busy = isBusyRunState(model.runState)
  const hasDraft = model.draft.trim() !== '' || hasUnsentAnnotations || model.attachments.length > 0
  const canSend = hasDraft && !model.sending
  const composerActions = busy
    ? [
        ...(hasDraft
          ? [
              h.button
                .attr('type', 'button')
                .attr('id', 'zen-steer-btn')
                .disabled(model.sending || model.activeRunId === null)
                .class(zenStyles.actionSecondary)
                .on('mousedown', () => ZenMessage.ComposerFocusChanged({ focused: true }), { preventDefault: true })
                .on('click', () => ZenMessage.SubmittedPrompt({ steer: true }))
                .children(glyph(iconMasks.steer), 'Steer'),
              h.button
                .attr('type', 'button')
                .attr('id', 'zen-queue-btn')
                .attr('aria-label', 'Queue for after this turn')
                .attr('data-tip', 'Queue for after this turn')
                .disabled(!canSend)
                .class(classes(zenStyles.roundButton, zenStyles.sendButton))
                .on('mousedown', () => ZenMessage.ComposerFocusChanged({ focused: true }), { preventDefault: true })
                .on('click', () => ZenMessage.SubmittedPrompt({}))
                .children(glyph(iconMasks.send)),
            ]
          : []),
        h.button
          .attr('type', 'button')
          .attr('id', 'zen-stop-btn')
          .attr('aria-label', 'Stop')
          .attr('data-tip', 'Stop')
          .disabled(model.activeRunId === null)
          .class(classes(zenStyles.roundButton, zenStyles.stopButton))
          .on('mousedown', () => ZenMessage.ComposerFocusChanged({ focused: true }), { preventDefault: true })
          .on('click', () => ZenMessage.PressedStop())
          .children(glyph(iconMasks.stop)),
      ]
    : [
        h.button
          .attr('type', 'button')
          .attr('id', 'zen-send-btn')
          .attr('aria-label', 'Send')
          .attr('data-tip', 'Send')
          .disabled(!canSend)
          .class(classes(zenStyles.roundButton, zenStyles.sendButton))
          .on('mousedown', () => ZenMessage.ComposerFocusChanged({ focused: true }), { preventDefault: true })
          .on('click', () => ZenMessage.SubmittedPrompt({}))
          .children(glyph(iconMasks.send)),
      ]

  const sendingStatus =
    model.sending && model.activeThreadId === ''
      ? [
          h.p
            .attr('role', 'status')
            .class(zenStyles.composerStatus)
            .children(model.workspaceMode === 'workspace' ? 'Creating workspace and starting thread…' : 'Starting thread…'),
        ]
      : model.queued > 0 && model.activeThreadId !== ''
        ? [
            h.p
              .attr('role', 'status')
              .attr('data-zen-queued', String(model.queued))
              .class(zenStyles.composerStatus)
              .children(model.queued === 1 ? '1 message queued · sent after this turn' : `${String(model.queued)} messages queued · sent after this turn`),
          ]
        : []

  const attachButton = h.label
    .attr('id', 'zen-attach-btn')
    .attr('data-tip', 'Attach images')
    .class(classes(zenStyles.roundButton, zenStyles.attachButton))
    .children(
      glyph(iconMasks.attach),
      h.input
        .attr('id', 'zen-attach-input')
        .attr('type', 'file')
        .attr('accept', 'image/*')
        .attr('multiple', '')
        .attr('aria-label', 'Attach images')
        .class(zenStyles.fileInput)
        .value('')
        .on('change', ({ files }) => (files.length === 0 ? undefined : ZenMessage.PickedImages({ files }))),
    )

  const attachmentTray =
    model.attachments.length === 0
      ? []
      : [
          h.ul
            .attr('id', 'zen-attachments')
            .attr('aria-label', 'Attached images')
            .class(zenStyles.attachmentTray)
            .children(
              ...model.attachments.map((attachment, index) =>
                h.li
                  .key(`${attachment.name}:${String(index)}`)
                  .attr('data-zen-attachment', attachment.name)
                  .class(zenStyles.attachmentThumb)
                  .children(
                    h.img.attr('src', attachment.dataUrl).attr('alt', attachment.name).class(zenStyles.attachmentImage),
                    h.button
                      .attr('type', 'button')
                      .attr('aria-label', `Remove ${attachment.name}`)
                      .class(zenStyles.attachmentRemove)
                      .on('click', () => ZenMessage.RemovedImage({ index }))
                      .children(h.span.class(zenStyles.attachmentRemoveMark).children(glyph(iconMasks.close))),
                  ),
              ),
            ),
        ]

  const composer = h.footer
    .attr('id', 'zen-composer')
    .class(zenStyles.composer)
    .children(
      ...sendingStatus,
      ...attachmentTray,
      h.div.class(zenStyles.composerInner).children(
        attachButton,
        h.textarea
          .attr('id', 'zen-input')
          .attr('rows', '1')
          .attr('aria-label', 'Message')
          .attr('placeholder', busy ? 'Queue a message…' : 'Message…')
          .class(zenStyles.input)
          .value(model.draft)
          .on('focus', () => ZenMessage.ComposerFocusChanged({ focused: true }))
          .on('blur', () => ZenMessage.ComposerFocusChanged({ focused: false }))
          .on('input', ({ value }) => ZenMessage.TypedDraft({ text: value }))
          .on('keydown', ({ key, shift, alt, composing }) => (composing || key !== 'Enter' || shift || alt ? undefined : ZenMessage.SubmittedPrompt({})), {
            preventDefault: true,
          }),
        h.div.class(zenStyles.composerActions).children(...composerActions),
      ),
    )

  const annotationsBar = hasUnsentAnnotations
    ? [
        renderAnnotationsBar(h, {
          annotations: model.annotations,
          expanded: model.annotationsOpen,
          onToggle: () => ZenMessage.ToggledAnnotationsBar(),
          onEdit: id => ZenMessage.StartedEditAnnotation({ id }),
          onSend: () => ZenMessage.SubmittedPrompt({}),
          onDelete: id => ZenMessage.DeletedAnnotation({ id }),
          onDeleteAll: () => ZenMessage.DeletedAllAnnotations(),
        }),
      ]
    : []

  const inspectedAnnotation =
    model.inspectedAnnotationId === null ? undefined : model.annotations.find(annotation => annotation.id === model.inspectedAnnotationId)
  const unsentAnnotations = model.annotations.filter(annotation => !annotation.sent)
  const inspectedIndex = inspectedAnnotation === undefined ? -1 : unsentAnnotations.findIndex(annotation => annotation.id === inspectedAnnotation.id)
  const answerForInspected = (): string | null => {
    if (inspectedAnnotation === undefined || !inspectedAnnotation.sent) return null
    const afterIndex =
      inspectedAnnotation.messageId !== undefined && inspectedAnnotation.messageId !== null
        ? model.messages.findIndex(msg => msg.id === inspectedAnnotation.messageId)
        : -1
    const reply = model.messages.slice(afterIndex + 1).find(msg => msg.role === 'assistant' && msg.text.trim() !== '')
    return reply?.text ?? null
  }
  const annotationDetailSheet =
    inspectedAnnotation === undefined
      ? []
      : [
          renderAnnotationSheet(h, {
            annotation: inspectedAnnotation,
            indexLabel: `${String(Math.max(1, inspectedIndex + 1))} of ${String(Math.max(1, unsentAnnotations.length))}`,
            sentLabel: `Sent ${formatRelativeTime(inspectedAnnotation.createdAt)}`,
            answerText: answerForInspected(),
            onClose: () => ZenMessage.InspectedAnnotation({ id: null }),
            onEdit: () => ZenMessage.StartedEditAnnotation({ id: inspectedAnnotation.id }),
            onDelete: () => ZenMessage.DeletedAnnotation({ id: inspectedAnnotation.id }),
            onAnnotateAgain: () =>
              ZenMessage.StartedAnnotation({
                quote: inspectedAnnotation.quote,
                file: inspectedAnnotation.file,
                line: inspectedAnnotation.line,
                messageId: inspectedAnnotation.messageId ?? null,
              }),
          }),
        ]

  const annotateComposer =
    model.annotateTarget === null
      ? []
      : [
          renderAnnotateComposer(h, {
            quote: model.annotateTarget.quote,
            file: model.annotateTarget.file,
            line: model.annotateTarget.line,
            draft: model.annotateDraft,
            onInput: value => ZenMessage.TypedAnnotationDraft({ text: value }),
            onCancel: () => ZenMessage.CancelledAnnotation(),
            onAdd: () => ZenMessage.AddedAnnotation(),
          }),
        ]

  const dockHidden = shouldHideDock(model)
  const visibleTabs = pageSlots
    .ordered('zen.tabs', { active: model.activeTab })
    .filter(entry => entry.id === 'zen.tab.threads' || entry.id === 'zen.tab.settings' || !model.prefs.hiddenItems.includes(entry.id))
  const activeTab = visibleTabs.some(tab => tab.id === model.activeTab) ? model.activeTab : (visibleTabs[0]?.id ?? model.activeTab)
  const placement = dockPlacement(model)
  const threadDock = placement === 'hidden' ? [] : [renderDock(h, model, visibleTabs, activeTab).attr('data-zen-typing', placement === 'typing' ? 'true' : 'false')]

  return h.div
    .attr('data-zen', '')
    .attr('data-zen-screen', 'thread')
    .attr('data-zen-dock-hidden', dockHidden ? 'true' : 'false')
    .class(zenStyles.root)
    .children(
      header,
      main,
      ...optionsDock,
      ...quotaBanner,
      ...reviewReadyCard,
      ...approvalCard,
      ...annotationsBar,
      ...annotationDetailSheet,
      ...annotateComposer,
      composer,
      ...threadDock,
    )
}

export const zenView = (h: Html.H<ZenMessageValue>, model: ZenModelValue) => (model.screen === 'tabs' ? zenTabsView(h, model) : zenThreadView(h, model))
