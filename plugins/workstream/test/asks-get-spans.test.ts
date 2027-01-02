import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { ContentHash } from '@notrecode/kernel/hash'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { RuntimeLocations } from '@notrecode/runtime-contracts/profile'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Deferred, Effect, Exit, Fiber, FileSystem, Option, Path, Schema, Tracer } from 'effect'
import { workstreamAsksGet, workstreamLink } from '../src/contracts.ts'
import { workstreamPlugin } from '../src/plugin.ts'

/**
 * A slow `workstream.asks.get` says which step was slow: one child span per step that can take time — the wait for a read
 * another caller started, the work files parsed, the captured asks file read, the threads linked to the ask read and the
 * root resolved through the runtime. Ids and counts only, so a span never carries the text of a work file. The steps also
 * hang under the read that ran them, which a context captured at setup used to put under the boot instead.
 */

const planned = [
  '---',
  'work: workstream',
  'id: ws102030',
  '---',
  '# Asks',
  '',
  '- [ ] Files: reveal in Finder ^aaaa0001 state:built rev:000000000000 owner:agent',
  '- [ ] The popover layout ^bbbb0002 state:open owner:person',
].join('\n')

/** The captured asks file: asks kept outside the checkout, in the installation's data folder. */
const capturedText = [
  '---',
  'work: workstream',
  'id: ws998877',
  '---',
  '# Captured asks',
  '',
  '- [ ] Make the terminal start faster ^cccc0001 state:open',
  '- [ ] Show the queue in the rail ^cccc0002 state:open',
].join('\n')

const runtimeInfo = defineOperation({ id: 'runtime.info', kind: 'query', input: Schema.Struct({}), output: Schema.Json })

/** The runtime's own answer to `runtime.info`, so a call that names no root resolves the project through the kernel. */
const runtimeAt = (project: string) =>
  definePlugin({
    id: 'runtime-fixture',
    version: '1.0.0',
    operations: [runtimeInfo],
    setup: Effect.succeed([contribute(runtimeInfo).impl({ name: 'fixture', strength: 'default', run: () => Effect.succeed({ project }) })]),
  })

/** Every span one read records, in the order it started. */
const recorded = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const spans: Array<Tracer.NativeSpan> = []
    const tracer = Tracer.make({
      span: options => {
        const span = new Tracer.NativeSpan(options)
        spans.push(span)

        return span
      },
    })

    return { answer: yield* effect.pipe(Effect.withTracer(tracer)), spans }
  })

/** The span of that name; a read that recorded none fails the test with its name. */
const named = (spans: ReadonlyArray<Tracer.NativeSpan>, name: string): Tracer.NativeSpan => {
  const found = spans.find(span => span.name === name)
  if (found === undefined) throw new Error(`${name} is missing from the spans of one read`)
  return found
}

/** The name of the span this one hangs under, `-` for a span that came from outside this process. */
const parentOf = (spans: ReadonlyArray<Tracer.NativeSpan>, name: string) =>
  Option.match(named(spans, name).parent, { onNone: () => '-', onSome: parent => (parent._tag === 'Span' ? parent.name : '-') })

/** An installation with one plan file holding two asks and a captured asks file, on the real file system. */
const withInstallation = <A, E, R>(use: (scratch: { readonly root: string; readonly plan: string; readonly captured: string }) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped()
    const home = yield* fs.makeTempDirectoryScoped()
    const dataDir = path.join(home, 'data')
    const plan = path.join(root, 'plans', 'work', 'asks.md')
    const captured = path.join(
      dataDir,
      'workstream',
      'asks',
      `${path.basename(root).replace(/[^A-Za-z0-9._-]+/gu, '-')}-${ContentHash.long(root).slice(0, 12)}.md`,
    )
    yield* fs.makeDirectory(path.dirname(plan), { recursive: true })
    yield* fs.makeDirectory(path.dirname(captured), { recursive: true })
    yield* fs.writeFileString(plan, planned)
    yield* fs.writeFileString(captured, capturedText)

    return yield* use({ root, plan, captured }).pipe(
      Effect.provide(SqlitePlatform.node({ filename: path.join(home, 'workstream.db') })),
      Effect.provideService(RuntimeLocations, { home, dataDir, project: root }),
    )
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('workstream.asks.get spans', () => {
  it.effect('records one child span for every step that can take time, with counts and no text', () =>
    withInstallation(({ root }) =>
      Effect.gen(function* () {
        const kernel = yield* makeKernel([runtimeAt(root), workstreamPlugin()])
        yield* kernel.invoke(workstreamLink, { threadId: 't1', root, nodes: ['aaaa0001'] })
        const { answer, spans } = yield* recorded(kernel.invoke(workstreamAsksGet, { id: 'aaaa0001' }))

        assert.strictEqual(answer.id, 'aaaa0001')
        for (const name of [
          'workstream root resolve',
          'workstream runtime info read',
          'workstream working files read',
          'workstream work files parse',
          'workstream captured asks read',
          'workstream ancestors read',
          'workstream ask threads read',
        ])
          named(spans, name)

        for (const name of ['workstream working files read', 'workstream work files parse', 'workstream captured asks read', 'workstream ancestors read'])
          assert.strictEqual(parentOf(spans, name), 'workstream asks get', `${name} hangs under the read it explains`)
        assert.strictEqual(parentOf(spans, 'workstream runtime info read'), 'workstream root resolve')

        for (const name of ['workstream work files parse', 'workstream captured asks read', 'workstream ask threads read'])
          for (const value of named(spans, name).attributes.values())
            assert.strictEqual(typeof value, 'number', 'a span carries counts, never the text of a file')

        const missing = yield* recorded(Effect.exit(kernel.invoke(workstreamAsksGet, { id: 'zzzz9999' })))
        assert.strictEqual(missing.answer._tag, 'Failure')
        assert.strictEqual(
          missing.spans.filter(span => span.name === 'workstream captured asks read').length,
          1,
          'a miss reads the captured asks file once, never again to check it',
        )
      }),
    ),
  )

  it.effect('the caller that waits for a read another one started records the wait, and the caller that read does not', () =>
    withInstallation(({ root, plan }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const opened = yield* Deferred.make<void>()
        const release = yield* Deferred.make<void>()
        let reads = 0
        const gated = FileSystem.FileSystem.of({
          ...fs,
          readFileString: (file, options) =>
            Effect.gen(function* () {
              if (file !== plan) return yield* fs.readFileString(file, options)
              reads += 1
              if (reads === 1) {
                yield* Deferred.succeed(opened, undefined)
                yield* Deferred.await(release)
              }

              return yield* fs.readFileString(file, options)
            }),
        })
        yield* Effect.gen(function* () {
          const kernel = yield* makeKernel([workstreamPlugin()])
          const spans: Array<Tracer.NativeSpan> = []
          const tracer = Tracer.make({
            span: options => {
              const span = new Tracer.NativeSpan(options)
              spans.push(span)

              return span
            },
          })
          const lookup = (id: string) => kernel.invoke(workstreamAsksGet, { root, id }).pipe(Effect.withTracer(tracer))
          const first = yield* Effect.forkChild(lookup('aaaa0001'))
          yield* Deferred.await(opened)
          const second = yield* Effect.forkChild(lookup('bbbb0002'))
          yield* Deferred.succeed(release, undefined)

          assert.strictEqual((yield* Fiber.join(first)).id, 'aaaa0001')
          assert.strictEqual((yield* Fiber.join(second)).id, 'bbbb0002')
          assert.strictEqual(reads, 2, 'the second caller reads nothing of its own: it shares the next read')
          assert.strictEqual(spans.filter(span => span.name === 'workstream ask files wait').length, 1, 'exactly the caller that waited says so')
        }).pipe(Effect.provideService(FileSystem.FileSystem, gated))
      }),
    ),
  )

  it.effect('a miss opens the captured asks file once: checking it is not a second read of it', () =>
    withInstallation(({ root, captured }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        let opened = 0
        const counted = FileSystem.FileSystem.of({
          ...fs,
          readFileString: (file, options) =>
            Effect.gen(function* () {
              const text = yield* fs.readFileString(file, options)
              if (file === captured) opened += 1

              return text
            }),
        })
        yield* Effect.gen(function* () {
          const kernel = yield* makeKernel([workstreamPlugin()])
          const missing = yield* Effect.exit(kernel.invoke(workstreamAsksGet, { root, id: 'zzzz9999' }))
          assert.isTrue(Exit.isFailure(missing))
          assert.include(JSON.stringify(missing), '"reason":"no-ask"')
        }).pipe(Effect.provideService(FileSystem.FileSystem, counted))
        assert.strictEqual(opened, 1, 'one miss reads the captured asks file once, and parses its lines once')
      }),
    ),
  )
})
