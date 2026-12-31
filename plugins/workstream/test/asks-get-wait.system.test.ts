import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, it } from '@effect/vitest'
import { jj } from '@notrecode/kernel-test/child'
import { makeKernel } from '@notrecode/kernel/kernel'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Deferred, Effect, Exit, Fiber, FileSystem, Path, Tracer } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { workstreamAsksGet } from '../src/contracts.ts'
import { workstreamPlugin } from '../src/plugin.ts'

// dbask9s4: isolate the wait before jj starts. A second lookup making progress
// distinguishes this synthetic wait from a server loop blocked for the whole interval.
it.effect('a miss finishes while a revision lookup waits to start jj after reading the files', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped()
    yield* jj({ args: ['git', 'init'], cwd: root })
    const work = path.join(root, 'plans', 'work')
    yield* fs.makeDirectory(work, { recursive: true })
    yield* fs.writeFileString(
      path.join(work, 'asks.md'),
      '---\nwork: workstream\nid: ws102030\n---\n# Asks\n\n- [ ] Root revision ^k7f2m9qa state:built rev:000000000000 owner:agent\n',
    )
    const filename = path.join(yield* fs.makeTempDirectoryScoped(), 'workstream.db')
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const waiting = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()
    let starts = 0
    const gated = ChildProcessSpawner.ChildProcessSpawner.of({
      ...spawner,
      spawn: command =>
        Effect.gen(function* () {
          starts += 1
          if (starts === 1) {
            yield* Deferred.succeed(waiting, undefined)
            yield* Deferred.await(release)
          }
          return yield* spawner.spawn(command)
        }),
    })
    const spans: Array<Tracer.NativeSpan> = []
    const tracer = Tracer.make({
      span: options => {
        const span = new Tracer.NativeSpan(options)
        spans.push(span)
        return span
      },
    })
    yield* Effect.gen(function* () {
      const kernel = yield* makeKernel([workstreamPlugin()])
      const lookup = (id: string) => kernel.invoke(workstreamAsksGet, { root, id }).pipe(Effect.withTracer(tracer))
      const first = yield* Effect.forkChild(lookup('k7f2m9qa'))
      yield* Deferred.await(waiting)
      const status = (name: string) => spans.find(span => span.name === name)?.status._tag
      assert.strictEqual(status('workstream working files read'), 'Ended')
      assert.strictEqual(status('workstream ancestors read'), 'Started')
      const missing = yield* Effect.exit(lookup('zzzz9999'))
      assert.isTrue(Exit.isFailure(missing))
      assert.include(JSON.stringify(missing), '"reason":"no-ask"')
      assert.strictEqual(starts, 1)
      yield* Deferred.succeed(release, undefined)
      const found = yield* Fiber.join(first)
      assert.deepStrictEqual(found.revs, ['000000000000'])
      assert.strictEqual(status('workstream ancestors read'), 'Ended')
    }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, gated), Effect.provide(SqlitePlatform.node({ filename })))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)
