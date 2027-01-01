import { CurrentInvocation, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { live, messagesOf, textOf, threadWith, withSession } from './harness.ts'
import { assert, describe, it } from '@effect/vitest'
import { OperationDenied } from '@notrecode/kernel/errors'
import { drainGateContribution } from '@notrecode/runtime-contracts/serve-restart'
import { Cause, Effect, Logger, References } from 'effect'
import { unreadNotResumed, WaitingMail } from '../src/unread-not-resumed.ts'

// 2026-12-21: about ten of these warnings followed a handover's "stopped pid" line, and nothing told whether the old or
// the new server logged them.
describe('a recovery pass that did not resume unread input', () => {
  it.effect('warns with the pid of the server that logged it', () =>
    Effect.gen(function* () {
      const logged: Array<{ readonly level: string; readonly pid: unknown }> = []
      const logger = Logger.make<unknown, void>(options => {
        logged.push({ level: options.logLevel, pid: options.fiber.getRef(References.CurrentLogAnnotations)['pid'] })
      })
      yield* unreadNotResumed({ threadId: 'thread-1', cause: Cause.fail('refused') }).pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: false })))

      assert.strictEqual(logged.length, 1)
      assert.strictEqual(logged[0]?.level, 'Warn')
      assert.strictEqual(logged[0]?.pid, process.pid)
    }),
  )

  it.effect('names who refused the turn and why', () =>
    Effect.gen(function* () {
      const logged: Array<string> = []
      const logger = Logger.make<unknown, void>(options => {
        logged.push(JSON.stringify(options.message))
      })
      const denied = new OperationDenied({ operationId: 'runs.start', by: 'budget/daily', reason: 'the daily budget is spent' })
      yield* unreadNotResumed({ threadId: 'thread-1', cause: Cause.fail(denied) }).pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: false })))

      assert.lengthOf(logged, 1)
      assert.include(logged[0], '"refusedBy":"budget/daily","reason":"the daily budget is spent"')
    }),
  )

  it.effect('stays silent when the handover drain gate refused the old server’s start', () =>
    Effect.gen(function* () {
      const logged: Array<string> = []
      const logger = Logger.make<unknown, void>(options => {
        logged.push(options.logLevel)
      })
      const denied = new OperationDenied({
        operationId: 'runs.start',
        by: drainGateContribution,
        reason: 'this `notre serve` handed its port to a successor and starts no new run',
      })
      yield* unreadNotResumed({ threadId: 'thread-1', cause: Cause.fail(denied) }).pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: false })))

      assert.deepStrictEqual(logged, [])
    }),
  )
})

live(
  'notifies each sender once across retries with 101 pending messages',
  () =>
    withSession('claude', () =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const invocation = yield* CurrentInvocation
        const sender = yield* threadWith('sender')
        const recipient = yield* threadWith('recipient')
        const send = (thread: string, wake: boolean) =>
          kernel.invokeEncoded('agents.send', { to: `thread:${recipient}`, body: 'task', wake }).pipe(withInvocation({ ...invocation, scope: { thread } }))
        yield* send(sender, true)
        // Fill a page without exceeding any sender's limit of 30 messages per minute.
        const others = yield* Effect.forEach(['a', 'b', 'c', 'd'], threadWith)
        for (const other of others) {
          yield* Effect.forEach(Array.from({ length: 25 }), () => send(other, true), { discard: true })
        }
        const pending = yield* messagesOf(recipient)
        yield* WaitingMail.notify(recipient, pending, 'spent')
        yield* WaitingMail.notify(recipient, pending, 'spent')
        for (const other of others) assert.lengthOf(yield* messagesOf(other), 2)
        const first = yield* messagesOf(sender)
        assert.lengthOf(first, 2)
        assert.include(textOf(first), 'no account has room')
        yield* send(sender, true)
        yield* send(sender, false)
        const more = yield* messagesOf(recipient)
        yield* WaitingMail.notify(recipient, more, 'failed')
        yield* WaitingMail.notify(recipient, more, 'failed')
        const next = yield* messagesOf(sender)
        assert.lengthOf(next, 3)
        assert.include(textOf(next), 'the turn could not start')
      }),
    ),
  10000,
)

live(
  'tells the sender of mail that a model of another program blocks, once per mail',
  () =>
    withSession('claude', () =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const invocation = yield* CurrentInvocation
        const sender = yield* threadWith('sender')
        const recipient = yield* threadWith('recipient')
        yield* kernel
          .invokeEncoded('agents.send', { to: `thread:${recipient}`, body: 'task' })
          .pipe(withInvocation({ ...invocation, scope: { thread: sender } }))
        const pending = yield* messagesOf(recipient)
        yield* WaitingMail.notify(recipient, pending, 'model', 'codex/gpt-5.5')
        yield* WaitingMail.notify(recipient, pending, 'model', 'codex/gpt-5.5')
        // The sender's own message, then the one notice: a second retry says nothing new, and the step that helps is named.
        const told = yield* messagesOf(sender)
        assert.lengthOf(told, 2)
        assert.include(textOf(told), 'still unread because the thread is set to codex/gpt-5.5')
        assert.include(textOf(told), "Switch that thread's model, or send the message to another thread.")
      }),
    ),
  10000,
)
