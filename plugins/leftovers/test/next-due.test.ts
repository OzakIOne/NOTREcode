import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { toolsExposed } from '@notrecode/runtime-contracts/exposure'
import { uiModule } from '@notrecode/runtime-contracts/ui'
import { uiContributions } from '@notrecode/runtime-contracts/ui-contribution'
import { Clock, Effect, FileSystem } from 'effect'
import { leftoversLastCleanup, leftoversOwnerGone, leftoversScan } from '../src/contracts.ts'
import { leftoversPlugin } from '../src/index.ts'
import { LastCleanups } from '../src/last-cleanup.ts'

/**
 * Why a clean-up that removed nothing removed nothing: the grace period keeps a copy, a scratch home or a cache back, and
 * a person reading Settings (or `notre leftovers last-cleanup`) is told how many wait and the day the next one is due.
 * The words live in one place (`src/last-cleanup.ts`), so the scan's report, the stored record and the sentence are
 * checked together.
 */

/** The seams the mcp and layout plugins own, so the plugin's own exposure and Settings section have a list to join. */
const runtimeFixture = definePlugin({
  id: 'leftovers-next-due-runtime-fixture',
  version: '1.0.0',
  operations: [toolsExposed, uiContributions, uiModule],
  setup: Effect.succeed([
    contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) }),
    contribute(uiContributions).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) }),
    contribute(uiModule).impl({
      name: 'base',
      strength: 'default',
      run: input => Effect.die(new Error(`no ui/ folder serves ${input.plugin}/${input.path}`)),
    }),
  ]),
})

/** What the threads plugin answers: the thread named `archived` is gone, so what it owns is nobody's any more. */
const threadsFixture = definePlugin({
  id: 'leftovers-next-due-threads-fixture',
  version: '1.0.0',
  setup: Effect.succeed([
    whenLoaded(
      contribute(leftoversOwnerGone).impl({
        name: 'threads',
        match: { keys: ['thread'] },
        run: owner =>
          Effect.succeed(
            owner.thread === 'archived'
              ? { state: 'gone' as const, reason: 'the thread was archived', since: 0 }
              : { state: 'live' as const, reason: `thread ${String(owner.thread)} is open`, since: null },
          ),
      }),
    ),
  ]),
})

describe('why a clean-up removed nothing', () => {
  it.effect('a scan says how many leftovers its grace period kept back, and when the earliest is due', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-leftovers-next-due-' })
      const now = yield* Clock.currentTimeMillis
      const startedAt = now - 2 * 86_400_000
      const key = '/dev/shop/.tmp/shot'
      const record = {
        id: `owned:scratch/${key}`,
        kind: 'scratch',
        key,
        title: 'a scratch home',
        detail: 'a throwaway copy of the shop project',
        startedAt,
        owner: { thread: 'archived', by: null, test: false, pid: null, since: startedAt },
        pid: null,
        command: null,
        path: null,
        marker: null,
      }
      yield* fs.makeDirectory(`${home}/leftovers`, { recursive: true })
      yield* fs.writeFileString(`${home}/leftovers/owners.json`, `${JSON.stringify([record], null, 2)}\n`)
      const kernel = yield* makeKernel([runtimeFixture, threadsFixture, leftoversPlugin({ kinds: ['owned'], home })]).pipe(
        Effect.provide(NodeServices.layer),
      )

      const kept = yield* kernel.invoke(leftoversScan, { kind: 'owned', olderThanDays: 7, project: null })
      assert.deepStrictEqual(kept.items, [], 'the record is younger than its grace period, so it is not listed')
      assert.deepStrictEqual(kept.notDue, { count: 1, nextAt: startedAt + 7 * 86_400_000 }, 'and the scan names the day it is due')

      const due = yield* kernel.invoke(leftoversScan, { kind: 'owned', olderThanDays: 0, project: null })
      assert.deepStrictEqual(due.notDue, { count: 0, nextAt: null }, 'nothing waits once the grace period is zero')
      assert.deepStrictEqual(
        due.items.map(item => item.id),
        [record.id],
        'the same record the grace period kept back is listed once it is due',
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it("says in words when the clean-up removed nothing because nothing was due, and keeps today's words when there was nothing", () => {
    const now = 1_766_000_000_000
    // The same year as `now`: a date another year carries its year (`TextKit.date`), which the sentence would show too.
    const dueAt = Date.UTC(2025, 11, 29, 12, 0, 0)
    const last = (over: { readonly listed: number; readonly removed: number; readonly notDue: number; readonly nextDueAt: number | null }) => ({
      finishedAt: now,
      listed: over.listed,
      removed: Array.from({ length: over.removed }, (_, at) => ({ id: `workspace:t${String(at)}`, title: `copy ${String(at)}`, thread: null, path: null })),
      refused: [],
      notDue: over.notDue,
      nextDueAt: over.nextDueAt,
      freedBytes: 0,
      unmeasured: 0,
    })

    assert.match(
      LastCleanups.words({ on: true, last: last({ listed: 12, removed: 0, notDue: 4, nextDueAt: dueAt }), now }),
      /: looked at 12 leftovers, removed nothing: none was due yet, the next is due on Dec 29\.$/u,
    )
    assert.match(
      LastCleanups.words({ on: true, last: last({ listed: 0, removed: 0, notDue: 0, nextDueAt: null }), now }),
      /: looked at 0 leftovers, removed nothing\.$/u,
      'nothing was found at all, so the words stay the ones a person already read',
    )
    assert.match(
      LastCleanups.words({ on: true, last: last({ listed: 9, removed: 2, notDue: 5, nextDueAt: dueAt }), now }),
      /: looked at 9 leftovers, removed 2 \(0 B freed\); 5 leftovers not due yet, the next is due on Dec 29\.$/u,
    )
  })

  it.effect('leftovers.lastCleanup carries what was not due yet, and its summary says it', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-leftovers-next-due-' })
      const now = yield* Clock.currentTimeMillis
      const nextDueAt = now + 12 * 86_400_000
      yield* fs.makeDirectory(`${home}/leftovers`, { recursive: true })
      yield* fs.writeFileString(
        `${home}/leftovers/last-cleanup.json`,
        `${JSON.stringify({ finishedAt: now, listed: 7, removed: [], refused: [], notDue: 3, nextDueAt, freedBytes: 0, unmeasured: 0 }, null, 2)}\n`,
      )
      const kernel = yield* makeKernel([runtimeFixture, leftoversPlugin({ kinds: [], home, autoReap: true })]).pipe(
        Effect.provide(NodeServices.layer),
      )
      const answer = yield* kernel.invoke(leftoversLastCleanup, {})

      assert.strictEqual(answer.last?.notDue, 3)
      assert.strictEqual(answer.last?.nextDueAt, nextDueAt)
      assert.match(answer.summary, /: looked at 7 leftovers, removed nothing: none was due yet, the next is due on /u)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
