// @vitest-environment happy-dom
import { Component } from '@effect/ui'
import { BrowserHost } from '@effect/ui/html'
import { assert, describe, it } from '@effect/vitest'
import { workWatch } from '@notrecode/agent-loop/ui/live-work'
import { AiAccountsPanel } from '@notrecode/ai-accounts/ui/panel'
import { AccountStatus } from '@notrecode/ai-accounts/ui/status'
import { Backlog } from '@notrecode/backlog/ui/board'
import { Budgets } from '@notrecode/budgets/ui/budgets'
import { BudgetChip } from '@notrecode/budgets/ui/chip'
import { Config } from '@notrecode/config/settings-form'
import { TurnSubagents } from '@notrecode/delegation/ui/turn-subagents'
import { PageTime } from '@notrecode/kernel-test/page-time'
import { emptyFacts } from '@notrecode/threads/facts'
import { openThread, ThreadViewPart } from '@notrecode/threads/web/thread-view-part'
import { Files } from '@notrecode/tools-core/ui/files'
import { Disconnected } from '@notrecode/transport/client'
import { IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { focusedThreadAttribute } from '@notrecode/web-plugin/page-focus'
import { Effect, Layer, Option, PubSub, Schema, type Scope, Stream } from 'effect'

/**
 * The Backlog board, the budgets, the settings form, the Files panel, the accounts and the subagents mounted in a page, and
 * what an open thread follows, while what they show keeps changing. Each change used to restart the read in flight, so a list that takes longer to read than the pause between two
 * changes never moved on screen.
 */

const takes = '300 millis'

const setting = (value: string) => ({
  key: 'demo.name',
  plugin: 'demo',
  source: 'installation',
  value,
  default: '',
  hasDefault: true,
  modified: true,
  layers: [],
  apply: 'live',
  scopes: ['installation'],
  secret: false,
  description: '',
  note: null,
})

const settingInfo = {
  key: 'demo.name',
  plugin: 'demo',
  description: '',
  path: ['name'],
  scopes: ['installation'],
  saves: 'installation',
  apply: 'live',
  secret: false,
  hasDefault: true,
  default: '',
  env: null,
  jsonSchema: { type: 'string' },
}

const item = (title: string) => ({
  id: 'k3f9',
  title,
  body: '',
  status: 'todo',
  priority: 'none',
  assignee: null,
  tags: [],
  links: [],
  parent: null,
  project: null,
  attention: 'none',
  attentionNote: null,
  claim: null,
  external: null,
  budgetMicros: null,
  estimate: null,
  dueOn: null,
  rank: 0,
  revision: 0,
  createdBy: { id: 'alice', kind: 'human' },
  createdAt: 1,
  updatedAt: 1,
})

const budget = (percent: number) => ({
  id: 'monthly-spend',
  scope: 'installation',
  subject: null,
  metric: 'costMicros',
  window: 'month',
  spent: percent,
  limit: 100,
  remaining: 100 - percent,
  percent,
  state: 'ok',
  windowStart: 0,
  windowEnd: 86_400_000,
  forecast: null,
  until: null,
  windows: null,
  overrides: 0,
  held: [],
})

const account = (name: string) => ({
  account: {
    id: 'work',
    kind: 'codex',
    displayName: name,
    host: 'local',
    profileDir: '/profiles/work',
    secret: null,
    provider: null,
    enabled: true,
    priority: 0,
    labels: [],
    allowExtraUsage: false,
    createdAt: 1,
  },
  auth: { account: 'work', state: 'authenticated', method: 'chatgpt', detail: '', checkedAt: 1 },
  readDueAt: null,
  quota: {
    account: 'work',
    state: 'known',
    windows: [{ id: 'week', label: 'Week', kind: 'weekly', usedPercent: 10, resetsAt: null, windowMinutes: null }],
    extraUsage: null,
    exhausted: false,
    exhaustedUntil: null,
    remainingPercent: 90,
    reason: null,
    checkedAt: 1,
  },
})

/** Its model is what the folded row above the composer names. */
const subagent = (model: string) => ({
  source: 'notrecode',
  id: 'run-a',
  name: 'Count',
  task: 'Count the apples',
  state: 'running',
  result: null,
  detail: null,
  current: null,
  steps: [],
  model,
  startedAt: 1,
  finishedAt: null,
  threadId: 'child-a',
  callId: null,
  retryBlockedBy: null,
  parent: null,
  depth: 0,
})

/** What the server answers once it had `changes` changes: each answer says how many. */
const answerTo = (id: string, changes: number): Schema.Json | undefined => {
  switch (id) {
    case 'accounts.list':
      return [account(`change-${changes}.`)]
    case 'accounts.working':
      return []
    case 'delegation.running':
      return [{ threadId: 't1', runId: 'r', children: [subagent(`change-${changes}.`)] }]
    case 'delegation.threadSubagents':
      return { rows: [], count: 0, running: 0, waiting: 0, finished: 0, runningText: '', finishedText: '' }
    case 'threads.facts':
      return { facts: [{ ...emptyFacts('t1'), backgroundJobs: changes }] }
    case 'backlog.list':
      return { columns: [{ id: 'todo', name: 'To do', category: 'todo' }], items: [item(`change-${changes}.`)] }
    case 'budgets.list':
      return []
    case 'budgets.status':
      return [budget(changes)]
    case 'config.schema':
      return { plugins: [{ id: 'demo', title: 'Demo', description: '', settings: [settingInfo] }] }
    case 'config.get':
      return { settings: [setting(`change-${changes}.`)] }
    case 'config.values':
      return { values: { 'demo.name': `change-${changes}.`, 'ai-accounts.statusBar': 'shown', 'ai-accounts.statusBarOff': [] } }
    case 'fs.list':
      return { path: '', entries: [{ name: `change-${changes}.`, kind: 'file', ignored: false }], total: 1, truncated: false }
    case 'fs.readText':
      return { path: 'notes.txt', text: `change-${changes}.`, bytes: 9, modifiedAt: 0 }
    default:
      return undefined
  }
}

const events = {
  'accounts.watch': { account: 'work', change: 'updated' },
  'backlog.watch': { _tag: 'Changed', id: 'k3f9', revision: 1, removed: false },
  'runs.watch': { cursor: 1, runId: 'r', at: 0, event: { _tag: 'Lifecycle', state: 'running', reason: null, pendingApproval: null } },
  'config.changes': { key: 'demo.name', scope: 'installation', value: null },
  'fs.watch': { _tag: 'Changed' },
} as const satisfies Readonly<Record<string, Schema.Json>>

const notServed = (id: string) => new Disconnected({ message: `this server does not serve ${id}` })

/** A server that takes 300 ms to answer `counted`, and tells `watch` of each change of what it holds. */
const serverOf = (options: { readonly counted: string; readonly watch: keyof typeof events }) =>
  Effect.gen(function* () {
    const changes = yield* PubSub.unbounded<void>()
    const seen = { changes: 0, asked: 0, answered: 0 }
    const answer = Effect.fnUntraced(function* (id: string) {
      const found = answerTo(id, seen.changes)
      if (id === options.counted) {
        seen.asked += 1
        yield* Effect.delay(
          Effect.sync(() => {
            seen.answered += 1
          }),
          takes,
        )
      }

      return found
    })
    const client = KernelClient.of({
      participant: { id: 'alice', kind: 'human' },
      invoke: operation =>
        Effect.flatMap(answer(operation.id), found =>
          found === undefined ? Effect.fail(notServed(operation.id)) : Schema.decodeUnknownEffect(operation.output)(found).pipe(Effect.orDie),
        ),
      invokeById: id => Effect.flatMap(answer(id), () => Effect.fail(notServed(id))),
      stream: operation =>
        operation.id === options.watch
          ? Stream.fromPubSub(changes).pipe(Stream.mapEffect(() => Schema.decodeUnknownEffect(operation.output)(events[options.watch]).pipe(Effect.orDie)))
          : Stream.never,
      generations: Stream.empty,
      status: Stream.never,
      nextAttempt: Stream.empty,
      retryNow: Effect.void,
      protocol: Effect.succeed(2),
      backlog: Effect.succeed({ streams: 0, queued: 0 }),
    })

    return {
      client,
      seen,
      change: Effect.suspend(() => {
        seen.changes += 1
        return PubSub.publish(changes, undefined)
      }),
    }
  })

/** A view in a page of that server. */
const pageOf = (options: {
  readonly mount: (element: HTMLElement) => Effect.Effect<unknown, unknown, KernelClient | Scope.Scope>
  readonly counted: string
  readonly watch: keyof typeof events
  readonly drawn: (element: HTMLElement) => string
}) =>
  Effect.gen(function* () {
    const { client, seen, change } = yield* serverOf(options)
    const element = yield* Effect.acquireRelease(
      Effect.sync(() => document.body.appendChild(document.createElement('div'))),
      created => Effect.sync(() => created.remove()),
    )
    yield* options.mount(element).pipe(Effect.provideService(KernelClient, client), PageTime.mounted)
    yield* PageTime.pass(1_000)

    return { element, seen, change, drawn: () => Number(/\d+/u.exec(options.drawn(element))?.[0] ?? -1) }
  })

const params = (values: Readonly<Record<string, string>>) => Component.provide(Layer.succeed(IslandParams, IslandParams.of(values)))
const textOf = (element: Element | null) => /change-\d+/u.exec(element?.textContent ?? '')?.[0] ?? ''

const views = {
  'the AI accounts panel': {
    mount: (element: HTMLElement) => BrowserHost.mountEffect(AiAccountsPanel.pipe(params({})), {}, element, { head: false }),
    counted: 'accounts.list',
    watch: 'accounts.watch',
    drawn: textOf,
  },
  'the account chips': {
    mount: (element: HTMLElement) => BrowserHost.mountEffect(AccountStatus.pipe(params({ threadId: 't1' })), {}, element, { head: false }),
    counted: 'accounts.list',
    watch: 'accounts.watch',
    // The chip shows a short name; the whole one is its label.
    drawn: (element: HTMLElement) => element.querySelector('[data-account-chip]')?.getAttribute('aria-label') ?? '',
  },
  'the subagents above the composer': {
    mount: (element: HTMLElement) => BrowserHost.mountEffect(TurnSubagents.pipe(params({ threadId: 't1', panel: 'p1' })), {}, element, { head: false }),
    counted: 'delegation.running',
    watch: 'runs.watch',
    drawn: textOf,
  },
  'the Backlog board': {
    mount: (element: HTMLElement) => BrowserHost.mountEffect(Backlog.pipe(params({})), {}, element, { head: false }),
    counted: 'backlog.list',
    watch: 'backlog.watch',
    drawn: textOf,
  },
  'the Budgets panel': {
    mount: (element: HTMLElement) => BrowserHost.mountEffect(Budgets, {}, element, { head: false }),
    counted: 'budgets.status',
    watch: 'runs.watch',
    drawn: (element: HTMLElement) => /\d+\s?%/u.exec(element.textContent)?.[0] ?? '',
  },
  'the budget chip': {
    mount: (element: HTMLElement) => BrowserHost.mountEffect(BudgetChip.pipe(params({ threadId: 't1' })), {}, element, { head: false }),
    counted: 'budgets.status',
    watch: 'runs.watch',
    drawn: (element: HTMLElement) => element.textContent,
  },
  'the settings form': {
    mount: (element: HTMLElement) => BrowserHost.mountEffect(Config, { plugin: 'demo', query: '', modifiedOnly: false }, element, { head: false }),
    counted: 'config.get',
    watch: 'config.changes',
    drawn: (element: HTMLElement) => element.querySelector<HTMLInputElement>('#setting-demo-name')?.value ?? '',
  },
  'a folder in Files': {
    mount: (element: HTMLElement) => BrowserHost.mountEffect(Files.pipe(params({ threadId: 't1' })), {}, element, { head: false }),
    counted: 'fs.list',
    watch: 'fs.watch',
    drawn: textOf,
  },
  'the open file in Files': {
    mount: (element: HTMLElement) => BrowserHost.mountEffect(Files.pipe(params({ threadId: 't1', path: 'notes.txt' })), {}, element, { head: false }),
    counted: 'fs.readText',
    watch: 'fs.watch',
    // The folder beside it names its changes too.
    drawn: (element: HTMLElement) => textOf(element.querySelector('[data-files-viewer]')),
  },
} satisfies Readonly<Record<string, Parameters<typeof pageOf>[0]>>

describe('a view while what it shows never stops changing', () => {
  for (const [name, view] of Object.entries(views)) {
    it.effect(`${name} shows newer answers during the changes and the last one after them`, () =>
      Effect.gen(function* () {
        const page = yield* pageOf(view)
        // A view that waits for the first word of its watch reads after 2 s when the watch says nothing (live-read.ts).
        yield* PageTime.pass(1_500)
        assert.deepStrictEqual([page.drawn(), page.seen.asked], [0, 1], 'one read as it opens')
        yield* Effect.repeat(Effect.andThen(page.change, PageTime.pass(200)), { times: 49 })
        const during = `${page.drawn()} after ${page.seen.changes} changes in 10 s; ${page.seen.asked} reads asked, ${page.seen.answered} answered`
        assert.isAtLeast(page.drawn(), 30, during)
        assert.isAtMost(page.seen.asked, 24, during)
        assert.isAtLeast(page.seen.answered, page.seen.asked - 1, during)
        yield* PageTime.pass(2_600)
        assert.strictEqual(page.drawn(), 50, during)
      }).pipe(Effect.scoped),
    )
  }
})

describe('the open file in Files, edited while it changes on disk', () => {
  const editing = Effect.gen(function* () {
    const page = yield* pageOf(views['the open file in Files'])
    const press = (action: 'edit' | 'cancel') =>
      Effect.andThen(
        Effect.sync(() => page.element.querySelector<HTMLButtonElement>(`[data-files-action="${action}"]`)?.click()),
        PageTime.pass(50),
      )
    const draft = () => page.element.querySelector('textarea')?.value
    yield* press('edit')
    assert.strictEqual(draft(), 'change-0.')
    yield* Effect.andThen(page.change, PageTime.pass(3_000))
    assert.deepStrictEqual([draft(), page.seen.asked], ['change-0.', 1], 'nothing is read during an edit')

    return { ...page, press, draft }
  })

  it.effect('Cancel reads it once and shows what is on disk', () =>
    Effect.gen(function* () {
      const page = yield* editing
      yield* page.press('cancel')
      assert.strictEqual(page.drawn(), 0, 'the text it had stays until the answer')
      yield* PageTime.pass(3_000)
      assert.deepStrictEqual([page.drawn(), page.seen.asked], [1, 2])
      yield* Effect.andThen(page.change, PageTime.pass(1_000))
      assert.deepStrictEqual([page.drawn(), page.seen.asked], [2, 3], 'the next change is followed as before')
    }).pipe(Effect.scoped),
  )

  it.effect('an edit that starts again before the answer keeps its draft', () =>
    Effect.gen(function* () {
      const page = yield* editing
      yield* page.press('cancel')
      yield* page.press('edit')
      yield* PageTime.pass(3_000)
      assert.deepStrictEqual([page.draft(), page.seen.answered], ['change-0.', 1])
      yield* page.press('cancel')
      yield* PageTime.pass(1_000)
      assert.strictEqual(page.drawn(), 1)
    }).pipe(Effect.scoped),
  )
})

const factsOf = ThreadViewPart.subscriptions(openThread(ThreadViewPart.init().model, 't1', 'Open', undefined), message => message).filter(each =>
  each.key.startsWith('facts'),
)

/** The two follow different messages: only that one came counts here. */
const told = (): void => undefined

describe('what an open thread follows while it never stops changing', () => {
  for (const [name, { counted, follow }] of Object.entries({
    'its background jobs': {
      counted: 'threads.facts',
      follow: Stream.mergeAll(
        factsOf.map(each => each.stream),
        { concurrency: 'unbounded' },
      ).pipe(Stream.map(told)),
    },
    'its running work': { counted: 'runs.list', follow: workWatch(['t1', 'r', '0']).pipe(Stream.map(told)) },
  })) {
    it.effect(`${name} are read to the end during the changes, and once more after the last`, () =>
      Effect.gen(function* () {
        const { client, seen, change } = yield* serverOf({ counted, watch: 'runs.watch' })
        let heard = 0
        yield* follow.pipe(
          Stream.runForEach(() =>
            Effect.sync(() => {
              heard = seen.changes
            }),
          ),
          Effect.provideService(KernelClient, client),
          Effect.forkScoped,
        )
        yield* PageTime.pass(1_000)
        yield* Effect.repeat(Effect.andThen(change, PageTime.pass(200)), { times: 49 })
        const during = `heard at change ${heard} of ${seen.changes} in 10 s; ${seen.asked} reads asked, ${seen.answered} answered`
        assert.isAtLeast(heard, 30, during)
        assert.isAtMost(seen.asked, 24, during)
        assert.isAtLeast(seen.answered, seen.asked - 1, during)
        const answered = seen.answered
        yield* PageTime.pass(2_600)
        assert.isAbove(seen.answered, answered, 'the last change is read')
      }).pipe(Effect.scoped),
    )
  }
})

const asksThread = Schema.decodeUnknownOption(Schema.Struct({ thread: Schema.Literals(['t1', 't2']) }))

/** The page's focused thread, as the shell writes it. */
const focus = (thread: string) => Effect.sync(() => document.documentElement.setAttribute(focusedThreadAttribute, thread))

describe('the account chips of the focused thread', () => {
  it.effect('a refresh asked for the thread before answers for the thread focused now', () =>
    Effect.gen(function* () {
      yield* focus('t1')
      const inUse = { t1: 'work', t2: 'home' }
      const both = [account('Work'), account('Home')].map((each, index) =>
        index === 0
          ? each
          : { ...each, account: { ...each.account, id: 'home' }, auth: { ...each.auth, account: 'home' }, quota: { ...each.quota, account: 'home' } },
      )
      const seen = { refreshed: 0 }
      const answer = Effect.fnUntraced(function* (id: string, thread: 't1' | 't2' | undefined) {
        if (id === 'accounts.list') return both
        if (id === 'accounts.working') return []
        if (id === 'accounts.refresh') {
          return yield* Effect.delay(
            Effect.sync(() => {
              seen.refreshed += 1
              return both
            }),
            '5 seconds',
          )
        }
        if (id !== 'accounts.thread' || thread === undefined) return yield* notServed(id)

        return { accounts: [{ kind: 'codex', account: inUse[thread], pinned: false, setBy: 'agent' }] }
      })
      const client = KernelClient.of({
        participant: { id: 'alice', kind: 'human' },
        invoke: (operation, input) =>
          Effect.flatMap(answer(operation.id, Option.getOrUndefined(asksThread(input))?.thread), found =>
            Schema.decodeUnknownEffect(operation.output)(found).pipe(Effect.orDie),
          ),
        invokeById: id => Effect.fail(notServed(id)),
        stream: () => Stream.never,
        generations: Stream.empty,
        status: Stream.never,
        nextAttempt: Stream.empty,
        retryNow: Effect.void,
        protocol: Effect.succeed(2),
        backlog: Effect.succeed({ streams: 0, queued: 0 }),
      })
      const element = yield* Effect.acquireRelease(
        Effect.sync(() => document.body.appendChild(document.createElement('div'))),
        created => Effect.sync(() => created.remove()),
      )
      const used = () => [...element.querySelectorAll('[data-in-use]')].map(each => /Work|Home/u.exec(each.outerHTML)?.[0])
      yield* BrowserHost.mountEffect(AccountStatus.pipe(params({})), {}, element, { head: false }).pipe(
        Effect.provideService(KernelClient, client),
        PageTime.mounted,
      )
      yield* PageTime.pass(1_000)
      assert.deepStrictEqual(used(), ['Work'])
      yield* Effect.andThen(focus('t2'), PageTime.pass(1_000))
      assert.deepStrictEqual([used(), seen.refreshed], [['Home'], 0])
      yield* PageTime.pass(5_000)
      assert.deepStrictEqual([used(), seen.refreshed], [['Home'], 1])
    }).pipe(Effect.ensuring(Effect.sync(() => document.documentElement.removeAttribute(focusedThreadAttribute))), Effect.scoped),
  )
})
