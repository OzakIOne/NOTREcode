import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, it } from '@effect/vitest'
import { runCliIn } from '@notrecode/cli-testing'
import { recordOutput } from '@notrecode/cli-testing/recording'
import { scratch } from '@notrecode/cli-testing/scratch'
import { Effect } from 'effect'

it.live('shows how to set or remove a subagent time limit', () =>
  Effect.gen(function* () {
    const { home, project } = yield* scratch
    const help = yield* runCliIn({ home, project, args: ['ops', 'describe', 'agent.timeLimit'] })
    assert.include(help.stdout, 'childThreadId')
    assert.include(help.stdout, 'minutes')
    yield* recordOutput({
      directory: 'plugins/delegation/artifacts',
      name: 'subagent-time-limit',
      command: 'notre ops describe agent.timeLimit',
      text: help.output,
      replace: [],
    })
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie),
)
