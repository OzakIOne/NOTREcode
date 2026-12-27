import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, FileSystem, Path } from 'effect'
import { scratch, session } from './harness.ts'

/** The whole distribution, without a project folder: what an agent gets when it arms a command there. */
const arm = (mode: 'ask' | 'full-access', command: string) =>
  Effect.gen(function* () {
    const dirs = yield* scratch
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(dirs.home, { recursive: true })
    yield* fs.writeFileString(path.join(dirs.home, 'config.json'), JSON.stringify({ approvals: { mode } }))

    return yield* session({
      home: dirs.home,
      use: Effect.gen(function* () {
        const kernel = yield* Kernel
        const trigger = {
          name: 'watch',
          source: { type: 'poll', config: { command, every: '5m' } },
          action: { _tag: 'Invoke', operation: 'threads.list', input: {} },
        }
        const armed = yield* Effect.result(
          kernel
            .invokeEncoded('triggers.create', trigger)
            .pipe(withInvocation({ participant: { id: 'agent:default', kind: 'agent' }, scope: {}, correlationId: 'no-folder' })),
        )

        if (armed._tag === 'Success') return 'armed'
        const { failure } = armed
        if (failure._tag === 'ApprovalRequired') return `asks: ${failure.reason}`
        return failure._tag === 'OperationDenied' ? `refused: ${failure.reason}` : failure._tag
      }),
    })
  })

it.live('without a project folder, an agent in full access arms a command without asking', () =>
  Effect.gen(function* () {
    assert.strictEqual(yield* arm('full-access', 'git status'), 'armed')
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)

it.live('without a project folder, an agent that asks says why', () =>
  Effect.gen(function* () {
    const answer = yield* arm('ask', 'git status')
    assert.match(answer, /^asks: /)
    assert.include(answer, 'every 5m, without asking again: git status · shell.run runs (approval mode ask)')
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)

it.live('without a project folder, the git guard refuses to arm a command it cannot check, also in full access', () =>
  Effect.gen(function* () {
    const answer = yield* arm('full-access', 'git reset --hard')
    assert.match(answer, /^refused: /)
    assert.include(answer, 'the git guard could not check where this command runs')
    assert.include(answer, 'nothing ran')
    assert.include(answer, 'Run the jj equivalent instead (jj restore, jj abandon, jj new)')
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)
