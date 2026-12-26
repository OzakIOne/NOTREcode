import { Html } from '@effect/ui/html'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { beforeEach, describe, it } from '@effect/vitest'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { pageSlots, slotSource, type SlotEntry, type SlotSource } from '@notrecode/web-plugin/page-sources'
import { slotItemChild } from '@notrecode/web-plugin/slot-items'
import { resolveSlot } from '@notrecode/runtime-contracts/slot-order'
import { Effect, Schema } from 'effect'
import { ZenAppNoDeps } from '../src/ui/zen-app.ts'
import {
  ApproveRun,
  InspectSymbol,
  LoadActiveRuns,
  LoadFallbackAccounts,
  LoadProjects,
  LoadThread,
  LoadWaitingReview,
  NavigateFull,
  QueueMessage,
  ReadExternalFile,
  ReadImages,
  RejectRun,
  SteerRun,
  SaveZenPrefs,
  SendPrompt,
  SyncThreadUrl,
} from '../src/ui/zen-commands.ts'
import { ZenMessage, type ZenApproval, type ZenThreadItem } from '../src/ui/zen-state.ts'

const alphaProject = { path: '/repo/alpha', name: 'alpha', threads: 2, lastUsedAt: 2_000 }
const betaProject = { path: '/repo/beta', name: 'beta', threads: 2, lastUsedAt: 1_000 }
const projects = [alphaProject, betaProject]

const thread = (overrides: Partial<typeof ZenThreadItem.Type>): typeof ZenThreadItem.Type => ({
  id: 't1',
  title: 'Alpha bug',
  project: '/repo/alpha',
  updatedAt: 1_000,
  state: 'idle',
  waitingOn: '',
  activity: '',
  settled: false,
  unread: false,
  host: 'local',
  ...overrides,
})

const activeThread = thread({ id: 't1', title: 'Alpha bug', project: '/repo/alpha', state: 'waiting', waitingOn: 'approval' })

const approval = {
  runId: 'r1',
  key: 'approval-1',
  tool: 'shell.run',
  reason: 'Run the test suite',
  digest: null,
} satisfies typeof ZenApproval.Type

const tabsProps = { initialThreadId: '', initialThemeMode: 'system' } satisfies {
  readonly initialThreadId: string
  readonly initialThemeMode: 'system' | 'light' | 'dark'
}

const threadProps = { initialThreadId: 't1', initialThemeMode: 'system' } satisfies {
  readonly initialThreadId: string
  readonly initialThemeMode: 'system' | 'light' | 'dark'
}

const testIsland = (name: string): IslandModule => ({
  component: Html.component({ name, model: Schema.String, message: Schema.Never, events: IslandEvents }).make({
    init: $ => $.set(name),
    update: {},
    view: h => h.span.attr('data-test-island', name).children(name),
  }),
  events: IslandEvents,
})

interface TestSlotEntry extends SlotEntry {
  readonly slot: string
  readonly rank?: number | undefined
  readonly replace?: string | undefined
  readonly island: IslandModule
}

const slotEntry = (
  slot: string,
  id: string,
  title: string,
  islandName: string,
  options: { readonly icon?: string; readonly rank?: number; readonly replace?: string } = {},
): TestSlotEntry => ({
  slot,
  id,
  title,
  island: testIsland(islandName),
  ...options,
})

const tabEntry = (id: string, title: string, icon: string, rank: number): TestSlotEntry => slotEntry('zen.tabs', id, title, `${title}Tab`, { icon, rank })

const baseTabs: ReadonlyArray<TestSlotEntry> = [
  tabEntry('zen.tab.threads', 'Threads', 'threads', 100),
  tabEntry('zen.tab.projects', 'Projects', 'folder', 150),
  tabEntry('zen.tab.settings', 'Settings', 'settings', 900),
]

const makeSlotSource = (entries: ReadonlyArray<TestSlotEntry>): SlotSource => {
  const bySlot = new Map<string, Array<TestSlotEntry>>()
  for (const entry of entries) {
    const existing = bySlot.get(entry.slot)
    if (existing === undefined) bySlot.set(entry.slot, [entry])
    else existing.push(entry)
  }
  const orderedFor = (slot: string): ReadonlyArray<TestSlotEntry> => resolveSlot(bySlot.get(slot) ?? []).ordered
  return {
    ordered: slot =>
      orderedFor(slot).map(entry => ({
        id: entry.id,
        title: entry.title,
        icon: entry.icon,
        plugin: entry.plugin,
        requires: entry.requires,
        fallback: entry.fallback,
      })),
    load: (slot, id) => Promise.resolve(orderedFor(slot).find(entry => entry.id === id)?.island),
    version: () => 1,
    subscribe: () => () => undefined,
  }
}

const withSlots = <A, E, R>(entries: ReadonlyArray<TestSlotEntry>, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.suspend(() => {
    const before = slotSource()
    pageSlots.provide(makeSlotSource(entries))
    return Effect.ensuring(
      effect,
      Effect.sync(() => pageSlots.provide(before)),
    )
  })

const loadedTabs = Effect.gen(function* () {
  const s = yield* HtmlScene.make(ZenAppNoDeps, tabsProps)
  s.expectExact(LoadProjects.make()).resolve(LoadProjects, ZenMessage.ProjectsLoaded({ projects }))

  return s
})

const loadedThread = Effect.gen(function* () {
  const s = yield* HtmlScene.make(ZenAppNoDeps, threadProps)
  s.expectExact(LoadProjects.make(), LoadThread.make({ threadId: 't1' }), LoadActiveRuns.make({ threadId: 't1' }), LoadWaitingReview.make({ threadId: 't1' }))
    .resolve(LoadProjects, ZenMessage.ProjectsLoaded({ projects }))
    .resolve(LoadThread, ZenMessage.ActiveThreadLoaded({ thread: activeThread }))
    .resolve(LoadActiveRuns, ZenMessage.RunCleared())
    .resolve(LoadWaitingReview, ZenMessage.WaitingReviewLoaded({ threadId: 't1', review: null }))

  return s
})

describe('Zen app', () => {
  beforeEach(() => {
    globalThis.localStorage?.clear()
  })

  it.effect('renders bottom dock tabs dynamically from zen.tabs slot contributions', () =>
    withSlots(
      baseTabs,
      Effect.gen(function* () {
        const s = yield* loadedTabs
        const threadTab = s.expect(Locator.attr('id', 'zen-tab-threads'))
        threadTab.toHaveText('Threads')
        s.expect(Locator.attr('id', 'zen-tab-threads')).toHaveAttribute('aria-current', 'true')
        s.expect(Locator.attr('id', 'zen-tabbar')).toExist()
        s.expect(Locator.attr('id', 'zen-tab-projects')).toHaveText('Projects')
        s.expect(Locator.attr('id', 'zen-tab-projects')).toHaveAttribute('aria-current', 'false')
        s.expect(Locator.attr('id', 'zen-tab-settings')).toHaveText('Settings')
        s.expect(Locator.attr('id', 'zen-tab-settings')).toHaveAttribute('aria-current', 'false')
        s.expect(Locator.attr('data-slot-item', 'zen.tab.threads')).toExist()
        s.expect(Locator.attr('data-slot-item', 'zen.tab.projects')).toBeAbsent()
        s.expect(Locator.attr('data-slot-item', 'zen.tab.settings')).toBeAbsent()

        s.click(Locator.attr('id', 'zen-tab-projects'))
          .expect(Locator.attr('id', 'zen-tab-projects'))
          .toHaveAttribute('aria-current', 'true')
          .expect(Locator.attr('data-slot-item', 'zen.tab.projects'))
          .toExist()
          .expect(Locator.attr('data-slot-item', 'zen.tab.threads'))
          .toBeAbsent()
          .expect(Locator.attr('data-slot-item', 'zen.tab.settings'))
          .toBeAbsent()

        s.click(Locator.attr('id', 'zen-tab-settings'))
          .expect(Locator.attr('id', 'zen-tab-settings'))
          .toHaveAttribute('aria-current', 'true')
          .expect(Locator.attr('data-slot-item', 'zen.tab.settings'))
          .toExist()
          .expect(Locator.attr('data-slot-item', 'zen.tab.projects'))
          .toBeAbsent()

        s.click(Locator.attr('id', 'zen-tab-threads'))
          .expect(Locator.attr('data-slot-item', 'zen.tab.threads'))
          .toExist()
          .expect(Locator.attr('data-slot-item', 'zen.tab.settings'))
          .toBeAbsent()
      }),
    ),
  )

  it.effect('third-party plugin tabs and SlotItem.replace work without modifying plugins/zen', () =>
    withSlots(
      [
        ...baseTabs,
        slotEntry('zen.tabs', 'custom.tab.notes', 'Notes', 'NotesTab', { icon: 'book', rank: 250 }),
        slotEntry('zen.tabs', 'custom.tab.work', 'Work', 'WorkTab', { icon: 'layers', replace: 'zen.tab.projects' }),
      ],
      Effect.gen(function* () {
        const s = yield* loadedTabs
        s.expect(Locator.attr('id', 'zen-tabbar')).toExist()
        s.expect(Locator.attr('id', 'zen-tab-custom-tab-notes')).toHaveText('Notes')
        s.expect(Locator.attr('id', 'zen-tab-custom-tab-work')).toHaveText('Work')
        s.expect(Locator.attr('id', 'zen-tab-projects')).toBeAbsent()
        s.expect(Locator.attr('data-slot-item', 'zen.tab.threads')).toExist()

        s.click(Locator.attr('id', 'zen-tab-custom-tab-notes'))
          .expect(Locator.attr('id', 'zen-tab-custom-tab-notes'))
          .toHaveAttribute('aria-current', 'true')
          .expect(Locator.inside(Locator.attr('data-zen-screen', 'tabs'), Locator.attr('data-slot-item', 'custom.tab.notes')))
          .toExist()
          .expect(Locator.attr('data-slot-item', 'zen.tab.threads'))
          .toBeAbsent()

        s.childEmit(
          slotItemChild('zen.tabs', 'custom.tab.notes', { active: 'custom.tab.notes' }),
          'zen-tab:custom.tab.notes:custom.tab.notes',
          IslandEvents.Answered({ value: { _zen: 'selectTab', tab: 'custom.tab.work' } }),
        )
          .expect(Locator.attr('id', 'zen-tab-custom-tab-work'))
          .toHaveAttribute('aria-current', 'true')
          .expect(Locator.attr('data-slot-item', 'custom.tab.work'))
          .toExist()
          .expect(Locator.attr('data-slot-item', 'custom.tab.notes'))
          .toBeAbsent()
      }),
    ),
  )

  it.effect('thread timeline renders plugin timeline.card and markdown.comment slots without losing features', () =>
    withSlots(
      [
        slotEntry('timeline.card:questions.ask', 'questions.card', 'Question', 'QuestionCard'),
        slotEntry('markdown.comment:notreui', 'notreui.card', 'NOTREui card', 'NotreUiCard'),
      ],
      Effect.gen(function* () {
        const s = yield* loadedThread
        const text = 'Here is the plan:\n\n<!--notreui\nroot = Card("Plan", [Text("Ship it")])\n-->'
        s.subscription(
          'zen/messages/t1',
          ZenMessage.MessagesSnapshot({
            threadId: 't1',
            messages: [
              {
                id: 'm1',
                seq: 1,
                role: 'assistant',
                authorLabel: 'assistant',
                text,
                attachmentNames: [],
                tools: [
                  {
                    callId: 'call-q1',
                    tool: 'questions.ask',
                    status: 'done',
                    input: '{"questions":[]}',
                    output: '{"answers":[]}',
                    isError: false,
                  },
                ],
                extensions: [],
                at: 2_000,
              },
            ],
          }),
        )
          .expect(Locator.attr('id', 'zen-timeline'))
          .toExist()
          .expect(Locator.inside(Locator.attr('id', 'zen-timeline'), Locator.attr('data-slot-item', 'questions.card')))
          .toExist()
          .expect(Locator.inside(Locator.attr('id', 'zen-timeline'), Locator.attr('data-markdown-comment', 'notreui')))
          .toExist()
          .expect(Locator.inside(Locator.attr('id', 'zen-timeline'), Locator.attr('data-slot-item', 'notreui.card')))
          .toExist()
          .expect(Locator.text('Here is the plan:'))
          .toExist()
          .expect(Locator.text('root = Card("Plan", [Text("Ship it")])'))
          .toBeAbsent()
      }),
    ),
  )

  it.effect('new thread screen mounts zen.thread.start islands and sends with workspace/host/model options', () =>
    withSlots(
      [
        ...baseTabs,
        slotEntry('zen.thread.start', 'zen.start.fleet', 'Fleet host picker', 'StartFleet', { icon: 'globe', rank: 100 }),
        slotEntry('zen.thread.start', 'zen.start.model', 'Model & reasoning picker', 'StartModel', { icon: 'model', rank: 150 }),
        slotEntry('zen.thread.start', 'zen.start.workspace', 'Workspace & branch', 'StartWorkspace', { icon: 'folder', rank: 200 }),
      ],
      Effect.gen(function* () {
        const s = yield* loadedTabs
        s.click(Locator.attr('id', 'zen-new-fab'))
          .expectExact(SyncThreadUrl.make({ threadId: '' }))
          .resolve(SyncThreadUrl, ZenMessage.DismissedError())
          .expect(Locator.attr('id', 'zen-empty'))
          .toExist()
          .expect(Locator.attr('data-zen-suggestion'))
          .toBeAbsent()
          .expect(Locator.attr('data-slot-item', 'zen.start.fleet'))
          .toExist()
          .expect(Locator.attr('data-slot-item', 'zen.start.workspace'))
          .toExist()
          .expect(Locator.attr('data-slot-item', 'zen.start.model'))
          .toExist()

        s.childEmit(
          slotItemChild('zen.thread.start', 'zen.start.fleet', { project: '' }),
          'zen-start::zen.start.fleet',
          IslandEvents.Answered({ value: { _zen: 'host', host: 'gpu-box' } }),
        )
          .childEmit(
            slotItemChild('zen.thread.start', 'zen.start.workspace', { project: '' }),
            'zen-start::zen.start.workspace',
            IslandEvents.Answered({ value: { _zen: 'workspace', mode: 'workspace', branch: 'feature/zen' } }),
          )
          .childEmit(
            slotItemChild('zen.thread.start', 'zen.start.model', { project: '' }),
            'zen-start::zen.start.model',
            IslandEvents.Answered({ value: { _zen: 'model', model: 'claude-sonnet', effort: 'high' } }),
          )

        const afterOptions = s
          .type(Locator.attr('id', 'zen-input'), 'Build phone Zen')
          .click(Locator.attr('id', 'zen-send-btn'))
          .expectExact(
            SendPrompt.make({
              attachments: [],
              threadId: '',
              text: 'Build phone Zen',
              newThreadProject: '',
              workspaceMode: 'workspace',
              branch: 'feature/zen',
              model: 'claude-sonnet',
              effort: 'high',
            }),
          )
          .resolve(
            SendPrompt,
            ZenMessage.PromptStarted({
              threadId: 't-new',
              threadTitle: 'Build phone Zen',
              threadProject: null,
              runId: 'r-new',
            }),
          )
          .expectExact(SyncThreadUrl.make({ threadId: 't-new' }), LoadProjects.make())
          .resolve(SyncThreadUrl, ZenMessage.DismissedError())
          .resolve(LoadProjects, ZenMessage.ProjectsLoaded({ projects }))
        afterOptions
          .expect(Locator.attr('id', 'zen-header'))
          .toHaveText(/Build phone Zen/u)
          .expect(Locator.attr('id', 'zen-timeline'))
          .toExist()
      }),
    ),
  )

  it.effect('changes reader switches modes, annotates a diff line, and folds annotations into prompt send', () =>
    withSlots(
      [slotEntry('zen.thread.header', 'zen.header.diff', 'Changes viewer', 'HeaderDiff', { icon: 'diff', rank: 100 })],
      Effect.gen(function* () {
        const patch = [
          'diff --git a/src/a.ts b/src/a.ts',
          '--- a/src/a.ts',
          '+++ b/src/a.ts',
          '@@ -1,2 +1,4 @@',
          ' const alpha = 1',
          '+export function beta() {',
          '+  return 2',
          ' }',
          'diff --git a/src/b.ts b/src/b.ts',
          '--- a/src/b.ts',
          '+++ b/src/b.ts',
          '@@ -1 +1 @@',
          '-interface Old {',
          '+interface Fresh {',
        ].join('\n')

        const s = yield* loadedThread
        s.expect(Locator.inside(Locator.attr('id', 'zen-header'), Locator.attr('data-slot-item', 'zen.header.diff'))).toExist()
        s.childEmit(
          slotItemChild('zen.thread.header', 'zen.header.diff', { threadId: 't1', project: '/repo/alpha' }),
          'zen-hdr:t1:zen.header.diff',
          IslandEvents.Answered({ value: { _zen: 'diffState', open: true, loading: false, patch, error: null } }),
        )
          .expect(Locator.attr('id', 'zen-diff-pane'))
          .toExist()
          .expect(Locator.attr('data-kind', 'add'))
          .toExist()

        s.click(Locator.attr('data-zen-reader-mode', 'files'))
          .expect(Locator.attr('data-zen-file-row', 'src/a.ts'))
          .toExist()
          .expect(Locator.attr('data-zen-file-row', 'src/b.ts'))
          .toExist()

        s.click(Locator.attr('data-zen-reader-mode', 'outline'))
          .expect(Locator.attr('data-zen-outline-symbol', 'alpha'))
          .toExist()
          .expect(Locator.attr('data-zen-outline-symbol', 'beta'))
          .toHaveAttribute('data-zen-outline-line', '2')

        s.click(Locator.attr('data-zen-reader-mode', 'review'))
          .expect(Locator.text('No annotations on these changes.'))
          .toExist()
          .expect(Locator.attr('data-zen-review-decision', 'accept'))
          .toExist()
          .expect(Locator.attr('data-zen-review-decision', 'reject'))
          .toExist()

        s.click(Locator.attr('data-zen-reader-mode', 'code'))
          .click(Locator.attr('data-zen-diff-line', '2'))
          .expect(Locator.attr('id', 'zen-annotate-sheet'))
          .toExist()
          .type(Locator.attr('id', 'zen-annotate-input'), 'Rename this helper')
          .click(Locator.attr('data-zen-annotate-add'))
          .expect(Locator.attr('id', 'zen-annotate-sheet'))
          .toBeAbsent()
          .expect(Locator.attr('id', 'zen-annotations-toggle'))
          .toExist()
          .expect(Locator.text('src/a.ts:2'))
          .toExist()
          .expect(Locator.text('Rename this helper'))
          .toExist()
          .expect(Locator.attr('data-zen-annotated'))
          .toExist()

        s.type(Locator.attr('id', 'zen-input'), 'Please explain this change')
          .click(Locator.attr('id', 'zen-send-btn'))
          .expectExact(
            SendPrompt.make({
              attachments: [],
              threadId: 't1',
              text: '> src/a.ts:2\nRename this helper\n\nPlease explain this change',
              newThreadProject: '',
              workspaceMode: 'checkout',
              branch: '',
            }),
          )
          .resolve(
            SendPrompt,
            ZenMessage.PromptStarted({
              threadId: 't1',
              threadTitle: 'Alpha bug',
              threadProject: '/repo/alpha',
              runId: 'r1',
            }),
          )
          .expectExact(SyncThreadUrl.make({ threadId: 't1' }))
          .resolve(SyncThreadUrl, ZenMessage.DismissedError())
          .expect(Locator.attr('id', 'zen-annotations-toggle'))
          .toBeAbsent()
      }),
    ),
  )

  it.effect('handles inline approval allow, reject, streaming text, and switch to full workspace', () =>
    withSlots(
      baseTabs,
      Effect.gen(function* () {
        const s = yield* loadedThread
        s.expect(Locator.attr('id', 'zen-streaming'))
          .toBeAbsent()
          .subscription('zen/events/t1', ZenMessage.StreamTextDelta({ runId: 'r1', step: 1, delta: 'Working on **it**' }))
          .expect(Locator.attr('id', 'zen-streaming'))
          .toExist()
          .expect(Locator.inside(Locator.attr('id', 'zen-streaming'), Locator.tag('strong')))
          .toHaveText('it')
          .subscription('zen/runs/t1', ZenMessage.RunUpdated({ runId: 'r1', state: 'waitingApproval', approval }))
          .expect(Locator.attr('id', 'zen-approval'))
          .toExist()
          .expect(Locator.text('shell.run'))
          .toExist()
          .expect(Locator.text('Run the test suite'))
          .toExist()
          .expect(Locator.attr('id', 'zen-approve-btn'))
          .toExist()
          .expect(Locator.attr('id', 'zen-approve-thread-btn'))
          .toExist()
          .expect(Locator.attr('id', 'zen-reject-btn'))
          .toExist()

        s.click(Locator.attr('id', 'zen-approve-btn'))
          .expectExact(ApproveRun.make({ runId: 'r1', key: 'approval-1', digest: null, remember: false }))
          .resolve(ApproveRun, ZenMessage.ApprovalSettled({ error: null }))
          .expect(Locator.attr('id', 'zen-approval'))
          .toBeAbsent()

        s.subscription('zen/runs/t1', ZenMessage.RunUpdated({ runId: 'r1', state: 'waitingApproval', approval }))
          .click(Locator.attr('id', 'zen-approve-thread-btn'))
          .expectExact(ApproveRun.make({ runId: 'r1', key: 'approval-1', digest: null, remember: true }))
          .resolve(ApproveRun, ZenMessage.ApprovalSettled({ error: null }))
          .expect(Locator.attr('id', 'zen-approval'))
          .toBeAbsent()

        s.subscription('zen/runs/t1', ZenMessage.RunUpdated({ runId: 'r1', state: 'waitingApproval', approval }))
          .click(Locator.attr('id', 'zen-reject-btn'))
          .expectExact(RejectRun.make({ runId: 'r1', key: 'approval-1', digest: null }))
          .resolve(RejectRun, ZenMessage.ApprovalSettled({ error: null }))
          .expect(Locator.attr('id', 'zen-approval'))
          .toBeAbsent()

        s.click(Locator.attr('id', 'zen-full-btn'))
          .expectExact(NavigateFull.make({ threadId: 't1' }))
          .resolve(NavigateFull, ZenMessage.DismissedError())
      }),
    ),
  )

  it.effect('attaches picked images to the composer and sends them with the prompt', () =>
    withSlots(
      baseTabs,
      Effect.gen(function* () {
        const s = yield* loadedThread
        const photo = new File(['png'], 'cart.png', { type: 'image/png' })
        const notes = new File(['txt'], 'notes.txt', { type: 'text/plain' })
        const picked = { name: 'cart.png', mediaType: 'image/png', size: 3, dataUrl: 'data:image/png;base64,cG5n' }
        const second = { name: 'total.png', mediaType: 'image/png', size: 3, dataUrl: 'data:image/png;base64,cG5n' }
        s.change(Locator.attr('id', 'zen-attach-input'), { files: [photo, notes] })
          .expectExact(ReadImages.make({ files: [photo, notes] }))
          .resolve(ReadImages, ZenMessage.ImagesRead({ items: [picked, second], skipped: ['notes.txt'] }))
          .expect(Locator.attr('data-zen-attachment', 'cart.png'))
          .toExist()
          .expect(Locator.attr('id', 'zen-send-btn'))
          .toBeDisabled(false)
          .expect(Locator.text('Not attached: notes.txt'))
          .toExist()

        s.click(Locator.attr('aria-label', 'Remove total.png'))
          .expect(Locator.attr('data-zen-attachment', 'total.png'))
          .toBeAbsent()
          .click(Locator.attr('id', 'zen-send-btn'))
          .expectExact(
            SendPrompt.make({
              threadId: 't1',
              attachments: [picked],
              text: '',
              newThreadProject: '',
              workspaceMode: 'checkout',
              branch: '',
            }),
          )
          .resolve(SendPrompt, ZenMessage.PromptStarted({ threadId: 't1', threadTitle: 'Alpha bug', threadProject: '/repo/alpha', runId: 'r1' }))
          .expectExact(SyncThreadUrl.make({ threadId: 't1' }))
          .resolve(SyncThreadUrl, ZenMessage.DismissedError())
          .expect(Locator.attr('id', 'zen-attachments'))
          .toBeAbsent()
      }),
    ),
  )

  it.effect('queues a message typed during a turn and steers only on Steer', () =>
    withSlots(
      baseTabs,
      Effect.gen(function* () {
        const s = yield* loadedThread
        s.subscription('zen/runs/t1', ZenMessage.RunUpdated({ runId: 'r1', state: 'running', approval: null }))
          .type(Locator.attr('id', 'zen-input'), 'After this turn please')
          .click(Locator.attr('id', 'zen-queue-btn'))
          .expectExact(QueueMessage.make({ threadId: 't1', text: 'After this turn please', attachments: [] }))
          .resolve(QueueMessage, ZenMessage.MessageQueued())
          .expect(Locator.attr('data-zen-queued', '1'))
          .toHaveText('1 message queued · sent after this turn')

        s.type(Locator.attr('id', 'zen-input'), 'Change course now')
          .click(Locator.attr('id', 'zen-steer-btn'))
          .expectExact(SteerRun.make({ runId: 'r1', threadId: 't1', text: 'Change course now', attachments: [] }))
          .resolve(SteerRun, ZenMessage.SteerSent({ runId: 'r1' }))
          .subscription('zen/runs/t1', ZenMessage.RunUpdated({ runId: 'r2', state: 'running', approval: null }))
          .expect(Locator.attr('data-zen-queued'))
          .toBeAbsent()
      }),
    ),
  )

  it.effect('dynamic hiddenItems hides optional tabs and resets active tab to threads', () =>
    withSlots(
      baseTabs,
      Effect.gen(function* () {
        const s = yield* loadedTabs
        s.click(Locator.attr('id', 'zen-tab-projects'))
          .expect(Locator.attr('data-slot-item', 'zen.tab.projects'))
          .toExist()
          .expect(Locator.attr('data-slot-item', 'zen.tab.threads'))
          .toBeAbsent()

        const afterHide = s
          .childEmit(
            slotItemChild('zen.tabs', 'zen.tab.projects', { active: 'zen.tab.projects' }),
            'zen-tab:zen.tab.projects:zen.tab.projects',
            IslandEvents.Answered({ value: { _zen: 'toggleHidden', id: 'zen.tab.projects' } }),
          )
          .expectExact(SaveZenPrefs.make({ prefs: { hiddenItems: ['zen.tab.review', 'zen.tab.projects'] } }))
          .resolve(SaveZenPrefs, ZenMessage.DismissedError())
          .expect(Locator.inside(Locator.attr('id', 'zen-tabbar'), Locator.attr('id', 'zen-tab-projects')))
          .toBeAbsent()
          .expect(Locator.inside(Locator.attr('id', 'zen-tabbar'), Locator.attr('id', 'zen-tab-threads')))
          .toExist()
          .expect(Locator.inside(Locator.attr('id', 'zen-tabbar'), Locator.attr('id', 'zen-tab-settings')))
          .toExist()
          .expect(Locator.attr('id', 'zen-tab-threads'))
          .toHaveAttribute('aria-current', 'true')
          .expect(Locator.attr('data-slot-item', 'zen.tab.threads'))
          .toExist()
          .expect(Locator.attr('data-slot-item', 'zen.tab.projects'))
          .toBeAbsent()

        const threadsChild = slotItemChild('zen.tabs', 'zen.tab.threads', { active: 'zen.tab.threads' })
        afterHide
          .childEmit(threadsChild, 'zen-tab:zen.tab.threads:zen.tab.threads', IslandEvents.Answered({ value: { _zen: 'toggleHidden', id: 'zen.tab.threads' } }))
          .expect(Locator.attr('id', 'zen-tab-threads'))
          .toExist()
          .childEmit(
            threadsChild,
            'zen-tab:zen.tab.threads:zen.tab.threads',
            IslandEvents.Answered({ value: { _zen: 'toggleHidden', id: 'zen.tab.settings' } }),
          )
          .expect(Locator.attr('id', 'zen-tab-settings'))
          .toExist()
          .expect(Locator.attr('data-slot-item', 'zen.tab.threads'))
          .toExist()
      }),
    ),
  )

  it.effect('marks the bottom dock while typing and retries with fallback account on quota error', () =>
    withSlots(
      baseTabs,
      Effect.gen(function* () {
        const s = yield* loadedThread
        s.expect(Locator.attr('data-zen-dock')).toExist()
        s.expect(Locator.attr('data-zen-screen', 'thread')).toHaveAttribute('data-zen-dock-hidden', 'false')

        s.focus(Locator.attr('id', 'zen-input'))
          .expect(Locator.attr('data-zen-dock'))
          .toHaveAttribute('data-zen-typing', 'true')
          .expect(Locator.attr('data-zen-screen', 'thread'))
          .toHaveAttribute('data-zen-dock-hidden', 'true')

        s.blur(Locator.attr('id', 'zen-input')).expect(Locator.attr('data-zen-dock')).toHaveAttribute('data-zen-typing', 'false')

        s.type(Locator.attr('id', 'zen-input'), 'Keep my draft')
          .click(Locator.attr('id', 'zen-send-btn'))
          .expectExact(
            SendPrompt.make({
              attachments: [],
              threadId: 't1',
              text: 'Keep my draft',
              newThreadProject: '',
              workspaceMode: 'checkout',
              branch: '',
            }),
          )
          .resolve(SendPrompt, ZenMessage.Failed({ message: 'Codex 1 quota exhausted' }))
          .expectExact(LoadFallbackAccounts.make())
          .resolve(LoadFallbackAccounts, ZenMessage.FallbackAccountsLoaded({ accounts: [{ id: 'claude-work', displayName: 'Claude Work', leftPercent: 36 }] }))
          .expect(Locator.attr('id', 'zen-quota-banner'))
          .toExist()
          .expect(Locator.text('Claude Work has 36% left'))
          .toExist()

        s.click(Locator.attr('id', 'zen-quota-fallback'))
          .expectExact(
            SendPrompt.make({
              attachments: [],
              threadId: 't1',
              text: 'Keep my draft',
              newThreadProject: '',
              workspaceMode: 'checkout',
              branch: '',
              account: 'claude-work',
            }),
          )
          .resolve(SendPrompt, ZenMessage.PromptStarted({ threadId: 't1', threadTitle: 'Alpha bug', threadProject: '/repo/alpha', runId: 'r2' }))
          .expectExact(SyncThreadUrl.make({ threadId: 't1' }))
          .resolve(SyncThreadUrl, ZenMessage.DismissedError())
          .expect(Locator.attr('id', 'zen-quota-banner'))
          .toBeAbsent()
      }),
    ),
  )

  it.effect('code reader inspects base-side deleted symbols and jumps to external definitions with back stack', () =>
    withSlots(
      [slotEntry('zen.thread.header', 'zen.header.diff', 'Changes viewer', 'HeaderDiff', { icon: 'diff', rank: 100 })],
      Effect.gen(function* () {
        const patch = [
          'diff --git a/src/cart.ts b/src/cart.ts',
          '--- a/src/cart.ts',
          '+++ b/src/cart.ts',
          '@@ -1,2 +1,2 @@',
          '-const oldTotal = withTax(price)',
          '+const newTotal = taxOf(price)',
        ].join('\n')

        const s = yield* loadedThread
        s.childEmit(
          slotItemChild('zen.thread.header', 'zen.header.diff', { threadId: 't1', project: '/repo/alpha' }),
          'zen-hdr:t1:zen.header.diff',
          IslandEvents.Answered({ value: { _zen: 'diffState', open: true, loading: false, patch, error: null } }),
        )

        s.click(Locator.attr('data-zen-symbol', 'withTax'))
          .expectExact(InspectSymbol.make({ threadId: 't1', file: 'src/cart.ts', line: 1, col: 18, name: 'withTax', side: 'base' }))
          .resolve(
            InspectSymbol,
            ZenMessage.SymbolInspectionUpdated({
              inspection: {
                name: 'withTax',
                file: 'src/cart.ts',
                line: 1,
                side: 'base',
                loading: false,
                hover: 'const withTax: (n: number) => number',
                note: null,
                hint: null,
                definition: { path: 'src/tax.ts', line: 8 },
                references: [{ path: 'src/cart.ts', line: 1, preview: 'withTax(price)' }],
                untrustedFork: false,
              },
            }),
          )
          .expect(Locator.attr('id', 'zen-symbol-card'))
          .toExist()
          .expect(Locator.text('read before change'))
          .toExist()

        s.click(Locator.attr('data-zen-symbol-definition', 'src/tax.ts:8'))
          .expectExact(ReadExternalFile.make({ project: '/repo/alpha', threadId: 't1', path: 'src/tax.ts', line: 8 }))
          .resolve(
            ReadExternalFile,
            ZenMessage.ExternalFileLoaded({ path: 'src/tax.ts', text: 'export const taxOf = (n: number) => n * 0.1', line: 8, note: null }),
          )
          .expect(Locator.attr('data-zen-external-file', 'src/tax.ts'))
          .toExist()
          .expect(Locator.attr('id', 'zen-reader-back'))
          .toHaveText(/Back to src\/cart\.ts:1/u)

        s.click(Locator.attr('id', 'zen-reader-back'))
          .expect(Locator.attr('data-zen-external-file', 'src/tax.ts'))
          .toBeAbsent()
          .expect(Locator.attr('id', 'zen-reader-back'))
          .toBeAbsent()
      }),
    ),
  )

  it.effect('annotations can be inspected, edited, kept dotted after send, and show the answer', () =>
    withSlots(
      baseTabs,
      Effect.gen(function* () {
        const s = yield* loadedThread
        s.subscription(
          'zen/messages/t1',
          ZenMessage.MessagesSnapshot({
            threadId: 't1',
            messages: [
              {
                id: 'm1',
                seq: 1,
                role: 'assistant',
                authorLabel: 'claude',
                text: 'Tax is added once on its own line.',
                attachmentNames: [],
                tools: [],
                extensions: [],
                at: 1_000,
              },
              {
                id: 'm2',
                seq: 2,
                role: 'assistant',
                authorLabel: 'claude',
                text: 'Both done. Tax rate is now shown.',
                attachmentNames: [],
                tools: [],
                extensions: [],
                at: 2_000,
              },
            ],
          }),
        )

        s.click(Locator.attr('data-zen-annotate-msg', 'm1'))
          .type(Locator.attr('id', 'zen-annotate-input'), 'Show rate too')
          .click(Locator.attr('data-zen-annotate-add'))
          .expect(Locator.attr('data-zen-msg-annotation'))
          .toHaveAttribute('data-sent', 'false')

        s.click(Locator.attr('data-zen-msg-annotation'))
          .expect(Locator.attr('id', 'zen-annotation-detail'))
          .toExist()
          .click(Locator.attr('id', 'zen-annotation-edit'))
          .type(Locator.attr('id', 'zen-annotate-input'), 'Show rate: 8.1%')
          .click(Locator.attr('data-zen-annotate-add'))
          .expect(Locator.text('Show rate: 8.1%'))
          .toExist()

        s.click(Locator.attr('id', 'zen-send-btn'))
          .expectExact(
            SendPrompt.make({
              attachments: [],
              threadId: 't1',
              text: '> Tax is added once on its own line.\nShow rate: 8.1%',
              newThreadProject: '',
              workspaceMode: 'checkout',
              branch: '',
            }),
          )
          .resolve(SendPrompt, ZenMessage.PromptStarted({ threadId: 't1', threadTitle: 'Alpha bug', threadProject: '/repo/alpha', runId: 'r3' }))
          .expectExact(SyncThreadUrl.make({ threadId: 't1' }))
          .resolve(SyncThreadUrl, ZenMessage.DismissedError())
          .expect(Locator.attr('data-zen-msg-annotation'))
          .toHaveAttribute('data-sent', 'true')

        s.click(Locator.attr('data-zen-msg-annotation'))
          .expect(Locator.attr('id', 'zen-annotation-detail'))
          .toExist()
          .expect(Locator.attr('data-zen-annotation-answer'))
          .toHaveText(/Both done\. Tax rate is now shown\./u)
          .expect(Locator.attr('id', 'zen-annotation-again'))
          .toExist()
      }),
    ),
  )
})
