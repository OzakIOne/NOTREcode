import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { temporaryDatabase } from '@notrecode/storage-test/database'
import { Effect, FileSystem, Layer, Path, Schema, Stream } from 'effect'
import { type SourceEvent, triggersPlugin, triggersSource } from '../src/index.ts'

/** A fresh SQLite file per test, from a temp directory the scope removes. */
const database = temporaryDatabase('notrecode.sqlite')

/** One `statusCheckRollup` entry: a CheckRun (`status`/`conclusion`) or a legacy StatusContext (`state`). */
interface RollupEntry {
  readonly status?: string
  readonly conclusion?: string
  readonly state?: string
}

const completed = (conclusion: string): RollupEntry => ({ status: 'COMPLETED', conclusion })
const legacy = (state: string): RollupEntry => ({ state })

/** The `gh pr view --json …` document, as the fields the source reads. */
const view = (head: string, rollup: ReadonlyArray<RollupEntry>, state = 'OPEN') => ({
  state,
  url: `https://github.com/acme/app/pull/12#${head}`,
  title: 'Speed up the parser',
  mergedAt: state === 'MERGED' ? '2026-11-30T00:00:00Z' : null,
  reviewDecision: null,
  headRefOid: head,
  comments: [],
  statusCheckRollup: rollup,
})

/** The last snapshot every test ends on: it fires `merged`, which is the test's stop signal (no clock to drive). */
const merged = (head: string, rollup: ReadonlyArray<RollupEntry>) => view(head, rollup, 'MERGED')

/**
 * A stand-in for `gh` that answers `gh pr view` from numbered files, one per run, advancing a counter each call: a test
 * writes the snapshots in the order the polls read them, so it needs no clock of its own. No real `gh` runs in tests
 * (it would touch the user's GitHub account).
 */
const fakeGh = (views: ReadonlyArray<ReturnType<typeof view>>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-gh-' })
    for (const [index, snapshot] of views.entries()) yield* fs.writeFileString(path.join(dir, `view-${index + 1}.json`), JSON.stringify(snapshot))
    yield* fs.writeFileString(path.join(dir, 'count'), '0')
    const script = path.join(dir, 'gh')
    yield* fs.writeFileString(
      script,
      [
        '#!/bin/sh',
        'case "$1 $2" in',
        '  "event listen") exit 1 ;;',
        'esac',
        `count=$(cat "${dir}/count")`,
        'next=$((count + 1))',
        `printf '%s' "$next" > "${dir}/count"`,
        `cat "${dir}/view-$next.json"`,
        '',
      ].join('\n'),
    )
    yield* fs.chmod(script, 0o755)

    return script
  })

/** The `merged` event a PR snapshot change means, which every test ends its stream on. */
const settled = (event: SourceEvent) => typeof event.data === 'object' && event.data !== null && 'event' in event.data && event.data.event === 'merged'

/** Pulls the events of one `github.pr` source the way the supervisor does, up to and including the `merged` stop signal. */
const collect = (kernel: KernelShape, config: typeof Schema.Json.Type): Effect.Effect<ReadonlyArray<SourceEvent>> =>
  kernel.stream(triggersSource, { triggerId: 'probe', type: 'github.pr', config, cursor: null, createdAt: 0 }).pipe(
    Stream.filter(event => event.checkpoint !== true),
    Stream.takeUntil(settled),
    Stream.runCollect,
    Effect.map(events => [...events].filter(event => !settled(event))),
    Effect.orDie,
  )

const keys = (events: ReadonlyArray<SourceEvent>) => events.map(event => event.key)

const withSource = <A, E>(body: (gh: string, kernel: KernelShape) => Effect.Effect<A, E>, views: ReadonlyArray<ReturnType<typeof view>>) =>
  Effect.gen(function* () {
    const gh = yield* fakeGh(views)
    const kernel = yield* makeKernel([triggersPlugin({ reconcileInterval: '1 day', restartDelay: '1 day' })])
    return yield* body(gh, kernel)
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database)))

/** No `events` filter, so the `merged` stop signal reaches the stream beside the events under test. */
const config = (gh: string) => ({ repo: 'acme/app', number: 12, every: '10 millis', gh })

describe('github.pr checks per head', () => {
  it.live('a new head whose checks already finished fires checks for that head, not just push', () =>
    withSource(
      (gh, kernel) =>
        Effect.map(collect(kernel, config(gh)), events =>
          assert.deepStrictEqual(
            keys(events),
            ['pr:acme/app#12:checks:b2:passing', 'pr:acme/app#12:push:b2'],
            'the second head settles as passing, like the first: its checks still fire',
          ),
        ),
      [view('a1', [completed('SUCCESS')]), view('b2', [completed('SUCCESS')]), merged('b2', [completed('SUCCESS')])],
    ),
  )

  it.live('a legacy StatusContext state is read into the aggregate it belongs to', () =>
    withSource(
      (gh, kernel) =>
        Effect.map(collect(kernel, config(gh)), events =>
          assert.deepStrictEqual(
            keys(events),
            ['pr:acme/app#12:checks:b2:failing', 'pr:acme/app#12:push:b2'],
            'a rollup of one {state: "FAILURE"} is failing, not passing',
          ),
        ),
      [view('a1', [legacy('SUCCESS')]), view('b2', [legacy('FAILURE')]), merged('b2', [legacy('FAILURE')])],
    ),
  )

  it.live('a pending head fires only push, then its settled checks fire on the same head', () =>
    withSource(
      (gh, kernel) =>
        Effect.map(collect(kernel, config(gh)), events =>
          assert.deepStrictEqual(
            keys(events),
            ['pr:acme/app#12:push:b2', 'pr:acme/app#12:checks:b2:passing'],
            'a head whose checks are still running says nothing about them yet',
          ),
        ),
      [
        view('a1', [completed('SUCCESS')]),
        view('b2', [{ status: 'IN_PROGRESS' }, legacy('PENDING')]),
        view('b2', [completed('SUCCESS')]),
        merged('b2', [completed('SUCCESS')]),
      ],
    ),
  )

  it.live('a new head with no checks yet fires push, not checks none, and its checks fire once they settle', () =>
    withSource(
      (gh, kernel) =>
        Effect.map(collect(kernel, config(gh)), events =>
          assert.deepStrictEqual(
            keys(events),
            ['pr:acme/app#12:push:b2', 'pr:acme/app#12:checks:b2:passing'],
            'a head with no checks is not a settled check result: none fires nothing, and a wait for checks wakes once a check has run',
          ),
        ),
      [
        view('a1', [completed('SUCCESS')]),
        view('b2', []),
        view('b2', [{ status: 'IN_PROGRESS' }]),
        view('b2', [completed('SUCCESS')]),
        merged('b2', [completed('SUCCESS')]),
      ],
    ),
  )

  it.live('a head with no checks that gets one finished check fires checks once, however many equal looks follow', () =>
    withSource(
      (gh, kernel) =>
        Effect.map(collect(kernel, config(gh)), events =>
          assert.deepStrictEqual(
            keys(events),
            ['pr:acme/app#12:push:b2', 'pr:acme/app#12:checks:b2:passing'],
            'one settled result gives exactly one checks event',
          ),
        ),
      [
        view('a1', [completed('SUCCESS')]),
        view('b2', []),
        view('b2', [completed('SUCCESS')]),
        view('b2', [completed('SUCCESS')]),
        view('b2', [completed('SUCCESS')]),
        merged('b2', [completed('SUCCESS')]),
      ],
    ),
  )
})
