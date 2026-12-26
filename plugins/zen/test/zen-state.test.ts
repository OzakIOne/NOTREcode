import { assert, describe, it } from '@effect/vitest'
import type { Message, MessagePart } from '@notrecode/threads/contracts'
import { Schema } from 'effect'
import { extractOutline, parseUnifiedDiff } from '../src/ui/code-reader.ts'
import { formatAnnotationsForPrompt, type ZenAnnotationValue } from '../src/ui/zen-annotations.ts'
import {
  buildFullUrl,
  buildZenUrl,
  defaultZenUiPrefs,
  readInitialThreadId,
  readStoredMode,
  readZenUiPrefs,
  shouldOpenZenRoute,
  toggleHiddenItem,
  writeStoredMode,
  writeZenUiPrefs,
  ZEN_MODE_STORAGE_KEY,
  ZEN_PREFS_STORAGE_KEY,
  ZenUiPrefs,
} from '../src/ui/zen-mode-pref.ts'
import {
  filterPrs,
  filterThreads,
  formatCost,
  formatRelativeTime,
  formatResetCountdown,
  formatTokens,
  groupThreads,
  initialZenModel,
  isBusyRunState,
  isQuotaError,
  mergeThreadFacts,
  paceLabel,
  projectAccentHue,
  projectLabel,
  shouldHideDock,
  toZenMessageItem,
  upsertMessages,
  ZenMessage,
  ZenMessageItem,
  ZenModel,
  ZenPrItem,
  ZenQuotaWindow,
  ZenThreadFact,
  ZenThreadItem,
} from '../src/ui/zen-state.ts'
import { zenLauncher } from '../src/ui-metadata.ts'
import zenScenes from '../ui/scenes.ts'

const threadItem = (overrides: Partial<typeof ZenThreadItem.Type>): typeof ZenThreadItem.Type => ({
  id: 't1',
  title: 'First thread',
  project: '/Users/me/projects/alpha',
  updatedAt: 1_000,
  state: 'idle',
  waitingOn: '',
  activity: '',
  settled: false,
  unread: false,
  host: 'local',
  ...overrides,
})

const prItem = (overrides: Partial<typeof ZenPrItem.Type>): typeof ZenPrItem.Type => ({
  id: 'repo#1',
  repo: 'acme/app',
  number: 1,
  title: 'Fix login',
  url: 'https://github.com/acme/app/pull/1',
  state: 'OPEN',
  phase: 'watching',
  head: 'abc123',
  checks: 'passing',
  failingChecks: [],
  review: 'APPROVED',
  summary: 'Green',
  threadId: 't1',
  updatedAt: 1_000,
  ...overrides,
})

const quotaWindow = (overrides: Partial<typeof ZenQuotaWindow.Type>): typeof ZenQuotaWindow.Type => ({
  id: 'w1',
  label: 'Session',
  kind: 'session',
  leftPercent: 50,
  resetsAt: 2_000_000,
  windowMinutes: 300,
  ...overrides,
})

const message = (parts: ReadonlyArray<MessagePart>, overrides: Partial<Message> = {}): Message => ({
  id: 'm1',
  thread: 't1',
  seq: 1,
  parts: [...parts],
  author: { id: 'person:alice', kind: 'human', installation: null },
  onBehalfOf: null,
  correlationId: 'corr-1',
  at: 1_700_000_000_000,
  ...overrides,
})

const messageItem = (overrides: Partial<typeof ZenMessageItem.Type>): typeof ZenMessageItem.Type => ({
  id: 'm1',
  seq: 1,
  role: 'user',
  authorLabel: 'alice',
  text: 'hello',
  attachmentNames: [],
  tools: [],
  extensions: [],
  at: 1_000,
  ...overrides,
})

const annotation = (overrides: Partial<ZenAnnotationValue>): ZenAnnotationValue => ({
  id: 'a1',
  quote: '',
  note: '',
  file: null,
  line: null,
  sent: false,
  createdAt: 1_000,
  ...overrides,
})

describe('zen-mode-pref', () => {
  it('stores and reads the mode from localStorage safely', () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    const store = new Map<string, string>()
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
          store.set(key, value)
        },
      },
    })
    try {
      assert.isNull(readStoredMode())
      writeStoredMode('zen')
      assert.strictEqual(store.get(ZEN_MODE_STORAGE_KEY), 'zen')
      assert.strictEqual(readStoredMode(), 'zen')
      writeStoredMode('full')
      assert.strictEqual(readStoredMode(), 'full')
      store.set(ZEN_MODE_STORAGE_KEY, 'bogus')
      assert.isNull(readStoredMode())
    } finally {
      if (original === undefined) Reflect.deleteProperty(globalThis, 'localStorage')
      else Object.defineProperty(globalThis, 'localStorage', original)
    }
  })

  it('treats a throwing or missing localStorage as empty and never throws on write', () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('blocked')
      },
    })
    try {
      assert.isNull(readStoredMode())
      writeStoredMode('zen')
      assert.deepStrictEqual(readZenUiPrefs(), defaultZenUiPrefs)
      writeZenUiPrefs(defaultZenUiPrefs)
    } finally {
      if (original === undefined) Reflect.deleteProperty(globalThis, 'localStorage')
      else Object.defineProperty(globalThis, 'localStorage', original)
    }
  })

  it('reads and writes dynamic hiddenItems preferences in localStorage', () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    const store = new Map<string, string>()
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
          store.set(key, value)
        },
      },
    })
    try {
      assert.deepStrictEqual(readZenUiPrefs(), defaultZenUiPrefs)
      assert.isTrue(Schema.is(ZenUiPrefs)(defaultZenUiPrefs))

      const prefs = { hiddenItems: ['zen.tab.projects', 'zen.start.fleet'] }
      writeZenUiPrefs(prefs)
      assert.deepStrictEqual(JSON.parse(store.get(ZEN_PREFS_STORAGE_KEY) ?? ''), prefs)
      assert.deepStrictEqual(readZenUiPrefs(), prefs)

      store.set(ZEN_PREFS_STORAGE_KEY, JSON.stringify({ hiddenItems: ['custom.tab.notes'] }))
      assert.deepStrictEqual(readZenUiPrefs(), { hiddenItems: ['custom.tab.notes'] })

      store.set(ZEN_PREFS_STORAGE_KEY, JSON.stringify({}))
      assert.deepStrictEqual(readZenUiPrefs(), defaultZenUiPrefs)

      store.set(ZEN_PREFS_STORAGE_KEY, 'not json')
      assert.deepStrictEqual(readZenUiPrefs(), defaultZenUiPrefs)

      store.set(ZEN_PREFS_STORAGE_KEY, JSON.stringify({ hiddenItems: 'zen.tab.projects' }))
      assert.deepStrictEqual(readZenUiPrefs(), defaultZenUiPrefs)

      store.set(ZEN_PREFS_STORAGE_KEY, JSON.stringify({ hiddenItems: [1, 2] }))
      assert.deepStrictEqual(readZenUiPrefs(), defaultZenUiPrefs)
    } finally {
      if (original === undefined) Reflect.deleteProperty(globalThis, 'localStorage')
      else Object.defineProperty(globalThis, 'localStorage', original)
    }
  })

  it('toggles hidden item ids without mutating the existing list', () => {
    const initial = ['zen.tab.projects'] as const
    const hidden = toggleHiddenItem(initial, 'zen.tab.projects')
    assert.deepStrictEqual(hidden, [])
    assert.deepStrictEqual(initial, ['zen.tab.projects'])
    assert.deepStrictEqual(toggleHiddenItem(initial, 'custom.tab.notes'), ['zen.tab.projects', 'custom.tab.notes'])
  })

  it('opens the Zen route only on phone viewports, respecting stored mode and overrides', () => {
    assert.isFalse(shouldOpenZenRoute({ search: '?zen=1', storedMode: null, isPhoneViewport: false }))
    assert.isFalse(shouldOpenZenRoute({ search: '?zen=1', storedMode: 'zen', isPhoneViewport: false }))
    assert.isFalse(shouldOpenZenRoute({ search: '', storedMode: 'zen', isPhoneViewport: false }))

    assert.isTrue(shouldOpenZenRoute({ search: '?zen=1', storedMode: null, isPhoneViewport: true }))
    assert.isTrue(shouldOpenZenRoute({ search: '?zen', storedMode: 'full', isPhoneViewport: true }))
    assert.isTrue(shouldOpenZenRoute({ search: '', storedMode: 'zen', isPhoneViewport: true }))

    assert.isFalse(shouldOpenZenRoute({ search: '?full=1', storedMode: 'zen', isPhoneViewport: true }))
    assert.isFalse(shouldOpenZenRoute({ search: '?zen=1&full=1', storedMode: 'zen', isPhoneViewport: true }))
    assert.isFalse(shouldOpenZenRoute({ search: '', storedMode: 'full', isPhoneViewport: true }))
    assert.isFalse(shouldOpenZenRoute({ search: '', storedMode: null, isPhoneViewport: true }))
  })

  it('builds zen and full URLs preserving unrelated params', () => {
    assert.strictEqual(buildZenUrl({ search: '?relay=abc&as=me&full=1&thread=t1', threadId: 't2' }), '/?relay=abc&as=me&thread=t2&zen=1')
    assert.strictEqual(buildZenUrl({ search: '?relay=abc&as=me&full=1' }), '/?relay=abc&as=me&zen=1')
    assert.strictEqual(buildZenUrl({ search: '?zen=1&thread=old', threadId: '' }), '/?zen=1')
    assert.strictEqual(buildZenUrl({ search: '?relay=abc&thread=keep' }), '/?relay=abc&thread=keep&zen=1')
    assert.strictEqual(buildFullUrl({ search: '?relay=abc&as=me&zen=1&thread=t1', threadId: 't2' }), '/?relay=abc&as=me&thread=t2&full=1')
    assert.strictEqual(buildFullUrl({ search: '?zen=1' }), '/?full=1')
    assert.strictEqual(buildFullUrl({ search: '?thread=old', threadId: '' }), '/?full=1')
    assert.strictEqual(buildFullUrl({ search: '?relay=abc&thread=keep' }), '/?relay=abc&thread=keep&full=1')
  })

  it('reads the initial thread id from the query', () => {
    assert.strictEqual(readInitialThreadId('?thread=t1&zen=1'), 't1')
    assert.strictEqual(readInitialThreadId('?zen=1'), '')
    assert.strictEqual(readInitialThreadId(''), '')
  })

  it('declares the Zen launcher as a phone-only slot item', () => {
    assert.strictEqual(zenLauncher.slot, 'shell.rail-foot')
    assert.strictEqual(zenLauncher.id, 'zen-mode')
    assert.deepStrictEqual(zenLauncher.when, [{ param: 'compact', equals: 'false' }])
    assert.deepStrictEqual(zenLauncher.source, { _tag: 'Island', module: '@notrecode/zen/ui/zen-launcher' })
  })
})

describe('zen-state', () => {
  it('builds an initial model from thread id, theme and preferences', () => {
    const empty = initialZenModel({ threadId: '', themeMode: 'dark' })
    assert.strictEqual(empty.screen, 'tabs')
    assert.strictEqual(empty.activeTab, 'zen.tab.threads')
    assert.strictEqual(empty.activeThreadId, '')
    assert.strictEqual(empty.messagesLoading, false)
    assert.strictEqual(empty.themeMode, 'dark')
    assert.strictEqual(empty.connectionStatus, 'connected')
    assert.deepStrictEqual(empty.messages, [])
    assert.isNull(empty.pendingApproval)
    assert.strictEqual(empty.selectedHost, 'local')
    assert.strictEqual(empty.workspaceMode, 'checkout')
    assert.strictEqual(empty.selectedBranch, '')
    assert.strictEqual(empty.readerMode, 'code')
    assert.deepStrictEqual(empty.annotations, [])
    assert.strictEqual(empty.defaultZenOnPhone, false)
    assert.deepStrictEqual(empty.prefs, defaultZenUiPrefs)

    const prefs = { hiddenItems: ['zen.tab.projects'] }
    const existing = initialZenModel({
      threadId: 't1',
      themeMode: 'system',
      prefs,
      defaultZenOnPhone: true,
    })
    assert.strictEqual(existing.screen, 'thread')
    assert.strictEqual(existing.activeThreadId, 't1')
    assert.strictEqual(existing.messagesLoading, true)
    assert.isTrue(existing.defaultZenOnPhone)
    assert.deepStrictEqual(existing.prefs, prefs)
    assert.isTrue(Schema.is(ZenModel)(existing))
    assert.isTrue(Schema.is(ZenModel)(empty))
  })

  it('exposes tagged message constructors', () => {
    assert.strictEqual(ZenMessage.SelectedTab({ tab: 'zen.tab.projects' })._tag, 'SelectedTab')
    assert.strictEqual(ZenMessage.StartedNewChat({})._tag, 'StartedNewChat')
    assert.strictEqual(ZenMessage.ToggledHiddenItem({ id: 'zen.tab.projects' })._tag, 'ToggledHiddenItem')
    assert.strictEqual(ZenMessage.UpdatedDiffState({ open: true, loading: false, patch: '-a\n+b', error: null })._tag, 'UpdatedDiffState')
    assert.strictEqual(ZenMessage.PromptStarted({ threadId: 't1', threadTitle: 'Title', threadProject: null, runId: 'r1' })._tag, 'PromptStarted')
    assert.strictEqual(ZenMessage.RunCleared()._tag, 'RunCleared')
    assert.strictEqual(ZenMessage.SwitchedToFull()._tag, 'SwitchedToFull')
  })

  it('maps a human message with visible text only into a user item', () => {
    const item = toZenMessageItem(
      message([
        { _tag: 'Text', text: 'First paragraph' },
        { _tag: 'Text', text: 'hidden context', audience: 'agent' },
        { _tag: 'Text', text: 'Second paragraph' },
      ]),
    )
    assert.strictEqual(item.role, 'user')
    assert.strictEqual(item.authorLabel, 'person:alice')
    assert.strictEqual(item.text, 'First paragraph\n\nSecond paragraph')
    assert.deepStrictEqual(item.tools, [])
    assert.deepStrictEqual(item.extensions, [])
    assert.strictEqual(item.id, 'm1')
    assert.strictEqual(item.seq, 1)
    assert.strictEqual(item.at, 1_700_000_000_000)
  })

  it('names the files a person attached, but not a copy their text already names', () => {
    const item = toZenMessageItem(
      message([
        { _tag: 'Text', text: 'Look at this' },
        { _tag: 'AttachmentRef', uri: 'artifact:a1', mediaType: 'image/png', name: 'cart.png' },
        { _tag: 'AttachmentRef', uri: 'artifact:a2', mediaType: 'image/jpeg' },
        { _tag: 'AttachmentRef', uri: 'artifact:a3', mediaType: 'image/png', name: 'shot.png', named: '/tmp/shot.png' },
      ]),
    )
    assert.strictEqual(item.text, 'Look at this')
    assert.deepStrictEqual(item.attachmentNames, ['cart.png', 'image/jpeg'])
  })

  it('maps tool calls, results and extensions from an agent message', () => {
    const item = toZenMessageItem(
      message(
        [
          { _tag: 'Text', text: 'Checking files' },
          { _tag: 'ToolCall', callId: 'c1', tool: 'read_file', input: { path: 'a.ts' } },
          { _tag: 'ToolCall', callId: 'c2', tool: 'shell', input: { command: 'ls' } },
          { _tag: 'ToolCall', callId: 'c3', tool: 'search', input: { q: 'x' } },
          { _tag: 'ToolResult', callId: 'c1', output: { content: 'ok' }, isError: false },
          { _tag: 'ToolResult', callId: 'c2', output: 'boom', isError: true },
          { _tag: 'ToolResult', callId: 'missing', output: 'ignored', isError: true },
          { _tag: 'Extension', kind: 'card', data: { id: 'card-1' } },
          { _tag: 'Extension', kind: 'anchor', data: 'rev-1' },
        ],
        { author: { id: 'agent:claude', kind: 'agent', installation: null } },
      ),
    )
    assert.strictEqual(item.role, 'assistant')
    assert.strictEqual(item.authorLabel, 'agent:claude')
    assert.strictEqual(item.text, 'Checking files')
    assert.deepStrictEqual(item.tools, [
      {
        callId: 'c1',
        tool: 'read_file',
        status: 'done',
        input: '{"path":"a.ts"}',
        output: '{"content":"ok"}',
        isError: false,
      },
      { callId: 'c2', tool: 'shell', status: 'error', input: '{"command":"ls"}', output: '"boom"', isError: true },
      { callId: 'c3', tool: 'search', status: 'running', input: '{"q":"x"}', output: '', isError: false },
    ])
    assert.deepStrictEqual(item.extensions, [
      { kind: 'card', data: '{"id":"card-1"}', text: 'Checking files' },
      { kind: 'anchor', data: '"rev-1"', text: 'Checking files' },
    ])
  })

  it('treats non-human authors as assistant and hides agent-only text', () => {
    const item = toZenMessageItem(
      message([{ _tag: 'Text', text: 'internal', audience: 'agent' }], {
        author: { id: 'bot:ci', kind: 'bot', installation: null },
      }),
    )
    assert.strictEqual(item.role, 'assistant')
    assert.strictEqual(item.authorLabel, 'bot:ci')
    assert.strictEqual(item.text, '')
  })

  it('upserts messages by id, lets incoming win, and sorts by seq', () => {
    const existing = [messageItem({ id: 'b', seq: 2, text: 'old b' }), messageItem({ id: 'a', seq: 1, text: 'a' })]
    const incoming = [messageItem({ id: 'c', seq: 3, text: 'c' }), messageItem({ id: 'b', seq: 2, text: 'new b' })]
    const merged = upsertMessages(existing, incoming)
    assert.deepStrictEqual(
      merged.map(item => item.id),
      ['a', 'b', 'c'],
    )
    assert.strictEqual(merged[1]?.text, 'new b')
    assert.deepStrictEqual(
      upsertMessages([], incoming).map(item => item.id),
      ['b', 'c'],
    )
  })

  it('filters threads by query and status', () => {
    const threads = [
      threadItem({ id: 't1', title: 'Fix Login bug', project: '/Users/me/projects/alpha', state: 'working' }),
      threadItem({ id: 't2', title: 'Mobile polish', project: null, state: 'waiting', waitingOn: 'approval' }),
      threadItem({ id: 't3', title: 'Notes', project: '/Users/me/projects/Beta', state: 'idle', settled: true }),
      threadItem({ id: 't4', title: 'Waiting on user', project: '/Users/me/projects/alpha', state: 'idle', waitingOn: 'question' }),
      threadItem({ id: 't5', title: 'Quiet', project: null, state: 'failed' }),
    ]
    assert.deepStrictEqual(
      filterThreads(threads, { query: '', status: 'all' }).map(item => item.id),
      ['t1', 't2', 't3', 't4', 't5'],
    )
    assert.deepStrictEqual(
      filterThreads(threads, { query: '', status: 'working' }).map(item => item.id),
      ['t1'],
    )
    assert.deepStrictEqual(
      filterThreads(threads, { query: '', status: 'waiting' }).map(item => item.id),
      ['t2', 't4'],
    )
    assert.deepStrictEqual(
      filterThreads(threads, { query: '', status: 'settled' }).map(item => item.id),
      ['t3'],
    )
    assert.deepStrictEqual(
      filterThreads(threads, { query: 'login', status: 'all' }).map(item => item.id),
      ['t1'],
    )
    assert.deepStrictEqual(
      filterThreads(threads, { query: 'ALPHA', status: 'all' }).map(item => item.id),
      ['t1', 't4'],
    )
    assert.deepStrictEqual(
      filterThreads(threads, { query: 'approval', status: 'all' }).map(item => item.id),
      ['t2'],
    )
    assert.deepStrictEqual(filterThreads(threads, { query: '  nope ', status: 'all' }), [])
  })

  it('groups threads into needs answer, working, active and settled', () => {
    const threads = [
      threadItem({ id: 't1', state: 'working' }),
      threadItem({ id: 't2', state: 'waiting' }),
      threadItem({ id: 't3', state: 'idle', waitingOn: 'approval' }),
      threadItem({ id: 't4', state: 'idle', settled: true }),
      threadItem({ id: 't5', state: 'idle' }),
      threadItem({ id: 't6', state: 'failed' }),
    ]
    const groups = groupThreads(threads)
    assert.deepStrictEqual(
      groups.needsAnswer.map(item => item.id),
      ['t2', 't3'],
    )
    assert.deepStrictEqual(
      groups.working.map(item => item.id),
      ['t1'],
    )
    assert.deepStrictEqual(
      groups.active.map(item => item.id),
      ['t5', 't6'],
    )
    assert.deepStrictEqual(
      groups.settled.map(item => item.id),
      ['t4'],
    )
  })

  it('merges thread facts by thread id and leaves unknown threads untouched', () => {
    const threads = [threadItem({ id: 't1', title: 'Keep title' }), threadItem({ id: 't2' })]
    const facts = {
      t1: { state: 'waiting', waitingOn: 'approval', activity: 'Editing files', settled: false, unread: true, host: 'fleet-1' },
      t3: { state: 'working', waitingOn: '', activity: 'Testing', settled: false, unread: false, host: 'local' },
    } satisfies Readonly<Record<string, typeof ZenThreadFact.Type>>
    const merged = mergeThreadFacts(threads, facts)
    assert.strictEqual(merged[0]?.title, 'Keep title')
    assert.strictEqual(merged[0]?.state, 'waiting')
    assert.strictEqual(merged[0]?.waitingOn, 'approval')
    assert.strictEqual(merged[0]?.activity, 'Editing files')
    assert.isTrue(merged[0]?.unread)
    assert.strictEqual(merged[0]?.host, 'fleet-1')
    assert.deepStrictEqual(merged[1], threads[1])
  })

  it('filters pull requests by open state or keeps all', () => {
    const prs = [
      prItem({ id: 'open-1', state: 'OPEN' }),
      prItem({ id: 'open-2', state: 'open', phase: 'watching' }),
      prItem({ id: 'closed-1', state: 'CLOSED', phase: 'closed' }),
      prItem({ id: 'merged-1', state: 'MERGED', phase: 'merged' }),
      prItem({ id: 'unknown-1', state: '', phase: 'watching' }),
      prItem({ id: 'unknown-2', state: '', phase: 'merged' }),
    ]
    assert.deepStrictEqual(
      filterPrs(prs, 'open').map(item => item.id),
      ['open-1', 'open-2', 'unknown-1'],
    )
    assert.deepStrictEqual(
      filterPrs(prs, 'all').map(item => item.id),
      ['open-1', 'open-2', 'closed-1', 'merged-1', 'unknown-1', 'unknown-2'],
    )
  })

  it('recognizes busy run states', () => {
    for (const state of ['running', 'queued', 'waitingApproval', 'waiting']) {
      assert.isTrue(isBusyRunState(state))
    }
    for (const state of [null, 'idle', 'done', 'failed', 'cancelled', '']) assert.isFalse(isBusyRunState(state))
  })

  it('labels projects by basename', () => {
    assert.strictEqual(projectLabel('/Users/me/projects/alpha'), 'alpha')
    assert.strictEqual(projectLabel('/Users/me/projects/alpha/'), 'alpha')
    assert.strictEqual(projectLabel('C:\\Users\\me\\beta'), 'beta')
    assert.strictEqual(projectLabel('/'), 'No folder')
    assert.strictEqual(projectLabel(null), 'No folder')
    assert.strictEqual(projectLabel(''), 'No folder')
    assert.strictEqual(projectLabel('   '), 'No folder')
  })

  it('formats relative times', () => {
    const now = 1_000_000_000
    assert.strictEqual(formatRelativeTime(now, now), 'now')
    assert.strictEqual(formatRelativeTime(now - 30_000, now), 'now')
    assert.strictEqual(formatRelativeTime(now - 3 * 60_000, now), '3m')
    assert.strictEqual(formatRelativeTime(now - 2 * 3_600_000, now), '2h')
    assert.strictEqual(formatRelativeTime(now - 4 * 86_400_000, now), '4d')
    assert.strictEqual(formatRelativeTime(now + 5_000, now), 'now')
  })

  it('formats reset countdowns', () => {
    const now = 10_000_000
    assert.strictEqual(formatResetCountdown(null, now), '')
    assert.strictEqual(formatResetCountdown(now - 1_000, now), 'now')
    assert.strictEqual(formatResetCountdown(now + 20_000, now), '<1m')
    assert.strictEqual(formatResetCountdown(now + 42 * 60_000, now), '42m')
    assert.strictEqual(formatResetCountdown(now + (2 * 60 + 15) * 60_000, now), '2h 15m')
    assert.strictEqual(formatResetCountdown(now + 2 * 3_600_000, now), '2h')
    assert.strictEqual(formatResetCountdown(now + 2 * 86_400_000 + 3 * 3_600_000, now), '2d 3h')
    assert.strictEqual(formatResetCountdown(now + 3 * 86_400_000, now), '3d')
  })

  it('formats token counts compactly', () => {
    assert.strictEqual(formatTokens(0), '0')
    assert.strictEqual(formatTokens(-5), '0')
    assert.strictEqual(formatTokens(Number.NaN), '0')
    assert.strictEqual(formatTokens(999), '999')
    assert.strictEqual(formatTokens(1_000), '1k')
    assert.strictEqual(formatTokens(1_250), '1.3k')
    assert.strictEqual(formatTokens(1_000_000), '1M')
    assert.strictEqual(formatTokens(2_450_000), '2.5M')
    assert.strictEqual(formatTokens(3_000_000_000), '3B')
  })

  it('formats micro-dollar costs', () => {
    assert.strictEqual(formatCost(0), '$0.00')
    assert.strictEqual(formatCost(-100), '$0.00')
    assert.strictEqual(formatCost(Number.POSITIVE_INFINITY), '$0.00')
    assert.strictEqual(formatCost(5_000), '$0.0050')
    assert.strictEqual(formatCost(12_500), '$0.01')
    assert.strictEqual(formatCost(1_234_567), '$1.23')
  })

  it('labels quota pace from remaining percent and time left', () => {
    const now = 10_000_000
    const fiveHours = 300
    assert.strictEqual(paceLabel(quotaWindow({ leftPercent: 0, resetsAt: now + 60_000, windowMinutes: fiveHours }), now), 'Exhausted')
    assert.strictEqual(paceLabel(quotaWindow({ leftPercent: 60, resetsAt: null, windowMinutes: fiveHours }), now), 'Under pace')
    assert.strictEqual(paceLabel(quotaWindow({ leftPercent: 60, resetsAt: now + 60_000, windowMinutes: null }), now), 'Under pace')
    assert.strictEqual(paceLabel(quotaWindow({ leftPercent: 30, resetsAt: now + 150 * 60_000, windowMinutes: fiveHours }), now), 'Ahead of pace')
    assert.strictEqual(paceLabel(quotaWindow({ leftPercent: 70, resetsAt: now + 150 * 60_000, windowMinutes: fiveHours }), now), 'Under pace')
    assert.strictEqual(paceLabel(quotaWindow({ leftPercent: 20, resetsAt: now + 90 * 60_000, windowMinutes: fiveHours }), now), 'Ahead of pace')
    assert.strictEqual(paceLabel(quotaWindow({ leftPercent: 10, resetsAt: now - 60_000, windowMinutes: fiveHours }), now), 'Under pace')
  })
})

describe('code reader parsing', () => {
  it('parses a multi-file unified diff into files, counts and line numbers', () => {
    const patch = [
      'diff --git a/src/one.ts b/src/one.ts',
      'index 1111111..2222222 100644',
      '--- a/src/one.ts',
      '+++ b/src/one.ts',
      '@@ -1,3 +1,4 @@',
      ' const a = 1',
      '-const b = 2',
      '+const b = 3',
      '+const c = 4',
      ' export { a }',
      'diff --git a/src/two.ts b/src/two.ts',
      'deleted file mode 100644',
      '--- a/src/two.ts',
      '+++ /dev/null',
      '@@ -1,2 +0,0 @@',
      '-const oldOne = 1',
      '-const oldTwo = 2',
    ].join('\n')

    const files = parseUnifiedDiff(patch)
    assert.deepStrictEqual(
      files.map(file => ({ path: file.path, additions: file.additions, deletions: file.deletions })),
      [
        { path: 'src/one.ts', additions: 2, deletions: 1 },
        { path: 'src/two.ts', additions: 0, deletions: 2 },
      ],
    )

    const first = files[0]
    if (first === undefined) throw new Error('missing first parsed file')
    assert.deepStrictEqual(first.lines, [
      { oldLine: null, newLine: null, kind: 'hunk', text: '@@ -1,3 +1,4 @@' },
      { oldLine: 1, newLine: 1, kind: 'context', text: 'const a = 1' },
      { oldLine: 2, newLine: null, kind: 'del', text: 'const b = 2' },
      { oldLine: null, newLine: 2, kind: 'add', text: 'const b = 3' },
      { oldLine: null, newLine: 3, kind: 'add', text: 'const c = 4' },
      { oldLine: 3, newLine: 4, kind: 'context', text: 'export { a }' },
    ])

    const second = files[1]
    if (second === undefined) throw new Error('missing second parsed file')
    assert.deepStrictEqual(second.lines, [
      { oldLine: null, newLine: null, kind: 'hunk', text: '@@ -1,2 +0,0 @@' },
      { oldLine: 1, newLine: null, kind: 'del', text: 'const oldOne = 1' },
      { oldLine: 2, newLine: null, kind: 'del', text: 'const oldTwo = 2' },
    ])
    assert.deepStrictEqual(extractOutline({ ...second, lines: second.lines.filter(line => line.kind === 'add') }), [])
  })

  it('extracts function, class, interface, type and const symbols from additions and context', () => {
    const patch = [
      'diff --git a/src/symbols.ts b/src/symbols.ts',
      '--- a/src/symbols.ts',
      '+++ b/src/symbols.ts',
      '@@ -1,2 +1,8 @@',
      '+export function buildThing(input: string) {',
      '+  return input',
      '+}',
      '+export class Store {}',
      '+export interface StoreOptions { mode: string }',
      "+export type StoreMode = 'a' | 'b'",
      '+export const defaultStore = new Store()',
      '-export function removedSymbol() {}',
      ' export const keptContext = true',
    ].join('\n')

    const files = parseUnifiedDiff(patch)
    const first = files[0]
    if (first === undefined) throw new Error('missing symbols file')
    assert.deepStrictEqual(extractOutline(first), [
      { name: 'buildThing', line: 1, kind: 'function' },
      { name: 'Store', line: 4, kind: 'class' },
      { name: 'StoreOptions', line: 5, kind: 'interface' },
      { name: 'StoreMode', line: 6, kind: 'type' },
      { name: 'defaultStore', line: 7, kind: 'const' },
      { name: 'keptContext', line: 8, kind: 'const' },
    ])
  })
})

describe('zen annotations', () => {
  it('formats unsent file and quote annotations into the outgoing prompt', () => {
    const fileAnnotation = annotation({
      id: 'a1',
      file: 'src/a.ts',
      line: 12,
      quote: 'const x = 1',
      note: 'Explain this line',
    })
    assert.strictEqual(formatAnnotationsForPrompt([fileAnnotation], ''), '> src/a.ts:12\nExplain this line')
    assert.strictEqual(formatAnnotationsForPrompt([fileAnnotation], 'Please continue'), '> src/a.ts:12\nExplain this line\n\nPlease continue')
    assert.strictEqual(formatAnnotationsForPrompt([fileAnnotation], '   '), '> src/a.ts:12\nExplain this line')

    const fileOnly = annotation({ id: 'a2', file: 'src/b.ts', line: null, note: '  Check this file  ' })
    assert.strictEqual(formatAnnotationsForPrompt([fileOnly], ''), '> src/b.ts\nCheck this file')

    const quoteAnnotation = annotation({
      id: 'a3',
      quote: '  hello   world  ',
      note: 'What does this mean?',
    })
    assert.strictEqual(formatAnnotationsForPrompt([quoteAnnotation], ''), '> hello world\nWhat does this mean?')
  })

  it('skips annotations already sent and returns the draft when nothing remains', () => {
    const sent = annotation({ id: 'a1', file: 'src/a.ts', line: 2, note: 'Old note', sent: true })
    const draft = annotation({ id: 'a2', file: 'src/a.ts', line: 4, note: 'New note', sent: false })
    assert.strictEqual(formatAnnotationsForPrompt([sent], ''), '')
    assert.strictEqual(formatAnnotationsForPrompt([sent], 'Draft text'), 'Draft text')
    assert.strictEqual(formatAnnotationsForPrompt([sent, draft], 'Draft text'), '> src/a.ts:4\nNew note\n\nDraft text')
    assert.strictEqual(formatAnnotationsForPrompt([], 'Draft text'), 'Draft text')
  })

  it('declares every Zen scene on a phone viewport', () => {
    assert.strictEqual(zenScenes.plugin, 'zen')
    assert.isAbove(zenScenes.scenes.length, 0)
    for (const scene of zenScenes.scenes) assert.strictEqual(scene.viewport, 'phone')
  })

  it('hides the bottom dock while typing or in overlays, never on scroll', () => {
    const idle = { composerFocused: false, diffOpen: false, previewOpen: false, annotateTarget: null }
    assert.isFalse(shouldHideDock(idle))
    assert.isTrue(shouldHideDock({ ...idle, composerFocused: true }))
    assert.isTrue(shouldHideDock({ ...idle, diffOpen: true }))
    assert.isTrue(shouldHideDock({ ...idle, previewOpen: true }))
    assert.isTrue(shouldHideDock({ ...idle, annotateTarget: { quote: 'q', file: null, line: null, messageId: null } }))
  })

  it('derives deterministic per-project accent hues and detects quota errors', () => {
    assert.strictEqual(projectAccentHue(''), 220)
    assert.strictEqual(projectAccentHue('__none__'), 220)
    assert.strictEqual(projectAccentHue('/repo/potager'), projectAccentHue('/repo/potager'))
    assert.notStrictEqual(projectAccentHue('/repo/potager'), projectAccentHue('/repo/notrecode'))
    assert.isTrue(isQuotaError('Account quota exceeded'))
    assert.isTrue(isQuotaError('Rate limit reached'))
    assert.isFalse(isQuotaError('Network timeout'))
    assert.isFalse(isQuotaError(null))
  })
})
