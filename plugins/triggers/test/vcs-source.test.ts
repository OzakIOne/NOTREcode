import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { temporaryDatabase } from '@notrecode/storage-test/database'
import { Effect, FileSystem, Layer, Path, Schema, Stream } from 'effect'
import { type SourceEvent, triggersCheck, triggersPlugin, triggersSource } from '../src/index.ts'

/** A fresh SQLite file per test, from a temp directory the scope removes. */
const database = temporaryDatabase('notrecode.sqlite')

/**
 * A stand-in for `jj` or `git` that prints `lines[n]` on its n-th call and records its arguments in `argv`, advancing a
 * counter file each call: a test writes the commits the polls read, in order, so it needs no clock of its own. No real
 * repository and no network: the source only reads what the checkout has.
 */
const fakeVcs = (lines: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-vcs-' })
    for (const [index, line] of lines.entries()) yield* fs.writeFileString(path.join(dir, `line-${index + 1}`), `${line}\n`)
    yield* fs.writeFileString(path.join(dir, 'count'), '0')
    const script = path.join(dir, 'vcs')
    yield* fs.writeFileString(
      script,
      [
        '#!/bin/sh',
        `printf '%s\\n' "$@" > "${dir}/argv"`,
        `count=$(cat "${dir}/count")`,
        'next=$((count + 1))',
        `printf '%s' "$next" > "${dir}/count"`,
        `cat "${dir}/line-$next"`,
        '',
      ].join('\n'),
    )
    yield* fs.chmod(script, 0o755)

    return { script, argv: path.join(dir, 'argv') }
  })

/** Pulls the first `count` events of one `vcs.ref` source the way the supervisor does, skipping checkpoints. */
const collect = (kernel: KernelShape, config: typeof Schema.Json.Type, count: number): Effect.Effect<ReadonlyArray<SourceEvent>> =>
  kernel.stream(triggersSource, { triggerId: 'probe', type: 'vcs.ref', config, cursor: null, createdAt: 0 }).pipe(
    Stream.filter(event => event.checkpoint !== true),
    Stream.take(count),
    Stream.runCollect,
    Effect.map(events => [...events]),
    Effect.orDie,
  )

const keys = (events: ReadonlyArray<SourceEvent>) => events.map(event => event.key)

const withSource = <A, E>(
  body: (vcs: { readonly script: string; readonly argv: string }, kernel: KernelShape) => Effect.Effect<A, E, FileSystem.FileSystem>,
  lines: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const vcs = yield* fakeVcs(lines)
    const kernel = yield* makeKernel([triggersPlugin({ reconcileInterval: '1 day', restartDelay: '1 day' })])
    return yield* body(vcs, kernel)
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database)))

describe('the vcs.ref source', () => {
  it.live('fires once per move of the watched revision', () =>
    withSource(
      ({ script }, kernel) =>
        Effect.map(collect(kernel, { ref: 'main@origin', every: '10 millis', executable: script }, 2), events => {
          assert.deepStrictEqual(keys(events), ['vcs:main@origin:b2', 'vcs:main@origin:c3'], 'a revision that stands still fires nothing; each move fires once')
          assert.deepStrictEqual(
            events[0]?.data,
            { ref: 'main@origin', tool: 'jj', commit: 'b2', previous: 'a1' },
            'the first move says the commit it came from',
          )
        }),
      ['a1', 'a1', 'b2', 'b2', 'c3'],
    ),
  )

  it.live('a git ref is read with rev-parse, which names one commit', () =>
    withSource(
      ({ script, argv }, kernel) =>
        Effect.gen(function* () {
          const events = yield* collect(kernel, { ref: 'main@origin', tool: 'git', every: '10 millis', executable: script }, 1)
          assert.deepStrictEqual(keys(events), ['vcs:main@origin:b2'], 'the second observed commit is the move')
          const fs = yield* FileSystem.FileSystem
          assert.deepStrictEqual((yield* fs.readFileString(argv)).trim().split('\n'), ['rev-parse', '--verify', 'main@origin^{commit}'])
        }),
      ['a1', 'b2'],
    ),
  )

  it.effect('an unreadable interval is refused by triggers.check', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([triggersPlugin({ reconcileInterval: '1 day', restartDelay: '1 day' })])
      const refused = yield* Effect.result(kernel.invoke(triggersCheck, { type: 'vcs.ref', config: { ref: 'x', every: 'soon' } }))
      assert.strictEqual(refused._tag, 'Failure')
      assert.include(refused._tag === 'Failure' ? refused.failure.message : '', 'every')
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database))),
  )
})
