import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect } from 'effect'
import { browserNavigate } from '../src/contracts.ts'
import { browserPlugin } from '../src/plugin.ts'

/** Which addresses an agent opens by itself, which ones a person is asked about, and which ones never open. No browser starts here. */

const agent: Invocation = { participant: { id: 'agent', kind: 'agent' }, scope: {}, correlationId: 'address' }

const opens = definePlugin({
  id: 'fixture-opens',
  version: '1.0.0',
  setup: Effect.succeed([contribute(browserNavigate).impl({ name: 'opens', strength: 'normal', run: input => Effect.succeed({ threadId: input.threadId }) })]),
})

const outcomeOf = (url: string) =>
  Effect.gen(function* () {
    const kernel = yield* makeKernel([browserPlugin({ enabled: true }), opens])

    return yield* kernel
      .invoke(browserNavigate, { threadId: 'thread', url })
      .pipe(withInvocation(agent), Effect.match({ onSuccess: () => 'opened', onFailure: error => error._tag }))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('the address of a thread browser', () => {
  it.effect.each([
    ['http://127.0.0.1:3000/', 'opened'],
    ['https://localhost:3000/', 'opened'],
    ['http://[::1]:3000/', 'opened'],
    ['https://example.com/', 'ApprovalRequired'],
    ['http://localhost.example.com/', 'ApprovalRequired'],
    ['http://192.168.1.1/', 'ApprovalRequired'],
    ['ftp://localhost/', 'OperationDenied'],
    ['file://localhost/', 'OperationDenied'],
    ['javascript://localhost/', 'OperationDenied'],
    ['chrome://version/', 'OperationDenied'],
    ['localhost:3000', 'OperationDenied'],
    ['not an address', 'OperationDenied'],
  ] as const)('%s: %s', ([url, outcome]) => Effect.map(outcomeOf(url), seen => assert.strictEqual(seen, outcome)))
})
