// @vitest-environment happy-dom
import { Component } from '@effect/ui'
import { BrowserHost } from '@effect/ui/html'
import { assert, describe, it } from '@effect/vitest'
import { messagesWatch } from '@notrecode/threads/contracts'
import { IslandParams } from '@notrecode/web-plugin'
import { PageTime } from '@notrecode/kernel-test/page-time'
import { Connection, KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Layer, Schema, Stream } from 'effect'
import type { TurnChild } from '../src/contracts.ts'
import { ThreadSubagentsSource } from '../src/ui/thread-subagents-source.ts'
import { TurnSubagents } from '../src/ui/turn-subagents.ts'

const child = (runId: string): TurnChild => ({
  source: 'notrecode',
  id: `child-of-${runId}`,
  name: `apples ${runId}`,
  task: 'Count the apples',
  state: 'finished',
  result: 'apples: 3',
  detail: null,
  current: null,
  steps: [],
  model: null,
  startedAt: 1_000,
  finishedAt: 9_000,
  threadId: `thread-of-${runId}`,
  callId: null,
  retryBlockedBy: null,
  parent: null,
  depth: 0,
  turnRunId: runId,
})

const Asked = Schema.Struct({ runId: Schema.optionalKey(Schema.String), runIds: Schema.optionalKey(Schema.Array(Schema.String)) })

/** Answers a turn's subagents, one per run asked about, by turn or by page, and records each call's input. */
const recording = (asked: Array<typeof Asked.Type>) =>
  KernelClient.of({
    participant: { id: 'local', kind: 'human' },
    invoke: (operation, input) =>
      Effect.suspend(() => {
        const request = Schema.decodeUnknownSync(Asked)(input)
        if (operation.id === 'delegation.turnChildren') {
          asked.push(request)
          return Schema.decodeUnknownEffect(operation.output)([child(request.runId ?? '')]).pipe(Effect.orDie)
        }
        if (operation.id === 'delegation.pageTurnChildren') {
          asked.push(request)
          return Schema.decodeUnknownEffect(operation.output)((request.runIds ?? []).map(child)).pipe(Effect.orDie)
        }
        return Effect.die(`no ${operation.id} in this test`)
      }),
    invokeById: operation => Effect.die(`no ${operation} in this test`),
    stream: operation => Stream.die(`no ${operation.id} in this test`),
    generations: Stream.empty,
    status: Stream.empty,
    nextAttempt: Stream.empty,
    retryNow: Effect.void,
    protocol: Effect.succeed(2),
    backlog: Effect.succeed({ streams: 0, queued: 0 }),
  })

const settled = (element: Element, predicate: () => boolean) =>
  Effect.callback<void>(resume => {
    if (predicate()) return resume(Effect.void)
    const observer = new MutationObserver(() => {
      if (!predicate()) return
      observer.disconnect()
      resume(Effect.void)
    })
    observer.observe(element, { subtree: true, childList: true, attributes: true, characterData: true })
    return Effect.sync(() => observer.disconnect())
  })

describe("a page of turns' subagents", () => {
  // 2026-12-20: reloading a busy thread, every drawn turn's footer asked `delegation.turnChildren` for its own run, and
  // each answer walked the thread's messages again: one read per turn on the page, queued behind the server's other work.
  it.live('reads its turns once, and each turn draws its own', () =>
    Effect.gen(function* () {
      const asked: Array<typeof Asked.Type> = []
      const client = recording(asked)
      const runs = Array.from({ length: 50 }, (_, index) => `r-${String(index).padStart(2, '0')}`)
      const element = yield* Effect.acquireRelease(
        Effect.sync(() => document.body.appendChild(document.createElement('div'))),
        created => Effect.sync(() => created.remove()),
      )
      yield* Effect.forEach(
        runs,
        runId => {
          const host = element.appendChild(document.createElement('div'))
          const footer = TurnSubagents.pipe(Component.provide([Layer.succeed(IslandParams, IslandParams.of({ threadId: 't-1', runId }))]))
          // The shell hands each slot item its own copy of the page's client (`plugin-island.ts`): the copies share one read.
          const own = Connection.derived({ base: client, derived: { ...client } })
          return BrowserHost.mountEffect(footer, {}, host, { head: false }).pipe(Effect.provideService(KernelClient, own))
        },
        { discard: true },
      )
      const drawn = () => [...element.querySelectorAll('[data-turn-subagents-run]')].map(list => list.getAttribute('data-turn-subagents-run'))
      yield* settled(element, () => drawn().length === runs.length)

      assert.strictEqual(asked.length, 1, `one read of the subagents for the page, not ${asked.length}`)
      assert.deepStrictEqual(asked[0]?.runIds, runs)
      assert.deepStrictEqual(drawn(), runs)
      assert.deepStrictEqual(
        [...element.querySelectorAll('[data-turn-subagents-run]')].map(list => list.getAttribute('data-turn-subagents')),
        runs.map(() => '1'),
      )
    }).pipe(Effect.scoped),
  )
})

describe('a server that answers no read of the subagents for a while', () => {
  // Owner 2026-12-26: "horrible style and that error happend a LOT of times": the same red box stood under every turn.
  it.effect('three reads without an answer keep every row and draw one quiet line for the thread, gone with the next answer', () =>
    Effect.gen(function* () {
      const none = { rows: [], count: 0, running: 0, waiting: 0, finished: 0, runningText: '', finishedText: '' }
      const runs = ['late-1', 'late-2', 'late-3', 'late-4']
      const working = (runId: string): TurnChild => ({ ...child(runId), state: 'running', finishedAt: null, result: null })
      const server = { answers: true, pages: 0 }
      const client = KernelClient.of({
        ...recording([]),
        invoke: (operation, input) =>
          Effect.suspend(() => {
            if (operation.id === 'delegation.pageTurnChildren') server.pages += 1
            if (!server.answers) return Effect.never
            if (operation.id === 'delegation.running') {
              return Schema.decodeUnknownEffect(operation.output)([{ threadId: 'late', runId: 'r', children: [working('late-1')] }]).pipe(Effect.orDie)
            }
            if (operation.id === 'delegation.threadSubagents') return Schema.decodeUnknownEffect(operation.output)(none).pipe(Effect.orDie)
            const asked = Schema.decodeUnknownSync(Asked)(input)
            return Schema.decodeUnknownEffect(operation.output)((asked.runIds ?? []).map(working)).pipe(Effect.orDie)
          }),
        invokeById: () => Effect.never,
        stream: () => Stream.never,
      })
      const element = yield* Effect.acquireRelease(
        Effect.sync(() => document.body.appendChild(document.createElement('div'))),
        created => Effect.sync(() => created.remove()),
      )
      const places = [...runs.map(runId => ({ threadId: 'late', runId })), { threadId: 'late', panel: 'p1' }]
      yield* Effect.forEach(
        places,
        params => {
          const host = element.appendChild(document.createElement('div'))
          const list = TurnSubagents.pipe(Component.provide([Layer.succeed(IslandParams, IslandParams.of(params))]))
          const own = Connection.derived({ base: client, derived: { ...client } })
          return BrowserHost.mountEffect(list, {}, host, { head: false }).pipe(Effect.provideService(KernelClient, own))
        },
        { discard: true },
      ).pipe(PageTime.mounted)
      // The watch of this server says no word, so the panel's list waits 2 s for one before it reads.
      yield* PageTime.pass(3_000)
      const rows = () => [...element.querySelectorAll('[data-turn-subagents]')].map(list => list.getAttribute('data-turn-subagents'))
      const lines = () => [...element.querySelectorAll('[data-stale-line], [role="alert"]')].map(line => line.textContent)
      assert.deepStrictEqual([rows(), lines()], [['1', '1', '1', '1', '1'], []])

      server.answers = false
      // The slow poll of a running subagent reads into the silence: 15 s, then 30 s, then 60 s without an answer.
      yield* PageTime.pass(30_000, 250)
      assert.deepStrictEqual([rows(), lines()], [['1', '1', '1', '1', '1'], []], 'a short trouble says nothing')
      yield* PageTime.pass(120_000, 250)
      assert.deepStrictEqual(rows(), ['1', '1', '1', '1', '1'], 'the last rows stay')
      assert.deepStrictEqual(lines(), ['Subagents may be out of date. Trying again.Retry'])
      assert.isAtMost(server.pages, 6, 'late answers bring no more calls')

      server.answers = true
      yield* PageTime.pass(130_000, 250)
      assert.deepStrictEqual([rows(), lines()], [['1', '1', '1', '1', '1'], []])
    }).pipe(Effect.scoped),
  )
})

describe('the subagents above the composer', () => {
  // A message or a wake starts a subagent's new turn on its own thread: the coordinator's messages and runs never tell.
  it.effect('are read again, once, when the shared source names one the list does not draw working, and not for one it does', () =>
    Effect.gen(function* () {
      const working = (runId: string): TurnChild => ({ ...child(runId), state: 'running', finishedAt: null, result: null })
      const held = { rows: [working('a')], reads: 0 }
      const none = { rows: [], count: 0, running: 0, waiting: 0, finished: 0, runningText: '', finishedText: '' }
      const client = KernelClient.of({
        ...recording([]),
        invoke: operation =>
          Effect.suspend(() => {
            if (operation.id === 'delegation.running') {
              held.reads += 1
              return Schema.decodeUnknownEffect(operation.output)([{ threadId: 'woken', runId: 'r', children: held.rows }]).pipe(Effect.orDie)
            }
            if (operation.id === 'delegation.threadSubagents') return Schema.decodeUnknownEffect(operation.output)(none).pipe(Effect.orDie)
            return Effect.never
          }),
        invokeById: () => Effect.never,
        // The thread's messages open with where they stand, a moment after the list asks: that word is no change to read again for.
        stream: operation =>
          operation.id === messagesWatch.id
            ? Stream.fromEffect(
                Schema.decodeUnknownEffect(operation.output)({ _tag: 'Snapshot', thread: 'woken', messages: [], cursor: 0 }).pipe(
                  Effect.orDie,
                  Effect.delay('50 millis'),
                ),
              ).pipe(Stream.concat(Stream.never))
            : Stream.never,
      })
      const element = yield* Effect.acquireRelease(
        Effect.sync(() => document.body.appendChild(document.createElement('div'))),
        created => Effect.sync(() => created.remove()),
      )
      const list = TurnSubagents.pipe(Component.provide([Layer.succeed(IslandParams, IslandParams.of({ threadId: 'woken', panel: 'p1' }))]))
      yield* BrowserHost.mountEffect(list, {}, element, { head: false }).pipe(Effect.provideService(KernelClient, client), PageTime.mounted)
      yield* PageTime.pass(1_000)
      const drawn = () => element.querySelector('[data-turn-subagents]')?.getAttribute('data-turn-subagents')
      assert.deepStrictEqual([drawn(), held.reads], ['1', 1], 'one read as it opens')

      const told = (rows: ReadonlyArray<TurnChild>) =>
        ThreadSubagentsSource.publish('woken', {
          ...none,
          rows: rows.map(row => ({ ...row, openKind: 'thread', openThreadId: row.threadId ?? '', mark: 'running', modelName: null, since: 1_000 })),
          count: rows.length,
          running: rows.length,
        })
      yield* told([working('a')])
      yield* PageTime.pass(2_000)
      assert.strictEqual(held.reads, 1, 'it draws that one working already')

      held.rows = [working('a'), working('b')]
      yield* told(held.rows)
      yield* PageTime.pass(2_000)
      assert.deepStrictEqual([drawn(), held.reads], ['2', 2], 'the woken one is drawn after one more read')
    }).pipe(Effect.scoped),
  )
})
